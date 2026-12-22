// HTTP server. Node's built-in http, no framework. JSON API under /api, the web app from public/.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import cfg, { requireSecret } from './config.js';
import { initDb, db } from './db/index.js';
import { register, login, logoutEverywhere, authenticate, deleteAccount, publicUser, httpError } from './auth.js';
import { chatTurn } from './chat.js';
import * as memory from './memory/index.js';
import { warmEmbeddings } from './memory/embed.js';
import { generateImage, imagesEnabled, imagePath } from './images/index.js';
import { ingestDocument } from './documents.js';
import { searchEnabled } from './tools/web-search.js';
import { registerPaperBrainRoutes } from './compat/paperbrain.js';

const routes = [];
const route = (method, pattern, handler, { auth = true } = {}) => {
  const keys = [];
  const rx = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, rx, keys, handler, auth });
};

// ── API ──────────────────────────────────────────────────────────────────────
route('GET', '/api/health', async ({ user }) => (user ? {
  ok: true, database: db.kind, memory: cfg.memory.store,
  images: imagesEnabled() ? cfg.images.provider : 'off', search: searchEnabled() ? cfg.search.provider : 'off',
} : { ok: true }), { auth: false });   // details only for signed-in users

route('POST', '/api/auth/register', async ({ body, req }) => register(body, req), { auth: false });
route('POST', '/api/auth/login', async ({ body, req }) => login(body, req), { auth: false });
route('POST', '/api/auth/logout-all', async ({ user }) => { await logoutEverywhere(user.id); return { ok: true }; });
route('GET', '/api/me', async ({ user }) => publicUser(user));
route('DELETE', '/api/me', async ({ user, body, req }) => {
  // Deleting everything needs the password again, not just a (possibly stolen) token.
  await login({ email: user.email, password: body.password }, req).catch(() => { throw httpError(403, 'Confirm with your password ({"password": "..."})'); });
  await memory.forgetUser(user.id); await deleteAccount(user.id); return { ok: true };
});

route('POST', '/api/chat', async ({ user, body }) => chatTurn(user, body));
route('POST', '/api/chat/stream', async ({ user, body, res }) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', ...cors() });
  const emit = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  try { await chatTurn(user, body, emit); }
  catch (e) { console.error('[chat]', e.message); emit('error', { error: e.public || e.status < 500 ? e.message : 'Something went wrong on the server' }); }
  res.end();
  return SENT;
});

route('GET', '/api/conversations', async ({ user }) =>
  db.all('SELECT id, title, created_at, updated_at FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 200', [user.id]));
route('GET', '/api/conversations/:id/messages', async ({ user, params }) =>
  db.all('SELECT role, content, created_at FROM messages WHERE user_id = ? AND conversation_id = ? ORDER BY created_at', [user.id, params.id]));
route('DELETE', '/api/conversations/:id', async ({ user, params }) => {
  await db.run('DELETE FROM messages WHERE user_id = ? AND conversation_id = ?', [user.id, params.id]);
  await db.run('DELETE FROM conversations WHERE user_id = ? AND id = ?', [user.id, params.id]);
  return { ok: true };   // conversation history only; long-term memories are managed separately
});

route('GET', '/api/memories', async ({ user, query }) =>
  memory.list(user.id, { limit: Math.min(500, Number(query.get('limit')) || 100), offset: Number(query.get('offset')) || 0,
    includeSuperseded: query.get('all') === '1' }));
route('GET', '/api/memories/search', async ({ user, query }) => memory.search(user.id, query.get('q') || '', 10));
route('POST', '/api/memories', async ({ user, body }) => ({ id: await memory.remember(user.id, body.text, 'fact') }));
route('POST', '/api/memories/correct', async ({ user, body }) => memory.correct(user.id, String(body.wrong || ''), String(body.right || '')));
route('DELETE', '/api/memories/:id', async ({ user, params }) => ({ ok: await memory.forget(user.id, params.id) }));

route('POST', '/api/images', async ({ user, body }) => {
  const prompt = String(body.prompt || '').slice(0, 2000);
  if (!prompt.trim()) throw httpError(400, 'prompt is required');
  const shape = body.width > body.height ? { width: 1344, height: 768 } : body.width < body.height ? { width: 768, height: 1344 } : {};
  return generateImage(user.id, prompt, shape);   // fixed sizes only: no client-chosen GPU load
});
route('GET', '/api/images/:id', async ({ user, params, res }) => {
  const row = await db.one('SELECT file FROM images WHERE id = ? AND user_id = ?', [params.id, user.id]);
  if (!row) throw httpError(404, 'Not found');
  res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=86400' });
  res.end(await readFile(imagePath(user.id, row.file)));
  return SENT;
});

