"""Tiny static dev server with predictable development caching.

Source files remain no-store so edits are immediately visible. Baked images
and day manifests receive short-lived public cache headers so mode changes do
not refetch the entire world.

    python scripts/devserver.py [port] [directory]
"""
import http.server
import os
import sys
from urllib.parse import urlparse

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
DIRECTORY = sys.argv[2] if len(sys.argv) > 2 else "public"


class DevHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIRECTORY, **kwargs)

    def end_headers(self):
        path = urlparse(self.path).path.lower()
        extension = os.path.splitext(path)[1]
        if extension in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".json"}:
            # Baked textures and day manifests are stable between edits and
            # benefit substantially from browser caching during mode changes.
            # Code remains no-store so development edits are always immediate.
            max_age = "300" if extension == ".json" else "3600"
            self.send_header("Cache-Control", f"public, max-age={max_age}")
        else:
            self.send_header("Cache-Control", "no-store, must-revalidate")
            self.send_header("Pragma", "no-cache")
            self.send_header("Expires", "0")
        super().end_headers()


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


if __name__ == "__main__":
    os.chdir(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # repo root
    with Server(("", PORT), DevHandler) as httpd:
        print(f"dev server (no-cache) on http://localhost:{PORT}  serving ./{DIRECTORY}")
        httpd.serve_forever()
