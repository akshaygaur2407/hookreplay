"""Forward requests captured by HookReplay to a server on your own machine.

    export HOOKREPLAY_TOKEN=hr_...        # Account page -> API tokens
    python listen.py SLUG --to http://localhost:3000

Only new requests are forwarded; --last N also sends the newest N first.
Standard library only.
"""

import argparse
import http.client
import json
import os
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit

# describe the original connection, or were added by the hosting proxy
SKIP = {"host", "content-length", "connection", "keep-alive", "transfer-encoding",
        "accept-encoding", "upgrade", "te", "trailer", "proxy-connection",
        "true-client-ip", "rndr-id", "render-proxy-ttl", "cdn-loop"}
SKIP_PREFIXES = ("x-forwarded-", "cf-")


def forwardable(headers):
    return [(n, v) for n, v in headers
            if n.lower() not in SKIP and not n.lower().startswith(SKIP_PREFIXES)]


def target_path(base, path, query):
    full = base.rstrip("/") + ("" if path == "/" and base.rstrip("/") else path)
    return (full or "/") + (f"?{query}" if query else "")


def send(target, item, body):
    """Send one captured request to the local server and return its status."""
    url = urlsplit(target)
    cls = http.client.HTTPSConnection if url.scheme == "https" else http.client.HTTPConnection
    conn = cls(url.hostname, url.port, timeout=30)
    try:
        conn.putrequest(item["method"],
                        target_path(url.path, item["path"], item["query_string"]),
                        skip_accept_encoding=True)
        for name, value in forwardable(item["headers"]):
            conn.putheader(name, value)  # keeps order and repeated headers
        conn.putheader("Content-Length", str(len(body)))
        conn.endheaders(body)
        return conn.getresponse().status
    finally:
        conn.close()


def api(server, token, path):
    request = urllib.request.Request(server + path, headers={"Authorization": f"Bearer {token}"})
    with urllib.request.urlopen(request, timeout=90) as response:
        return response.read()


def poll(server, token, slug, target, after):
    """Forward everything newer than `after`, oldest first. Returns the new position."""
    base = f"/api/v1/endpoints/{slug}/requests"
    items = json.loads(api(server, token, f"{base}?after={after}&limit=100"))["items"]
    if len(items) == 100:
        print("More than 100 requests arrived at once; older ones were skipped.")
    for item in reversed(items):
        body = api(server, token, f"{base}/{item['id']}/body")
        try:
            result = send(target, item, body)
        except (OSError, http.client.HTTPException, ValueError) as exc:
            result = f"failed: {exc}"
        print(f"#{item['id']} {item['method']} {item['path']} -> {result}", flush=True)
        after = item["id"]
    return after


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("slug", help="the last part of your capture URL")
    parser.add_argument("--to", required=True, help="local address, e.g. http://localhost:3000")
    parser.add_argument("--server", default="https://hookreplay-7qru.onrender.com")
    parser.add_argument("--every", type=float, default=3, help="seconds between checks")
    parser.add_argument("--last", type=int, default=0, help="also send the newest N now")
    args = parser.parse_args()

    token = os.environ.get("HOOKREPLAY_TOKEN")
    if not token:
        sys.exit("Set HOOKREPLAY_TOKEN to an API token from your Account page.")
    if urlsplit(args.to).scheme not in ("http", "https"):
        sys.exit("--to must start with http:// or https://")
    server = args.server.rstrip("/")

    after = None
    while True:
        try:
            if after is None:  # find where "new" starts
                keep = min(max(args.last, 0), 99)
                url = f"/api/v1/endpoints/{args.slug}/requests?limit={keep + 1}"
                items = json.loads(api(server, token, url))["items"]
                after = items[keep]["id"] if len(items) > keep else 0
                print(f"Forwarding to {args.to}. Press Ctrl+C to stop.", flush=True)
            after = poll(server, token, args.slug, args.to, after)
        except urllib.error.HTTPError as exc:
            if exc.code in (401, 404):
                sys.exit("Token or endpoint not accepted. Check both.")
            print(f"Server answered {exc.code}; retrying.", flush=True)
            time.sleep(15)
        except (OSError, ValueError) as exc:
            print(f"Can't reach the server ({exc}); retrying.", flush=True)
            time.sleep(10)
        time.sleep(max(args.every, 1))


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nStopped.")
