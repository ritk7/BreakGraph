from functools import partial
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import Mock
from urllib.error import HTTPError

import pytest
from botocore.credentials import Credentials

from scripts.operator_proxy import HOST, ORIGIN, Gateway, NoRedirect, OperatorHandler

BASE = "https://example.execute-api.ap-southeast-2.amazonaws.com/demo/api"


class Connections:
    def __init__(self, request):
        self.request = BytesIO(request)
        self.response = BytesIO()

    def settimeout(self, timeout):
        assert timeout > 0

    def makefile(self, mode, _buffering):
        assert mode == "rb"
        return self.request

    def sendall(self, data):
        self.response.write(data)


def request(gateway, line, headers=None, body=""):
    fields = {"Host": HOST, **(headers or {})}
    if body:
        fields.update({"Content-Type": "application/json", "Content-Length": str(len(body))})
    wire = "\r\n".join([f"{line} HTTP/1.1", *(f"{k}: {v}" for k, v in fields.items()), "", body])
    socket = Connections(wire.encode())
    partial(OperatorHandler, gateway=gateway)(socket, ("127.0.0.1", 1), None)
    return socket.response.getvalue()


@pytest.mark.parametrize(
    ("line", "headers", "status"),
    [
        ("GET /api/updates", {"Host": "untrusted.example"}, 403),
        ("GET /api/updates", {"Sec-Fetch-Site": "same-site"}, 403),
        ("GET /api/updates", {"Origin": "null"}, 403),
        ("GET /api/updates?student_id=F&student_id=C", {}, 400),
        ("GET /api/updates?url=https://untrusted.example", {}, 400),
        ("GET /api/simulation?proposed=20261222", {}, 400),
        ("GET /api/simulation?view=replay", {}, 400),
        ("POST /api/publish", {}, 403),
        ("POST /api/publish", {"Origin": "https://untrusted.example"}, 403),
        ("POST /api/publish", {"Origin": ORIGIN, "Transfer-Encoding": "chunked"}, 400),
        ("POST /api/review?url=x", {"Origin": ORIGIN}, 404),
    ],
)
def test_proxy_rejects_invalid_requests_before_signing(line, headers, status):
    gateway = Mock()
    body = "{}" if line.startswith("POST") else ""
    assert request(gateway, line, headers, body).startswith(f"HTTP/1.0 {status}".encode())
    gateway.request.assert_not_called()


def test_proxy_preserves_same_origin_workflow_and_signs_the_explorer():
    gateway = Mock()
    gateway.request.return_value = (200, {"notice": "Fictional receipt"})
    signed = request(gateway, "GET /api/updates?student_id=F")
    assert signed.endswith(b'{"notice": "Fictional receipt"}')
    assert b"Access-Control-Allow-Origin" not in signed
    gateway.request.assert_called_once_with("GET", "/api/updates", {"student_id": "F"}, None)
    request(gateway, "POST /api/review", {"Origin": ORIGIN}, '{"policy_version":2}')
    gateway.request.assert_called_with("POST", "/api/review", {}, {"policy_version": 2})
    gateway.reset_mock()
    assert request(gateway, "GET /api/simulation?view=explore").startswith(b"HTTP/1.0 200")
    gateway.request.assert_called_once_with("GET", "/api/simulation", {"view": "explore"}, None)


def test_gateway_signs_the_exact_request_without_relaying_authentication():
    gateway = Gateway(
        BASE, SimpleNamespace(get_credentials=lambda: Credentials("test", "fake", "token"))
    )
    gateway.opener = Mock()
    gateway.opener.open.return_value = BytesIO(b'{"notices":[]}')
    assert gateway.request("GET", "/api/updates", {"student_id": "F"}, None) == (
        200,
        {"notices": []},
    )
    wire = gateway.opener.open.call_args.args[0]
    assert wire.full_url == BASE + "/updates?student_id=F"
    assert "/ap-southeast-2/execute-api/aws4_request" in wire.get_header("Authorization")
    assert wire.get_header("X-amz-security-token") == "token"
    assert (
        NoRedirect().redirect_request(None, None, 302, "", {}, "https://untrusted.example") is None
    )
    gateway.opener.open.side_effect = HTTPError(
        wire.full_url, 403, "", {}, BytesIO(b'{"message":"private"}')
    )
    status, answer = gateway.request("GET", "/api/updates", {}, None)
    assert status == 403 and "private" not in answer["error"]


@pytest.mark.parametrize(
    "base",
    [
        BASE.replace("https:", "http:"),
        BASE.replace("ap-southeast-2", "us-east-1"),
        BASE + "/extra",
        BASE + "?token=example",
        BASE.replace("example.", "user@example."),
    ],
)
def test_gateway_rejects_noncanonical_destinations(base):
    with pytest.raises(ValueError):
        Gateway(base, None)
