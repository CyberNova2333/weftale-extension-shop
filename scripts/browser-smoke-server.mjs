/** 只绑定 loopback、只提供公开测试模块的临时验证服务器。Ctrl+C 停止。 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createBrowserVectors } from '../test/browser-vectors.mjs';

const root = new URL('../', import.meta.url);
const files = new Map([
  ['/test/browser-smoke.html', 'text/html; charset=utf-8'],
  ['/test/browser-smoke.mjs', 'text/javascript; charset=utf-8'],
  ...['index', 'errors', 'json', 'semver', 'validate', 'verify'].map(name => ['/src/protocol/' + name + '.mjs', 'text/javascript; charset=utf-8']),
]);
const publicVectors = JSON.stringify(createBrowserVectors());
const server = createServer(async (request, response) => {
  const headers = {
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Opener-Policy': 'same-origin',
  };
  if (request.method !== 'GET') {
    response.writeHead(405, { ...headers, Allow: 'GET' }).end();
    return;
  }
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  if (path === '/favicon.ico') { response.writeHead(204, headers).end(); return; }
  if (path === '/test/browser-vectors.json') {
    response.writeHead(200, { ...headers, 'Content-Type': 'application/json; charset=utf-8' }).end(publicVectors);
    return;
  }
  if (!files.has(path)) { response.writeHead(404, headers).end(); return; }
  try {
    const bytes = await readFile(fileURLToPath(new URL('.' + path, root)));
    response.writeHead(200, { ...headers, 'Content-Type': files.get(path) }).end(bytes);
  } catch {
    response.writeHead(500, headers).end('公开测试文件无法读取');
  }
});
server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  console.log(JSON.stringify({ url: 'http://127.0.0.1:' + address.port + '/test/browser-smoke.html', pid: process.pid, node: process.versions.node }));
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { server.close(); server.closeAllConnections(); });
}
