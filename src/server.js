import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDatabase, seedDatabase } from './db.js';
import { AppError } from './domain/validation.js';
import { authenticate, executeTransfer, quoteTransfer } from './transfer-service.js';

const PUBLIC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../public');
const MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8']
]);

function sendJson(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 16_384)
      throw new AppError(400, 'DATOS_INVALIDOS', 'La solicitud excede el tamaño permitido.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new AppError(400, 'DATOS_INVALIDOS', 'La solicitud no tiene un formato válido.');
  }
}

function setSecurityHeaders(response) {
  response.setHeader('Cache-Control', 'no-store, max-age=0');
  response.setHeader('Pragma', 'no-cache');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  response.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
  );
}

function getIdentity(request) {
  const authorization = request.headers.authorization ?? '';
  const match = /^Bearer ([A-Za-z0-9-]+)$/.exec(authorization);
  if (!match) throw new AppError(401, 'NO_AUTORIZADO', 'Inicia sesión para continuar.');
  return authenticate(match[1]);
}

async function serveStatic(pathname, response) {
  const assets = new Map([
    ['/', 'index.html'],
    ['/index.html', 'index.html'],
    ['/styles.css', 'styles.css'],
    ['/app.js', 'app.js']
  ]);
  const filename = assets.get(pathname);
  if (!filename) return false;
  const content = await readFile(resolve(PUBLIC_DIR, filename));
  response.writeHead(200, { 'Content-Type': MIME_TYPES.get(extname(filename)) });
  response.end(content);
  return true;
}

export function createAppServer(db) {
  return createServer(async (request, response) => {
    setSecurityHeaders(response);
    try {
      const url = new URL(request.url, 'http://localhost');
      if (request.method === 'GET' && (await serveStatic(url.pathname, response))) return;

      const identity = getIdentity(request);
      const input = await readJson(request);
      if (request.method === 'POST' && url.pathname === '/v1/transferencias/cotizacion') {
        sendJson(response, 200, quoteTransfer(db, identity, input));
        return;
      }
      if (request.method === 'POST' && url.pathname === '/v1/transferencias') {
        const result = executeTransfer(db, identity, input, request.headers['idempotency-key']);
        sendJson(response, 201, result);
        return;
      }
      sendJson(response, 404, {
        codigo: 'NO_ENCONTRADO',
        mensaje: 'No encontramos esa operación.'
      });
    } catch (error) {
      if (error instanceof AppError) {
        sendJson(response, error.status, { codigo: error.code, mensaje: error.message });
        return;
      }
      sendJson(response, 500, {
        codigo: 'ERROR_INTERNO',
        mensaje: 'No pudimos completar la operación. Inténtalo más tarde.'
      });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const db = createDatabase();
  seedDatabase(db);
  const port = Number(process.env.PORT ?? 3000);
  createAppServer(db).listen(port, () =>
    process.stdout.write(`Servidor listo en http://localhost:${port}\n`)
  );
}
