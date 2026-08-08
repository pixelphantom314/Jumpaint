"""Tiny static dev server with source-safe, asset-friendly caching.

Source files and JSON stay no-store by default, so editing the game does not
require cache-busting every refresh. Heavy immutable-ish artwork (PNG/SVG,
GIF/WebP and fonts) is cacheable for one hour, which makes mode/world loads
noticeably faster. Set ``JUMPAINT_CACHE=all`` for a short cache on every file,
or ``JUMPAINT_CACHE=off`` to disable caching completely.

    python scripts/devserver.py [port] [directory]
"""
import http.server
import os
import sys
from urllib.parse import urlsplit

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
DIRECTORY = sys.argv[2] if len(sys.argv) > 2 else "public"
CACHE_MODE = os.environ.get("JUMPAINT_CACHE", "assets").lower()
ASSET_EXTENSIONS = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".ico", ".woff", ".woff2", ".ttf",
}


class CacheAwareHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIRECTORY, **kwargs)

    def end_headers(self):
        path = urlsplit(self.path).path
        extension = os.path.splitext(path)[1].lower()
        if CACHE_MODE == "all":
            # Useful when testing repeated mode changes; refresh to pick up
            # edits, then reuse everything for a short period.
            self.send_header("Cache-Control", "public, max-age=60")
        elif CACHE_MODE in {"off", "none", "no-cache"}:
            self.send_header("Cache-Control", "no-store, must-revalidate")
            self.send_header("Pragma", "no-cache")
            self.send_header("Expires", "0")
        elif extension in ASSET_EXTENSIONS:
            self.send_header("Cache-Control", "public, max-age=3600")
        else:
            # HTML, JS, CSS and JSON are intentionally fresh during the jam.
            self.send_header("Cache-Control", "no-store, must-revalidate")
            self.send_header("Pragma", "no-cache")
            self.send_header("Expires", "0")
        super().end_headers()


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


if __name__ == "__main__":
    os.chdir(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # repo root
    with Server(("", PORT), CacheAwareHandler) as httpd:
        print(f"dev server (cache={CACHE_MODE}) on http://localhost:{PORT}  serving ./{DIRECTORY}")
        httpd.serve_forever()
