import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('./', import.meta.url));
const port = Number(process.argv[2] || 4174);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.md': 'text/plain', '.txt': 'text/plain', '.ttf': 'font/ttf' };

createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://localhost');
    const filename = resolve(root, `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`);
    const location = relative(root, filename);
    if (location.startsWith('..') || location.split(/[\\/]/).some(segment => segment.startsWith('.'))) throw new Error();
    const info = await stat(filename);
    if (!info.isFile()) throw new Error();
    const type = types[extname(filename)] || 'application/octet-stream';
    const contentType = type.startsWith('font/') ? type : `${type}; charset=utf-8`;
    response.writeHead(200, { 'Content-Type': contentType, 'Content-Length': info.size, 'Cache-Control': 'no-cache' });
    if (request.method === 'HEAD') response.end();
    else createReadStream(filename).pipe(response);
  } catch {
    response.writeHead(404).end('Not found');
  }
}).listen(port, 'localhost', () => console.log(`LogicForge is running at http://localhost:${port}`));
