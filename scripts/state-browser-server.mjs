/** 仅本机、零依赖的状态浏览器验证服务；没有写文件、安装或生产数据入口。 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createFixtures, hash, jsonBytes, NOW } from '../test/crypto-fixtures.mjs';

const rootDirectory = resolve(fileURLToPath(new URL('..', import.meta.url)));
const fixtures = createFixtures();
const bytes = jsonBytes(fixtures.root);
const onlineRecord = document => {
  const data = jsonBytes(document);
  const sha256 = hash(data);
  return {
    document, sha256, bytes: data.length,
    watermark: { rootVersion: document.signed.rootVersion, sequence: document.signed.sequence, sha256 },
  };
};
const publicState = JSON.stringify({
  format: 1, registry: 'weftale.official', revision: 1, clockHighWater: NOW,
  root: { document: fixtures.root, sha256: hash(bytes), bytes: bytes.length },
  catalog: onlineRecord(fixtures.head),
  revocations: { ...onlineRecord(fixtures.revocation), recoveryOnly: false }, lastRecovery: null,
});
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  response.setHeader('cache-control', 'no-store');
  response.setHeader('x-content-type-options', 'nosniff');
  if (request.method === 'POST' && path === '/test/state-browser-report') {
    let size = 0;
    const chunks = [];
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 65536) { response.writeHead(413).end(); return; }
      chunks.push(chunk);
    }
    try {
      const report = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      console.log(JSON.stringify({ browserReport: report }));
      response.writeHead(204).end();
    } catch { response.writeHead(400).end(); }
    return;
  }
  if (request.method !== 'GET') { response.writeHead(405).end(); return; }
  if (path === '/test/state-browser-fixtures.json') {
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end(publicState);
    return;
  }
  if (!(path === '/test/state-browser.html' || path === '/test/state-browser.mjs' ||
      /^\/src\/(?:protocol|state|storage)\/[a-z0-9-]+\.mjs$/.test(path))) {
    response.writeHead(404).end(); return;
  }
  try {
    const content = await readFile(resolve(rootDirectory, '.' + path));
    response.writeHead(200, { 'content-type': path.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8' }).end(content);
  } catch { response.writeHead(404).end(); }
});
server.listen(0, '127.0.0.1', () => {
  console.log(JSON.stringify({ url: 'http://127.0.0.1:' + server.address().port + '/test/state-browser.html' }));
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
