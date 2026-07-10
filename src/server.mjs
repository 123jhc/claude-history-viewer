import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SessionStore } from './session-store.mjs';
import { searchSessions, SEARCH_LIMITS } from './search.mjs';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1']);
const publicDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const staticAssets = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/assets/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }],
  ['/assets/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }]
]);

function securityHeaders(contentType = 'application/json; charset=utf-8') {
  const isDocument = contentType.startsWith('text/html');
  return {
    'Cache-Control': 'no-store, max-age=0',
    'Content-Security-Policy': isDocument
      ? "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'"
      : "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    'Content-Type': contentType,
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY'
  };
}

function writeResponse(request, response, status, payload, contentType) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  response.writeHead(status, securityHeaders(contentType));
  if (request.method === 'HEAD') response.end();
  else response.end(body);
}

async function writeSearchResponse(request, response, results) {
  response.writeHead(200, securityHeaders('application/x-ndjson; charset=utf-8'));
  if (request.method === 'HEAD') {
    response.end();
    return;
  }

  for await (const result of results) {
    if (response.destroyed || response.writableEnded) return;
    if (!response.write(`${JSON.stringify(result)}\n`)) {
      await new Promise((resolve) => {
        const done = () => {
          response.off('drain', done);
          response.off('close', done);
          resolve();
        };
        response.once('drain', done);
        response.once('close', done);
      });
    }
  }
  if (!response.destroyed && !response.writableEnded) response.end();
}

function tokenMatches(request, token) {
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith('Bearer ')) return false;
  const supplied = Buffer.from(authorization.slice(7));
  const expected = Buffer.from(token);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

async function readStaticAsset(pathname) {
  const asset = staticAssets.get(pathname);
  if (!asset) return null;
  return {
    body: await readFile(path.join(publicDirectory, asset.file), 'utf8'),
    type: asset.type
  };
}

export function createViewerServer({
  configDir,
  env,
  home,
  host = '127.0.0.1',
  port = 0,
  token = randomBytes(32).toString('base64url'),
  idleTimeoutMs = 0,
  maxInlineToolResultChars,
  readSidecar,
  store = new SessionStore({ configDir, env, home, maxInlineToolResultChars, readSidecar })
} = {}) {
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new TypeError('Viewer host must be the explicit IPv4 or IPv6 loopback address.');
  }

  let origin = null;
  let idleTimer = null;
  let activeRequests = 0;
  const scheduleIdleTimer = () => {
    if (idleTimeoutMs <= 0 || !server.listening || activeRequests > 0) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      server.close();
    }, idleTimeoutMs);
  };
  const trackActiveRequest = (response) => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    activeRequests += 1;
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      activeRequests = Math.max(0, activeRequests - 1);
      scheduleIdleTimer();
    };
    response.once('finish', end);
    response.once('close', end);
  };
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url || '/', origin || `http://${host}`);
      const expectedHost = origin ? new URL(origin).host : null;

      if (expectedHost && request.headers.host !== expectedHost) {
        writeResponse(request, response, 421, { error: 'invalid-host' });
        return;
      }

      if (origin && request.headers.origin && request.headers.origin !== origin) {
        writeResponse(request, response, 403, { error: 'invalid-origin' });
        return;
      }

      if (!['GET', 'HEAD'].includes(request.method)) {
        writeResponse(request, response, 405, { error: 'method-not-allowed' });
        return;
      }

      if (!url.pathname.startsWith('/api/')) {
        const asset = await readStaticAsset(url.pathname);
        if (asset) {
          writeResponse(request, response, 200, asset.body, asset.type);
          return;
        }
        writeResponse(request, response, 404, { error: 'not-found' });
        return;
      }

      if (!tokenMatches(request, token)) {
        writeResponse(request, response, 401, { error: 'unauthorized' });
        return;
      }

      trackActiveRequest(response);

      if (url.pathname === '/api/sessions') {
        writeResponse(request, response, 200, await store.list());
        return;
      }

      if (url.pathname === '/api/heartbeat') {
        writeResponse(request, response, 200, { ok: true });
        return;
      }

      if (url.pathname === '/api/search') {
        const query = url.searchParams.get('q');
        if (!query || query.length > SEARCH_LIMITS.queryChars) {
          writeResponse(request, response, 400, { error: 'invalid-query' });
          return;
        }
        const controller = new AbortController();
        request.once('aborted', () => controller.abort());
        response.once('close', () => controller.abort());
        await writeSearchResponse(request, response, searchSessions(store, {
          query,
          caseSensitive: url.searchParams.get('caseSensitive') === '1',
          signal: controller.signal
        }));
        return;
      }

      const sessionMatch = url.pathname.match(/^\/api\/sessions\/([A-Za-z0-9_-]{1,128})$/);
      if (sessionMatch) {
        const requestedOffset = url.searchParams.get('sinceOffset');
        const startOffset = requestedOffset == null ? 0 : Number(requestedOffset);
        const requestedLine = url.searchParams.get('sinceLine');
        const lineNumberOffset = requestedLine == null ? 0 : Number(requestedLine);
        if (!Number.isSafeInteger(startOffset) || startOffset < 0 || !Number.isSafeInteger(lineNumberOffset) || lineNumberOffset < 0) {
          writeResponse(request, response, 400, { error: 'invalid-offset' });
          return;
        }

        const result = await store.read(sessionMatch[1], { startOffset, lineNumberOffset });
        if (!result) {
          writeResponse(request, response, 404, { error: 'session-not-found' });
          return;
        }
        writeResponse(request, response, 200, result);
        return;
      }

      const toolResultMatch = url.pathname.match(/^\/api\/sessions\/([A-Za-z0-9_-]{1,128})\/tool-results\/([A-Za-z0-9_-]{24})$/);
      if (toolResultMatch) {
        const result = await store.readDeferredToolResult(toolResultMatch[1], toolResultMatch[2]);
        if (!result) {
          writeResponse(request, response, 404, { error: 'tool-result-not-found' });
          return;
        }
        writeResponse(request, response, 200, result);
        return;
      }

      writeResponse(request, response, 404, { error: 'not-found' });
    } catch {
      if (response.headersSent) response.destroy();
      else writeResponse(request, response, 500, { error: 'internal-error' });
    }
  });

  return {
    host,
    port,
    token,
    store,
    server,
    get origin() {
      return origin;
    },
    async listen() {
      if (server.listening) return origin;
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          resolve();
        });
      });
      const address = server.address();
      const displayHost = address.family === 'IPv6' ? `[${address.address}]` : address.address;
      origin = `http://${displayHost}:${address.port}`;
      scheduleIdleTimer();
      return origin;
    },
    async close() {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = null;
      if (!server.listening) return;
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  };
}