route('POST', '/api/documents', async ({ user, req, raw }) => {
  const name = decodeURIComponent(req.headers['x-filename'] || 'upload');
  return ingestDocument(user.id, raw, name, req.headers['content-type'] || '');
});
route('GET', '/api/documents', async ({ user }) =>
  db.all('SELECT id, filename, chunks, created_at FROM documents WHERE user_id = ? ORDER BY created_at DESC', [user.id]));

// ── plumbing ─────────────────────────────────────────────────────────────────
const SENT = Symbol('sent');
registerPaperBrainRoutes(route, SENT);   // root-level paths for the PaperBrain app (src/compat)
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };

function cors(origin) {
  const allowed = cfg.server.corsOrigins || [];
  if (!origin || !(allowed.includes('*') || allowed.includes(origin))) return {};
  return { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Filename', 'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS' };
}

async function readBody(req, limit) {
  const parts = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw httpError(413, 'Request too large'); parts.push(c); }
  return Buffer.concat(parts);
}

const publicRoot = resolve(cfg.server.publicDir);
async function serveStatic(pathname, res) {
  const file = normalize(join(publicRoot, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(publicRoot)) return false;
  try {
    if (!(await stat(file)).isFile()) return false;
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(await readFile(file));
    return true;
  } catch { return false; }
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  // The web app loads only its own files and your own images; nothing external, no inline script.
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

const server = createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  // A server address saved with a slash at the end arrives as //auth/login: treat it as /auth/login.
  const url = new URL(req.url.replace(/^\/{2,}/, '/'), 'http://x');
  const headers = { 'Content-Type': 'application/json', ...cors(req.headers.origin) };
  const send = (status, obj) => { if (!res.headersSent) res.writeHead(status, headers); res.end(JSON.stringify(obj)); };
  try {
    if (req.method === 'OPTIONS') { res.writeHead(204, cors(req.headers.origin)); return res.end(); }
    const r = routes.find(x => x.method === req.method && x.rx.test(url.pathname));
    if (!r) {
      if (!url.pathname.startsWith('/api/') && req.method === 'GET') {
        if (await serveStatic(url.pathname, res)) return;
        // single-page app fallback, for browsers only; API clients get a JSON 404
        if ((req.headers.accept || '').includes('text/html') && (await serveStatic('/', res))) return;
      }
      return send(404, { error: 'Not found' });
    }
    let params;
    try { params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(url.pathname.match(r.rx)[i + 1])])); }
    catch { return send(400, { error: 'Bad URL' }); }

    const user = await authenticate(req);
    if (r.auth && !user) return send(401, { error: 'Not signed in, or your session expired. Sign in again.' });

    let raw = Buffer.alloc(0), body = {};
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      // Big bodies only where files are uploaded (and only once signed in); everything else is small JSON.
      // Photos ride as base64 in JSON (about 4/3 of the file size).
      const big = r.auth && /^\/(api\/documents|upload|vision|edit-image|chat|chat\/stream)$/.test(url.pathname);
      raw = await readBody(req, big ? cfg.files.maxUploadMb * 1024 * 1024 : r.auth ? 1024 * 1024 : 16 * 1024);
      if ((req.headers['content-type'] || '').includes('application/json') && raw.length) {
        try { body = JSON.parse(raw.toString('utf8')); } catch { return send(400, { error: 'Invalid JSON' }); }
      }
    }
    const out = await r.handler({ req, res, user, params, body, raw, query: url.searchParams });
    if (out !== SENT) send(200, out ?? { ok: true });
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500) console.error(`[http] ${req.method} ${url.pathname}:`, e);
    if (!res.headersSent) send(status, { error: status >= 500 ? 'Server error' : e.message });
    else res.end();
  }
});

export async function startServer() {
  requireSecret();
  await initDb();
  await memory.initMemory();
  await new Promise((ok) => server.listen(cfg.server.port, cfg.server.host, ok));
  console.log(process.env.SYNAPSE_DOCKER === '1'
    ? `[synapse] web app + API on http://localhost:${process.env.SYNAPSE_PORT || 8080} (container port ${cfg.server.port})`
    : `[synapse] web app + API on http://${cfg.server.host === '0.0.0.0' ? 'localhost' : cfg.server.host}:${cfg.server.port}`);
  if (process.env.SYNAPSE_DOCKER !== '1' && cfg.server.host === '0.0.0.0') {
    const { lanUrls } = await import('./cli/setup.js');
    const lan = lanUrls(cfg.server.port);
    if (lan.length) console.log(`[synapse] on your network: ${lan.join('  ')}`);
  }
  console.log(`[synapse] inference ${cfg.inference.baseUrl}  model ${cfg.inference.model}`);
  warmEmbeddings();
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { server.close(); await db.close(); process.exit(0); });
}

// `node src/server.js` still works on its own (the Docker image uses it).
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await startServer();
