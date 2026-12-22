// `synapse chat`: talk to the assistant in the terminal. Same brain as the web app: same memory,
// tools and database. Runs in-process, so no server is needed.
import { userInfo } from 'node:os';
import { randomUUID, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import cfg from '../config.js';
import { initDb, db } from '../db/index.js';
import * as memory from '../memory/index.js';
import { chatTurn } from '../chat.js';
import { generateImage, imagePath, imagesEnabled } from '../images/index.js';
import { prompts, readLine, closePrompts, cyan, dim, bold, green, red, yellow } from './ui.js';
import { welcome, statusBar } from './panel.js';
import { contextWindow } from './probe.js';
import { hostPath } from './setup.js';
import { toolSchemas } from '../tools/index.js';
import { embedQuery } from '../memory/embed.js';
import { cleanForTerminal } from '../safety.js';

// The terminal uses the account from config (cli.user, set by setup) so it shares memory with the web
// app. --user picks another; with neither, a terminal-only account named after your login.
async function cliUser(email) {
  if (!email && cfg.cli?.user) {
    const u = await db.one('SELECT id, email, name, role FROM users WHERE email = ?', [String(cfg.cli.user).toLowerCase()]);
    if (u) return u;
    console.warn(`  cli.user ${cfg.cli.user} is not an account here; using a terminal-only user`);
  }
  email = (email || `${userInfo().username}@cli.local`).toLowerCase();
  let u = await db.one('SELECT id, email, name, role FROM users WHERE email = ?', [email]);
  if (!u) {
    if (email.endsWith('@cli.local')) {
      const count = Number((await db.one('SELECT COUNT(*) AS n FROM users'))?.n ?? 0);
      u = { id: randomUUID(), email, name: userInfo().username, role: count === 0 ? 'admin' : 'user' };
      await db.run('INSERT INTO users (id, email, password, name, role, token_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [u.id, email, await bcrypt.hash(randomBytes(24).toString('hex'), 10), u.name, u.role, 0, Date.now()]);
    } else throw new Error(`No account ${email}. Create it in the web app first, or leave out --user.`);
  }
  return u;
}

const HELP = `${bold('Commands')}
  /new                    start a fresh conversation (memory stays)
  /memories [n]           show the latest memories
  /search <text>          search memory
  /remember <fact>        save a fact
  /correct <wrong> => <right>   fix a remembered fact
  /forget <id>            delete one memory (ids from /memories)
  /image <prompt>         make an image
  /help  /exit`;

// Markdown **bold** -> terminal bold, as tokens stream in (a "**" can arrive split across tokens).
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

async function turn(user, message, conversationId, stats) {
  let first = true, out = '';
  const fmt = boldStream();
  const res = await chatTurn(user, { message, conversationId }, (ev, data) => {
    if (ev === 'token') { if (first) { process.stdout.write(cyan(`${cfg.assistant.name}: `)); first = false; } out += data.text; process.stdout.write(fmt(cleanForTerminal(data.text))); }
    if (ev === 'status') process.stdout.write(dim(`\n  [${cleanForTerminal(data.text)}]\n`));
    if (ev === 'image') process.stdout.write(green(`\n  image saved: ${hostPath(imagePath(user.id, data.id + '.png'))}\n`));
  });
  if (first) process.stdout.write(cyan(`${cfg.assistant.name}: `) + cleanForTerminal(res.reply));
  process.stdout.write('\n\n');
  if (stats) Object.assign(stats, res.usage);
  return res.conversationId;
}

async function command(user, line) {
  const [cmd, ...rest] = line.slice(1).split(' ');
  const arg = rest.join(' ').trim();
  switch (cmd) {
    case 'help': console.log(HELP); break;
    case 'memories': {
      const list = await memory.list(user.id, { limit: Number(arg) || 15 });
      if (!list.length) console.log(dim('  (nothing remembered yet)'));
      for (const m of list.reverse()) console.log(`${dim(m.id.slice(0, 8))} ${dim(new Date(m.created_at).toISOString().slice(0, 10))} ${yellow(m.source)}\n  ${cleanForTerminal(m.text.replace(/\n/g, '\n  ')).slice(0, 400)}`);
      break;
    }
    case 'search': {
      for (const h of await memory.search(user.id, arg, 8)) console.log(`${dim(h.score.toFixed(2))} ${h.text.replace(/\n/g, ' ').slice(0, 200)}`);
      break;
    }
    case 'remember': await memory.remember(user.id, arg, 'fact'); console.log(green('  saved')); break;
    case 'correct': {
      const [wrong, right] = arg.split('=>').map(s => s?.trim());
      if (!wrong || !right) { console.log(red('  usage: /correct <wrong> => <right>')); break; }
      const r = await memory.correct(user.id, wrong, right);
      console.log(green(`  corrected: ${r.superseded} old memor${r.superseded === 1 ? 'y' : 'ies'} will no longer be recalled`));
      break;
    }
    case 'forget': {
      const row = await db.one('SELECT id FROM memories WHERE user_id = ? AND id LIKE ?', [user.id, `${arg}%`]);
      console.log(row && (await memory.forget(user.id, row.id)) ? green('  forgotten') : red('  no memory with that id'));
      break;
    }
    case 'image': {
      if (!imagesEnabled()) { console.log(red('  images are off (set images.provider in config.yaml)')); break; }
      console.log(dim('  generating...'));
      const img = await generateImage(user.id, arg);
      console.log(green(`  saved: ${hostPath(imagePath(user.id, img.id + '.png'))}`));
      break;
    }
    default: console.log(red(`  unknown command /${cmd}. /help lists them.`));
  }
}

export async function chat({ query, userEmail }) {
  if (!cfg.configFile) {
    console.log(`No setup on this machine yet. Either:
  ${bold('synapse setup')}                                  set it up here (model, images, your login), or
  ${bold('synapse login <name> <url> --default')}           use a server that already runs elsewhere,
                                                  e.g. synapse login home http://192.168.1.20:8080 --default`);
    process.exitCode = 1; return;
  }
  await initDb();
  await memory.initMemory();
  const user = await cliUser(userEmail);

  if (query) {                              // one-shot: synapse chat -q "..."
    await turn(user, query, null);
    await db.close();
    return;
  }
  const t = Date.now();
  await embedQuery('warm up').catch(() => {});            // load the embedder before the first message
  const embedMs = Date.now() - t;
  const stats = { ctxWindow: await contextWindow(cfg.inference), contextTokens: 0, completionTokens: 0, genMs: 0 };
  welcome({
    cfg, user, embedMs, ctxWindow: stats.ctxWindow,
    memories: Number((await db.one('SELECT COUNT(*) AS n FROM memories WHERE user_id = ? AND superseded_at IS NULL', [user.id]))?.n ?? 0),
    conversations: Number((await db.one('SELECT COUNT(*) AS n FROM conversations WHERE user_id = ?', [user.id]))?.n ?? 0),
    tools: toolSchemas().map(x => x.function.name),
  });
  if (process.stdin.isTTY) prompts().on('SIGINT', () => { closePrompts(); process.exit(0); });
  let conversationId = null;
  for (;;) {
    statusBar(cfg.inference.model, stats);
    const raw = await readLine(yellow('❯ '));
    if (raw === null) break;
    const line = raw.trim();
    if (!line) continue;
    if (line === '/exit' || line === '/quit') break;
    if (line === '/new') { conversationId = null; stats.contextTokens = 0; console.log(dim('  new conversation\n')); continue; }
    try {
      if (line.startsWith('/')) await command(user, line);
      else { console.log(); conversationId = await turn(user, line, conversationId, stats); }
    } catch (e) { console.log(red(`\n  error: ${e.message}\n`)); }
  }
  closePrompts();
  await db.close();
}
