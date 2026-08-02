"""Tiny static dev server that disables caching.

Plain `python -m http.server` sends Last-Modified but no Cache-Control, so
browsers heuristically cache ES modules and serve stale files during dev.
This server sends `no-store` so every reload fetches fresh source.

    python scripts/devserver.py [port] [directory]
"""
import http.server
import os
import sys

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
DIRECTORY = sys.argv[2] if len(sys.argv) > 2 else "public"


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIRECTORY, **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


if __name__ == "__main__":
    os.chdir(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # repo root
    with Server(("", PORT), NoCacheHandler) as httpd:
        print(f"dev server (no-cache) on http://localhost:{PORT}  serving ./{DIRECTORY}")
        httpd.serve_forever()
