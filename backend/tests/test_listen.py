import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

from scripts import listen


def test_paths_and_headers():
    assert listen.target_path("", "/", "") == "/"
    assert listen.target_path("/hooks", "/", "a=1") == "/hooks?a=1"
    assert listen.target_path("/hooks/", "/pay", "") == "/hooks/pay"
    headers = [["Host", "x"], ["CF-Ray", "1"], ["X-Forwarded-For", "y"], ["X-Signature", "s"]]
    assert listen.forwardable(headers) == [("X-Signature", "s")]


def test_send_keeps_bytes_and_repeated_headers():
    seen = {}

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            seen["path"] = self.path
            seen["x"] = self.headers.get_all("x-a")
            seen["body"] = self.rfile.read(int(self.headers["Content-Length"]))
            self.send_response(201)
            self.end_headers()

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.handle_request, daemon=True).start()
    item = {"method": "POST", "path": "/pay", "query_string": "a=1",
            "headers": [["x-a", "1"], ["x-a", "2"]]}
    status = listen.send(f"http://127.0.0.1:{server.server_port}", item, b"\x00\xff")
    server.server_close()
    assert status == 201
    assert seen == {"path": "/pay?a=1", "x": ["1", "2"], "body": b"\x00\xff"}
