// Email + password accounts, bcrypt hashes, JWT bearer tokens.
// token_version lets "log out everywhere" invalidate every token already issued.
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomUUID, createPublicKey } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import cfg from './config.js';
import { db } from './db/index.js';

const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DUMMY_HASH = bcrypt.hashSync('timing-equaliser-not-a-password', 12);

// Brute-force protection, counting FAILED sign-ins only (a success clears them).
//  - per account: a growing delay, never a long hard lock, so a stranger can't keep you out;
//  - per (account, client): the strict limit, so guessing from one place is slow.
// Behind Tailscale serve / a tunnel the socket peer is 127.0.0.1; the real client is then taken
// from the proxy's header (only trusted when the peer IS loopback).
const failures = new Map();   // key -> { n, until }
setInterval(() => { const now = Date.now(); for (const [k, v] of failures) if (now - v.at > 60 * 60 * 1000) failures.delete(k); }, 10 * 60 * 1000).unref();
function clientOf(req) {
  const peer = req?.socket?.remoteAddress || 'unknown';
  const loopback = /^(127\.|::1$|::ffff:127\.)/.test(peer);
  const fwd = loopback && (req.headers['tailscale-user-login'] || String(req.headers['x-forwarded-for'] || '').split(',')[0].trim());
  return String(fwd || peer).slice(0, 100);
}
function blockedFor(key) {
  const f = failures.get(key);
  return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 1000) : 0;
}
function fail(key, freeTries, maxDelayS) {
  const f = failures.get(key) || { n: 0, until: 0, at: 0 };
  f.n++; f.at = Date.now();
  if (f.n > freeTries) f.until = Date.now() + Math.min(maxDelayS, 2 ** (f.n - freeTries)) * 1000;
  failures.set(key, f);
}
const regAttempts = new Map();
function regLimited(key) {
  const now = Date.now();
  const list = (regAttempts.get(key) || []).filter(t => now - t < 60 * 60 * 1000);
  list.push(now); regAttempts.set(key, list.slice(-20));
  if (regAttempts.size > 5000) regAttempts.clear();
  return list.length > 5;
}

function issue(user) {
  return jwt.sign({ sub: user.id, v: user.token_version }, cfg.auth.jwtSecret, { algorithm: 'HS256', expiresIn: `${cfg.auth.tokenTtlDays}d` });
}

const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role });

