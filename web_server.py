"""Serve the Type2Learn frontend with Python's standard library."""

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit


ROOT = Path(__file__).resolve().parent


class SiteHandler(SimpleHTTPRequestHandler):
    def translate_path(self, request_path):
        path = unquote(urlsplit(request_path).path)
        if path.startswith('/data/'):
            data = ROOT / 'data'
            target = (data / path.removeprefix('/data/')).resolve()
            if target.is_relative_to(data):
                return str(target)
            return str(data / '__invalid_path__')
        return super().translate_path(request_path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8000)
    args = parser.parse_args()
    handler = partial(SiteHandler, directory=str(ROOT / 'web_src'))
    try:
        server = ThreadingHTTPServer(('127.0.0.1', args.port), handler)
    except OSError as error:
        parser.exit(1, f'启动失败：{error}。可用 --port 8001 换一个端口。\n')

    with server:
        print(f'Type2Learn: http://127.0.0.1:{server.server_port}/', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == '__main__':
    main()
