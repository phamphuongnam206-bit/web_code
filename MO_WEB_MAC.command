#!/bin/sh
# Mo trang Theo doi xe tren macOS: may chu localhost (Python co san) + Edge (hoac Chrome).
# Localhost la "secure context" nen Chrome cho dung Web Bluetooth (BLE) va Web Serial.
cd "$(dirname "$0")" || exit 1
PAGE="xe_live.html"

if [ ! -f "$PAGE" ]; then
  echo "LOI: khong thay $PAGE. Tai lai toan bo repo NhungMonitor_Web."; read -r _; exit 1
fi
if open -Ra "Microsoft Edge" 2>/dev/null; then BROWSER="Microsoft Edge"
elif open -Ra "Google Chrome" 2>/dev/null; then BROWSER="Google Chrome"
else
  BROWSER="Safari"
  echo "CANH BAO: chua cai Microsoft Edge / Google Chrome. Safari khong ho tro Web Bluetooth."
fi

if [ -x "$HOME/.platformio/penv/bin/python" ]; then
  py="$HOME/.platformio/penv/bin/python"
elif command -v python3 >/dev/null 2>&1 && python3 -V >/dev/null 2>&1; then
  py=python3
else
  echo "LOI: khong tim thay Python 3 de chay may chu localhost."
  echo "Cai bang lenh:  xcode-select --install   (hoac tai tu python.org), roi chay lai."
  echo "Tam thoi mo truc tiep tep HTML (BLE co the bi Chrome chan khi mo bang file://)."
  open -a "$BROWSER" "$PWD/$PAGE"
  read -r _; exit 1
fi


exec "$py" - "$PAGE" "$BROWSER" <<'PY'
import errno, subprocess, sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

page, browser = sys.argv[1], sys.argv[2]
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):  # khong in moi request ra Terminal
        pass
    def end_headers(self):         # luon tai ban moi nhat cua trang
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

try:
    server = ThreadingHTTPServer(("127.0.0.1", 8765), Quiet)
except OSError as exc:
    if exc.errno != errno.EADDRINUSE:
        print("LOI: khong mo duoc may chu localhost:", exc); input(); sys.exit(1)
    server = ThreadingHTTPServer(("127.0.0.1", 0), Quiet)   # cong 8765 ban: chon cong trong
with server:
    url = "http://127.0.0.1:{}/{}".format(server.server_port, page)
    print("Theo doi xe:", url, "(ma 2712)", flush=True)
    print("Giu cua so nay mo trong luc dung. Nhan Control+C de tat.", flush=True)
    subprocess.run(["open", "-a", browser, url], check=False)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
PY
