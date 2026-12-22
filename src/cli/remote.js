// Remote mode: the same terminal chat, talking to another server over HTTP instead of in-process.
// It speaks the PaperBrain app protocol (/auth/login, /chat/stream, /reset ...), which both
// Open Synapse and the PaperBrain backend understand, so one CLI reaches either.
//
//   synapse login <name> <url>        sign in once; the token is saved in ~/.open-synapse/remotes.json
//   synapse chat --server <name|url>  chat there
import { readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { HOME } from '../config.js';
import { ask, askHidden, readLine, closePrompts, cyan, dim, bold, green, red, yellow, ok, bad } from './ui.js';
import { statusBar, width, fmtTokens } from './panel.js';
import { cleanForTerminal } from '../safety.js';
import { LOGO, LOGO_SUB, VERSION } from './ui.js';

const FILE = join(HOME, 'remotes.json');
const load = () => { try { return JSON.parse(readFileSync(FILE, 'utf8')); } catch { return {}; } };
function save(all) {
  mkdirSync(HOME, { recursive: true });
  writeFileSync(FILE, JSON.stringify(all, null, 2), { mode: 0o600 });
  try { chmodSync(FILE, 0o600); } catch { /* windows */ }
}

export function resolveRemote(nameOrUrl) {
  const all = load();
  if (all[nameOrUrl]) return { name: nameOrUrl, ...all[nameOrUrl] };
  const hit = Object.entries(all).find(([, r]) => r.url === String(nameOrUrl).replace(/\/+$/, ''));
  if (hit) return { name: hit[0], ...hit[1] };
  return null;
}

export async function login(name, url, f = {}) {
  if (!name) { console.log('usage: synapse login <name> <url> [--email E --password P | --token T]'); return false; }
  const prev = load()[name];
  url = String(url || prev?.url || '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(url)) { bad('give the server URL, e.g. http://192.168.1.20:8080'); return false; }
  if (/^http:\/\//.test(url) && !/^http:\/\/(localhost|127\.|\[::1\])/.test(url)) {
    console.log(dim('  note: plain http to another machine sends your password and token unencrypted. Use Tailscale (https://...ts.net) when you can.'));
  }
  let token = f.token, email = f.email;
  if (!token) {
    email = email || (await ask('Email', prev?.email || ''));
    const password = f.password || (await askHidden('Password (hidden)'));
    const res = await fetch(`${url}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }), signal: AbortSignal.timeout(15000),
    }).catch((e) => ({ ok: false, status: 0, json: async () => ({ error: e.message }) }));
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.token) { bad(`login failed: ${data.error || `HTTP ${res.status}`}`); closePrompts(); return false; }
    token = data.token;
  }
  const all = load();
  all[name] = { url, email: email || null, token, savedAt: new Date().toISOString() };
  if (f.default) all._default = name;
  save(all);
  ok(`signed in to ${name} (${url}).`);
  console.log(f.default ? `  ${bold('synapse chat')} now talks to ${name} (use --local for this machine's own setup).`
                        : `  Chat with: synapse chat --server ${name}   (make it the default: synapse use ${name})`);
  closePrompts();
  return true;
}

// `synapse use <name>` makes plain `synapse chat` talk to that server; `synapse use --local` undoes it.
export function useDefault(name) {
  const all = load();
  if (!name || name === 'local-setup') { delete all._default; save(all); ok('synapse chat now uses this machine\'s own setup'); return true; }
  if (!all[name]) { bad(`no saved server "${name}". First: synapse login ${name} <url>`); return false; }
  all._default = name; save(all);
  ok(`synapse chat now talks to ${name} (${all[name].url})`);
  return true;
}
export const defaultRemote = () => load()._default || null;

export function logout(name) {
  const all = load();
  if (!all[name]) { bad(`no saved server "${name}"`); return false; }
  delete all[name]; if (all._default === name) delete all._default; save(all); ok(`forgot ${name}`); return true;
}

export function listRemotes() {
  const all = load();
  const names = Object.keys(all).filter(n => n !== '_default');
  if (!names.length) { console.log(dim('no saved servers. Add one: synapse login <name> <url>')); return; }
  for (const n of names) console.log(`  ${bold(n)}  ${all[n].url}  ${dim(all[n].email || '')}${all._default === n ? '  ' + bold('(default for synapse chat)') : ''}`);
}

async function call(r, method, path, body, ms = 15000) {
  const res = await fetch(r.url + path, {
    method, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(ms),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${r.token}` },
  });
  return { status: res.status, json: await res.json().catch(() => null), res };
}

// Markdown **bold** -> terminal bold while streaming.
function boldStream() {
  let on = false, held = '';
  const tty = process.stdout.isTTY && !process.env.NO_COLOR;
  return (t) => {
    let s = held + t, o = ''; held = '';
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '*' && i === s.length - 1) { held = '*'; break; }
      if (s[i] === '*' && s[i + 1] === '*') { on = !on; o += tty ? (on ? '\x1b[1m' : '\x1b[22m') : ''; i++; continue; }
      o += s[i];
    }
    return o;
  };
}

async function saveImage(r, url) {
  const full = new URL(url, r.url + '/');
  // The sign-in token only ever goes to the server it belongs to.
  const same = full.origin === new URL(r.url).origin;
  const res = await fetch(full, { headers: same ? { Authorization: `Bearer ${r.token}` } : {}, signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error(`image download ${res.status}`);
  if (Number(res.headers.get('content-length') || 0) > 50 * 1024 * 1024) throw new Error('image too large');
  const dir = join(HOME, 'downloads', r.name || 'remote');
  mkdirSync(dir, { recursive: true });
  const base = full.pathname.split('/').pop().replace(/[^\w.-]/g, '_').slice(0, 80);
  const file = join(dir, /\.(png|jpe?g|webp|gif|mp4)$/i.test(base) ? base : `${randomUUID()}.png`);
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return file;
}

// Some servers make images in the background and return a job id. Poll it and save the result
// when it's ready, without blocking the chat.
function watchJob(r, jobId) {
  console.log(dim('  image is being made; it will be saved here when ready'));
  const started = Date.now();
  const tick = async () => {
    try {
      const { json } = await call(r, 'GET', '/imagine/jobs');
      const job = (json?.jobs || []).find(j => j.jobId === jobId);
      if (job?.status === 'done' && (job.imageUrl || job.fileUrl)) {
        const file = await saveImage(r, job.imageUrl || job.fileUrl);
        process.stdout.write(green(`\n  image saved: ${file}\n`)); return;
      }
      if (job?.status === 'failed') { process.stdout.write(red('\n  image failed on the server\n')); return; }
    } catch { /* keep trying */ }
    if (Date.now() - started < 10 * 60 * 1000) setTimeout(tick, 5000);
  };
  setTimeout(tick, 5000);
}

// One streamed turn. Returns stats for the status bar.
async function turn(r, text, name) {
  const t0 = Date.now();
  const res = await fetch(`${r.url}/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Authorization: `Bearer ${r.token}`, 'X-Request-Id': randomUUID() },
    body: JSON.stringify({ text, userId: randomUUID(), incognito: false, model: 'backend' }),
  });
  if (res.status === 401) throw new Error(`not signed in (token expired?). Run: synapse login ${r.name} ${r.url}`);
  if (res.status !== 200) {
    // The server can ask for the non-streaming route (it does this on purpose for some requests).
    const { json } = await call(r, 'POST', '/chat', { text, userId: randomUUID(), model: 'backend' }, 300000);
    if (!json?.text) throw new Error(json?.error || `HTTP ${res.status}`);
    process.stdout.write(cyan(`${name}: `) + boldStream()(cleanForTerminal(json.text)) + '\n');
    if (json.image_url) console.log(green(`  image saved: ${await saveImage(r, json.image_url)}`));
    if (json.replyId) call(r, 'POST', '/chat/ack', { replyId: json.replyId }).catch(() => {});
    return { genMs: Date.now() - t0, chars: json.text.length };
  }
  const fmt = boldStream();
  let started = false, chars = 0, done = null, buf = '', lastNote = '', streamed = '';
  const note = (t) => { t = cleanForTerminal(t).slice(0, 80); if (!started && t !== lastNote) { process.stdout.write(dim(`  [${t}]\n`)); lastNote = t; } };
  const dec = new TextDecoder();
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      let o; try { o = JSON.parse(line.slice(5).trim()); } catch { continue; }
      if (o.error) throw new Error(o.error);
      if (o.status === 'tool') note(`${o.name || 'working'}...`);
      if (o.step?.label && o.step.state === 'running') note(o.step.label);
      if (o.delta) {
        if (!started) { process.stdout.write(cyan(`${name}: `)); started = true; }
        chars += o.delta.length; streamed += o.delta; process.stdout.write(fmt(cleanForTerminal(o.delta)));
      }
      if (o.done) done = o;
    }
  }
  if (!started && done?.text) { process.stdout.write(cyan(`${name}: `) + fmt(cleanForTerminal(done.text))); chars = done.text.length; }
  // The server may hold back part of the stream (e.g. tool markup it removed) and send the clean
  // final text in `done`. Show whatever of it the stream didn't.
  else if (done?.text && done.text !== streamed.trim()) {
    const rest = done.text.startsWith(streamed.trim()) ? done.text.slice(streamed.trim().length) : `\n${done.text}`;
    if (rest.trim()) process.stdout.write(fmt(cleanForTerminal(rest)));
  }
  process.stdout.write('\n');
  if (done?.image_url) {
    try { console.log(green(`  image saved: ${await saveImage(r, done.image_url)}`)); }
    catch (e) { console.log(red(`  image: ${e.message}`)); }
  }
  if (done?.job_id && !done.image_url) watchJob(r, done.job_id);
  if (done?.replyId) call(r, 'POST', '/chat/ack', { replyId: done.replyId }).catch(() => {});
  return { genMs: Date.now() - t0, chars, usage: done?.usage || null };
}

function remoteWelcome(r, status, stats) {
  const W = width();
  for (const l of LOGO) console.log(cyan(l));
  for (const l of LOGO_SUB) console.log(yellow(l));
  console.log();
  const orange = (s) => (process.stdout.isTTY && !process.env.NO_COLOR ? `\x1b[38;5;173m${s}\x1b[0m` : s);
  const title = ` Open Synapse v${VERSION} · remote: ${r.name} `;
  console.log(orange('╭──') + bold(yellow(title)) + orange('─'.repeat(Math.max(0, W - 4 - title.length)) + '╮'));
  const rows = [
    `${dim('server:')}  ${r.url}`,
    `${dim('account:')} ${r.email || '(token)'}`,
    `${dim('model:')}   ${status?.model && status.model !== 'unknown' ? status.model : 'chosen by the server'}  ${status?.ollamaOnline === false ? red('offline') : green('online')}`,
    stats ? `${dim('memory:')}  ${stats.memory?.count ?? '?'} memories` : `${dim('memory:')}  on the server (its own recall and tools)`,
    '',
    `${bold(yellow('Commands'))}  /new  /remember <fact>  /image <prompt>  /exit`,
  ];
  for (const row of rows) console.log(orange('│') + ' ' + row + ' '.repeat(Math.max(0, W - 3 - row.replace(/\x1b\[[0-9;]*m/g, '').length)) + orange('│'));
  console.log(orange('╰' + '─'.repeat(W - 2) + '╯'));
  console.log(`\nConnected to ${bold(r.name)}. Everything here uses that server's memory and tools. /exit to quit.\n`);
}

export async function remoteChat(nameOrUrl, { query } = {}) {
  const r = resolveRemote(nameOrUrl);
  if (!r) { bad(`no saved server "${nameOrUrl}". First: synapse login ${/^https?:/.test(nameOrUrl) ? 'myserver ' + nameOrUrl : nameOrUrl + ' <url>'}`); return 1; }
  const status = (await call(r, 'GET', '/status').catch(() => null))?.json;
  const label = 'Synapse';
  if (query) { await turn(r, query, label); return 0; }   // background image jobs keep the process alive until saved

  const statsRes = await call(r, 'GET', '/synapse/stats').catch(() => null);
  remoteWelcome(r, status, statsRes?.status === 200 ? statsRes.json : null);
  const bar = { ctxWindow: null, contextTokens: 0, completionTokens: 0, genMs: 0 };
  for (;;) {
    const model = bar.model || (status?.model && status.model !== 'unknown' ? status.model : 'server model');
    if (bar.hasUsage) statusBar(`${model} @ ${r.name}`, bar);      // same bar as local mode
    else {
      const sep = dim(' │ ');
      console.log(`${yellow('▌')} ${bold(yellow(model))} ${dim('@')} ${bold(r.name)}${sep}${bar.genMs ? `${(bar.genMs / 1000).toFixed(1)}s` : '0s'}${sep}${status?.ollamaOnline === false ? red('offline') : green('online')}`);
      console.log((process.stdout.isTTY && !process.env.NO_COLOR ? '\x1b[38;5;173m' : '') + '─'.repeat(width()) + (process.stdout.isTTY && !process.env.NO_COLOR ? '\x1b[0m' : ''));
    }
    const raw = await readLine(yellow('❯ '));
    if (raw === null) break;
    const line = raw.trim();
    if (!line) continue;
    if (line === '/exit' || line === '/quit') break;
    try {
      if (line === '/new') { bar.contextTokens = 0; await call(r, 'POST', '/reset', {}); console.log(dim('  new conversation (the server keeps its long-term memory)\n')); continue; }
      if (line.startsWith('/remember ')) {
        const { status: s } = await call(r, 'POST', '/memory/add', { text: line.slice(10).trim(), metadata: { source: 'cli', kind: 'fact', captured_at: new Date().toISOString() } });
        console.log(s < 300 ? green('  saved') : red(`  this server did not accept it (HTTP ${s})`)); continue;
      }
      const text = line.startsWith('/image ') ? `Generate an image: ${line.slice(7)}` : line;
      if (line.startsWith('/') && !line.startsWith('/image ')) { console.log(red('  commands here: /new /remember /image /exit')); continue; }
      console.log();
      const s = await turn(r, text, label);
      bar.genMs = s.genMs;
      if (s.usage) {          // the server reported tokens (Open Synapse, or a PaperBrain backend that sends usage)
        Object.assign(bar, { hasUsage: true, model: s.usage.model || bar.model, contextTokens: s.usage.context_tokens || 0,
          ctxWindow: s.usage.context_window || bar.ctxWindow, completionTokens: s.usage.completion_tokens || 0 });
        // tok/s from the server's own generation time when given, so thinking/tool time doesn't drag it down
        bar.tokensPerSec = s.usage.tokens_per_sec || null;
      }
      console.log();
    } catch (e) { console.log(red(`\n  error: ${e.message}\n`)); }
  }
  closePrompts();
  process.exit(0);   // don't linger for background image jobs after /exit (they stay in the server's gallery)
}

export { fmtTokens };