// fromCli: setup / `synapse useradd` (run by whoever owns the machine). Over the network the first
// account cannot be claimed: a fresh server reached through a tunnel must not hand admin to a stranger.
export async function register({ email, password, name = '' }, req, { fromCli = false } = {}) {
  email = String(email || '').trim().toLowerCase();
  if (email.length > 254 || String(password || '').length > 200) throw httpError(400, 'Email or password too long');
  if (req && regLimited(clientOf(req))) throw httpError(429, 'Too many sign-ups from here. Try again later.');
  if (!EMAIL_RX.test(email)) throw httpError(400, 'A valid email is required');
  if (String(password || '').length < 8) throw httpError(400, 'Password must be at least 8 characters');
  // bcrypt only uses the first 72 bytes; refuse longer so two different passwords can't match.
  if (Buffer.byteLength(String(password)) > 72) throw httpError(400, 'Password must be at most 72 bytes');
  const count = (await db.one('SELECT COUNT(*) AS n FROM users'))?.n ?? 0;
  // The very first account is the admin, and is made on the machine itself (synapse setup / useradd).
  if (Number(count) === 0 && !fromCli) throw httpError(403, 'No owner account yet. Create it on the server: synapse setup (or synapse useradd you@example.com)');
  if (Number(count) > 0 && !cfg.auth.allowRegistration && !fromCli) throw httpError(403, 'Registration is closed');
  if (await db.one('SELECT id FROM users WHERE email = ?', [email])) throw httpError(409, 'That email is already registered');
  const user = {
    id: randomUUID(), email, name: String(name).slice(0, 100),
    password: await bcrypt.hash(String(password), 12),
    role: Number(count) === 0 ? 'admin' : 'user', token_version: 0,
  };
  await db.run('INSERT INTO users (id, email, password, name, role, token_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [user.id, user.email, user.password, user.name, user.role, 0, Date.now()]);
  return { token: issue(user), user: publicUser(user) };
}

export async function login({ email, password }, req) {
  const e = String(email || '').trim().toLowerCase();
  if (e.length > 254 || String(password || '').length > 200) throw httpError(401, 'Wrong email or password');
  const who = `${e}|${clientOf(req)}`;
  const wait = Math.max(blockedFor(`a:${e}`), blockedFor(`c:${who}`));
  if (wait) throw httpError(429, `Too many failed sign-ins. Try again in ${wait} seconds.`);
  const user = await db.one('SELECT * FROM users WHERE email = ?', [e]);
  // Same work whether or not the account exists, so response time doesn't reveal which emails are registered.
  const okPw = await bcrypt.compare(String(password || '').slice(0, 200), user ? user.password : DUMMY_HASH);
  if (!user || !okPw) {
    fail(`a:${e}`, 10, 60);          // the account: at most a 1-minute wait, so nobody can lock you out
    fail(`c:${who}`, 5, 15 * 60);    // this account from this client: up to 15 minutes
    throw httpError(401, 'Wrong email or password');
  }
  failures.delete(`a:${e}`); failures.delete(`c:${who}`);
  return { token: issue(user), user: publicUser(user) };
}

// ── Sign in with Apple ──────────────────────────────────────────────────────
// The app sends Apple's identity token. It is a JWT signed by Apple: check the signature against
// Apple's published keys, the issuer, the audience (our app ids) and expiry. Apple's `sub` is the
// stable id; email is only trusted when Apple marks it verified.
let appleKeys = { at: 0, keys: [] };
async function appleKey(kid) {
  if (Date.now() - appleKeys.at > 60 * 60 * 1000 || !appleKeys.keys.some(k => k.kid === kid)) {
    const r = await fetch('https://appleid.apple.com/auth/keys', { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw httpError(502, 'Could not reach Apple to check the sign-in');
    appleKeys = { at: Date.now(), keys: (await r.json()).keys || [] };
  }
  const jwk = appleKeys.keys.find(k => k.kid === kid);
  if (!jwk) throw httpError(401, 'Apple sign-in could not be verified');
  return createPublicKey({ key: jwk, format: 'jwk' });
}

export async function appleSignIn({ identityToken, fullName }, req) {
  if (!cfg.auth.appleSignIn) throw httpError(404, 'Sign in with Apple is turned off on this server');
  const token = String(identityToken || '');
  const header = jwt.decode(token, { complete: true })?.header;
  if (!header?.kid) throw httpError(400, 'identityToken is required');
  let claims;
  try {
    claims = jwt.verify(token, await appleKey(header.kid), {
      algorithms: ['RS256'], issuer: 'https://appleid.apple.com', audience: cfg.auth.appleAudiences,
    });
  } catch (e) {
    if (e.status) throw e;
    throw httpError(401, 'Apple sign-in could not be verified');
  }
  const sub = String(claims.sub || '');
  if (!sub) throw httpError(401, 'Apple sign-in could not be verified');

  const linked = await db.one('SELECT u.* FROM apple_accounts a JOIN users u ON u.id = a.user_id WHERE a.sub = ?', [sub]);
  if (linked) return { token: issue(linked), user: publicUser(linked) };

  const verified = claims.email_verified === true || claims.email_verified === 'true';
  const email = verified ? String(claims.email || '').trim().toLowerCase() : '';
  // An existing account with the same verified email: link it (same person, same address).
  let user = email ? await db.one('SELECT * FROM users WHERE email = ?', [email]) : null;
  if (!user) {
    const count = Number((await db.one('SELECT COUNT(*) AS n FROM users'))?.n ?? 0);
    if (count === 0) throw httpError(403, 'No owner account yet. Create it on the server: synapse setup (or synapse useradd you@example.com)');
    if (!cfg.auth.allowRegistration) throw httpError(403, 'Registration is closed');
    if (req && regLimited(clientOf(req))) throw httpError(429, 'Too many sign-ups from here. Try again later.');
    const name = [fullName?.givenName, fullName?.familyName].filter(Boolean).join(' ').slice(0, 100);
    user = {
      id: randomUUID(),
      // Hidden-email users get a placeholder that can never receive mail or log in by password.
      email: email || `apple-${sub.replace(/[^\w.-]/g, '').slice(0, 60)}@apple.invalid`,
      name, role: 'user', token_version: 0,
    };
    // No password: '!' is never a valid bcrypt hash, so password sign-in always fails for it.
    await db.run('INSERT INTO users (id, email, password, name, role, token_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [user.id, user.email, '!', user.name, user.role, 0, Date.now()]);
  }
  await db.run('INSERT INTO apple_accounts (sub, user_id, created_at) VALUES (?, ?, ?)', [sub, user.id, Date.now()]);
  return { token: issue(user), user: publicUser(user) };
}

export async function logoutEverywhere(userId) {
  await db.run('UPDATE users SET token_version = token_version + 1 WHERE id = ?', [userId]);
}

// Returns the user for a request, or null. Never throws.
export async function authenticate(req) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return null;
  try {
    const claims = jwt.verify(token, cfg.auth.jwtSecret, { algorithms: ['HS256'] });
    const user = await db.one('SELECT id, email, name, role, token_version FROM users WHERE id = ?', [claims.sub]);
    if (!user || Number(user.token_version) !== Number(claims.v)) return null;
    return user;
  } catch { return null; }
}

export async function deleteAccount(userId) {
  await db.run('DELETE FROM users WHERE id = ?', [userId]);   // ON DELETE CASCADE clears the rest
  // Generated images and saved files live on disk, not in the database.
  await rm(join(cfg.dataDir, 'images', String(userId).replace(/[^\w-]/g, '')), { recursive: true, force: true });
  await rm(join(cfg.dataDir, 'workspace', String(userId).replace(/[^\w-]/g, '')), { recursive: true, force: true });
}

export function httpError(status, message) {
  const e = new Error(message); e.status = status; return e;
}

export { publicUser };
