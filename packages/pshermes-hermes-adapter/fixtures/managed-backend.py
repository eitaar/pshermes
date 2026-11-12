"""Synthetic backend with a launcher PID distinct from the authenticated server PID."""
import json
import os
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

if '--backend-child' not in sys.argv:
    child = subprocess.Popen([sys.executable, '-B', __file__, '--backend-child'])
    try:
        sys.exit(child.wait())
    finally:
        if child.poll() is None:
            child.terminate()
else:
    # Fixture cleanup only: failed Node hosts must not leave synthetic servers behind.
    if os.name == 'nt' and os.environ.get('PSHERMES_BACKEND_FIXTURE_HOST_PID'):
        import ctypes
        from ctypes import wintypes
        from threading import Thread
        kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        host_handle = kernel.OpenProcess(0x100000, False, int(os.environ['PSHERMES_BACKEND_FIXTURE_HOST_PID']))
        if not host_handle:
            sys.exit(1)

        def await_host_exit():
            kernel.WaitForSingleObject(host_handle, 0xffffffff)
            kernel.CloseHandle(host_handle)
            os._exit(0)

        Thread(target=await_host_exit, daemon=True).start()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

        def answer(self, value):
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(json.dumps(value).encode())

        def authorized(self):
            if self.headers.get('Authorization') == 'Bearer ' + os.environ['HERMES_DASHBOARD_SESSION_TOKEN']:
                return True
            self.send_response(401)
            self.end_headers()
            return False

        def do_GET(self):
            if not self.authorized():
                return
            self.answer({'ok': True, 'protocolVersion': 1, 'role': 'serve', 'pid': os.getpid()})

        def do_POST(self):
            if not self.authorized():
                return
            try:
                length = int(self.headers.get('Content-Length', ''))
            except ValueError:
                self.send_error(400, 'length required')
                return
            try:
                body = json.loads(self.rfile.read(length))
            except (ValueError, UnicodeDecodeError):
                self.send_error(400, 'invalid body')
                return
            if body.get('action') == 'prepare':
                idle = os.environ.get('PSHERMES_BACKEND_FIXTURE_BUSY') != '1'
                self.answer({'ok': idle, 'idle': idle, 'token': 'fixture-retirement'})
            else:
                self.answer({'ok': body.get('action') == 'commit' and body.get('token') == 'fixture-retirement'})

    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    print(f'HERMES_BACKEND_READY port={server.server_port}', flush=True)
    server.serve_forever()
