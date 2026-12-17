"""Loopback-only server for the fictional demo."""

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

from .service import MemoryStore, dispatch


def request_json(body):
    payload = json.loads(body)
    if not isinstance(payload, dict):
        raise TypeError("Expected a JSON object.")
    return payload


class Handler(BaseHTTPRequestHandler):
    store = MemoryStore()

    def respond(self, status, data):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def handle_api(self):
        if self.headers.get("Host") != "127.0.0.1:8765":
            self.respond(403, {"error": "Use the loopback demo address."})
            return
        request = {}
        if self.command == "POST":
            if self.headers.get_content_type() != "application/json":
                self.respond(415, {"error": "Use application/json."})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 8192:
                    raise ValueError("Invalid body length.")
                request = request_json(self.rfile.read(length))
            except (TypeError, ValueError):
                self.respond(400, {"error": "Invalid JSON request."})
                return
        parsed = urlsplit(self.path)
        query = {key: values[-1] for key, values in parse_qs(parsed.query).items()}
        self.respond(*dispatch(self.store, self.command, parsed.path, query, request))

    do_GET = handle_api
    do_POST = handle_api


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 8765), Handler) as server:
        print("BreakGraph fictional demo API at http://127.0.0.1:8765", flush=True)
        server.serve_forever()
