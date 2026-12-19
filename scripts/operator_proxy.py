"""Serve the built operator UI on loopback and sign only BreakGraph API requests."""

import argparse
import json
import mimetypes
import re
from functools import partial
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qsl, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

import boto3
from botocore.auth import SigV4Auth
from botocore.awsrequest import AWSRequest
from botocore.exceptions import BotoCoreError
from breakgraph.local import request_json
from breakgraph.service import demo_replay

REGION = "ap-southeast-2"
PROFILE = "breakgraph"
HOST = "127.0.0.1:8766"
ORIGIN = f"http://{HOST}"
DIST = Path(__file__).resolve().parents[1] / "frontend" / "dist"
POST_ROUTES = {"/api/review", "/api/publish", "/api/confirm-alternative"}
MAX_RESPONSE = 256 * 1024


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Gateway:
    def __init__(self, base, session):
        if not re.fullmatch(
            r"https://[a-z0-9]+\.execute-api\.ap-southeast-2\.amazonaws\.com/demo/api", base
        ):
            raise ValueError("Use the exact Sydney FrontendApiBase output from the approved stack.")
        self.base = base
        self.session = session
        self.opener = build_opener(ProxyHandler({}), NoRedirect())

    def request(self, method, path, query, payload):
        url = self.base + path.removeprefix("/api")
        if query:
            url += "?" + urlencode(query)
        body = None if payload is None else json.dumps(payload).encode()
        headers = {} if body is None else {"Content-Type": "application/json"}
        try:
            request = AWSRequest(method=method, url=url, data=body, headers=headers)
            credentials = self.session.get_credentials()
            if credentials is None:
                return 401, {"error": "Sign in to the breakgraph AWS profile."}
            SigV4Auth(credentials.get_frozen_credentials(), "execute-api", REGION).add_auth(request)
            signed = request.prepare()
            wire = Request(
                signed.url, data=signed.body, headers=dict(signed.headers), method=method
            )
            with self.opener.open(wire, timeout=10) as response:
                message = response.read(MAX_RESPONSE + 1)
            if len(message) > MAX_RESPONSE:
                raise ValueError("Oversized upstream response")
            return 200, request_json(message)
        except HTTPError as error:
            with error:
                if error.code in {400, 409}:
                    try:
                        result = request_json(error.read(8192))
                        if isinstance(result.get("error"), str):
                            return error.code, {"error": result["error"]}
                    except (TypeError, ValueError):
                        pass
            if error.code in {401, 403}:
                return error.code, {
                    "error": "AWS rejected the operator request. Check profile access."
                }
            return 502, {"error": "The AWS operator API could not complete the request."}
        except BotoCoreError:
            return 401, {"error": "AWS credentials are unavailable. Refresh the breakgraph login."}
        except (URLError, OSError, TypeError, ValueError):
            return 502, {"error": "The AWS operator API could not complete the request."}


class OperatorHandler(BaseHTTPRequestHandler):
    timeout = 10

    def __init__(self, *args, gateway, dist=DIST, **kwargs):
        self.gateway = gateway
        self.dist = dist
        super().__init__(*args, **kwargs)

    def log_message(self, format, *args):
        # Request targets and authentication data stay out of access logs.
        pass

    def send_content(self, status, body, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; object-src 'none'; base-uri 'none'; "
            "frame-ancestors 'none'; form-action 'none'",
        )
        self.end_headers()
        self.wfile.write(body)

    def json_response(self, status, payload):
        self.send_content(status, json.dumps(payload).encode(), "application/json")

    def reject(self, status=400, message="Invalid operator request."):
        self.json_response(status, {"error": message})

    def allowed_browser(self):
        origins = self.headers.get_all("Origin", [])
        return (
            self.headers.get_all("Host") == [HOST]
            and (not origins or origins == [ORIGIN])
            and self.headers.get("Sec-Fetch-Site") in {None, "same-origin", "none"}
            and (self.command != "POST" or origins == [ORIGIN])
        )

    def do_GET(self):
        if not self.allowed_browser():
            return self.reject(403, "Use the same-origin loopback operator page.")
        target = urlsplit(self.path)
        if target.scheme or target.netloc:
            return self.reject()
        path = target.path
        if path in {"/api/simulation", "/api/updates"}:
            try:
                pairs = parse_qsl(target.query, strict_parsing=True, max_num_fields=2)
            except ValueError:
                return self.reject()
            query = dict(pairs)
            if len(query) != len(pairs):
                return self.reject()
            if path == "/api/simulation" and query == {"view": "replay"}:
                return self.json_response(200, demo_replay())
            rules = (
                {"proposed": r"\d{4}-\d{2}-\d{2}", "comparison": r"\d{4}-\d{2}-\d{2}"}
                if path == "/api/simulation"
                else {"student_id": r"[A-Z]"}
            )
            if any(key not in rules or not re.fullmatch(rules[key], value) for key, value in pairs):
                return self.reject()
            return self.json_response(*self.gateway.request("GET", path, query, None))
        if path == "/":
            relative = "index.html"
        elif re.fullmatch(r"/assets/[A-Za-z0-9_.-]+\.(?:js|css|woff2)", path):
            relative = path.lstrip("/")
        else:
            return self.reject(404, "Route not found.")
        file = self.dist / relative
        try:
            body = file.read_bytes()
        except OSError:
            return self.reject(404, "Build the frontend before starting the operator.")
        self.send_content(200, body, mimetypes.guess_type(file)[0] or "application/octet-stream")

    def do_POST(self):
        if not self.allowed_browser():
            return self.reject(403, "Use the same-origin loopback operator page.")
        if self.path not in POST_ROUTES:
            return self.reject(404, "Route not found.")
        if self.headers.get_content_type() != "application/json":
            return self.reject(415, "Use application/json.")
        try:
            lengths = self.headers.get_all("Content-Length", [])
            if len(lengths) != 1 or self.headers.get("Transfer-Encoding"):
                raise ValueError("Invalid body framing")
            length = int(lengths[0])
            if not 0 < length <= 8192:
                raise ValueError("Invalid body length")
            payload = request_json(self.rfile.read(length))
        except (OSError, TypeError, ValueError):
            return self.reject()
        return self.json_response(*self.gateway.request("POST", self.path, {}, payload))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api-base", required=True, help="FrontendApiBase from the approved stack")
    args = parser.parse_args()
    if not (DIST / "index.html").is_file():
        parser.error("Build the frontend first with npm --prefix frontend run build.")
    try:
        gateway = Gateway(args.api_base, boto3.Session(profile_name=PROFILE, region_name=REGION))
    except (BotoCoreError, ValueError):
        parser.error("Check the Sydney FrontendApiBase and the breakgraph profile.")
    with ThreadingHTTPServer(
        ("127.0.0.1", 8766), partial(OperatorHandler, gateway=gateway)
    ) as server:
        print(f"BreakGraph AWS operator at {ORIGIN}/", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
