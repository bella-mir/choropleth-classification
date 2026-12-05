"""Local preview server for site/ that tells the browser not to cache anything,
so every reload shows the current files (python -m http.server allows caching).

Run:  python3 scripts/serve.py            -> http://localhost:8765
      python3 scripts/serve.py 9000       -> another port
"""
import functools
import http.server
import sys
from pathlib import Path

SITE = Path(__file__).resolve().parent.parent / "site"


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, max-age=0")
        super().end_headers()

    def log_message(self, *args):  # keep the terminal quiet
        pass


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    handler = functools.partial(NoCacheHandler, directory=str(SITE))
    with http.server.ThreadingHTTPServer(("127.0.0.1", port), handler) as httpd:
        print(f"Serving {SITE} at http://localhost:{port}  (Ctrl+C to stop)")
        httpd.serve_forever()
