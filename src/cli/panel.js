// The terminal chat's look: a welcome panel (what's connected, tools, commands) and a status bar
// above each prompt (model, context used, speed).
import { stdout } from 'node:process';
import { cyan, dim, bold, yellow, green, red, VERSION, LOGO, LOGO_SUB } from './ui.js';

const ANSI = /\x1b\[[0-9;]*m/g;
const vis = (s) => String(s).replace(ANSI, '').length;
const pad = (s, w) => s + ' '.repeat(Math.max(0, w - vis(s)));
const cut = (s, w) => (vis(s) <= w ? s : String(s).replace(ANSI, '').slice(0, Math.max(0, w - 1)) + '…');
export const width = () => Math.max(60, Math.min(stdout.columns || 100, 120));
const orange = (s) => (stdout.isTTY && !process.env.NO_COLOR ? `\x1b[38;5;173m${s}\x1b[0m` : s);


// A small mark for the left column: a stylised brain/synapse.
const MARK = [
  '      .-""""-.      ',
  '    .\'  .--.  \'.    ',
  '   /   ( oo )   \\   ',
  '  |  .--`--`--.  |  ',
  '  |  \\  ~~~~  /  |  ',
  '   \\  `-....-`  /   ',
  '    \'.        .\'    ',
  '      `-....-`      ',
];

export function fmtTokens(n) {
  if (n == null) return '--';
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : String(n);
}

export function welcome({ cfg, user, memories, conversations, tools, ctxWindow, embedMs }) {
  const W = width();
  for (const l of LOGO) console.log(cyan(l));
  for (const l of LOGO_SUB) console.log(yellow(l));
  console.log();

  const title = ` Open Synapse v${VERSION} · ${cfg.inference.model} `;
  const top = orange('╭' + '─'.repeat(2)) + bold(yellow(title)) + orange('─'.repeat(Math.max(0, W - 4 - vis(title))) + '╮');
  console.log(top);

  const L = 26, R = W - L - 6;
  const left = [
    ...MARK.map(m => cyan(m)), '',
    yellow(cut(cfg.inference.model, L)),
    dim(cut(new URL(cfg.inference.baseUrl).host, L)),
    dim(cut(user.email, L)),
    dim(`ctx ${fmtTokens(ctxWindow)}`),
  ];

  const row = (k, v) => `${dim(k + ':')} ${v}`;
  const onoff = (on, text) => (on ? text : dim('off'));
  const right = [
    bold(yellow('Connected')),
    row('model', cut(cfg.inference.baseUrl, R - 8)),
    row('memory', `${memories} memor${memories === 1 ? 'y' : 'ies'} · ${cfg.memory.store}${embedMs != null ? dim(` · embed ${embedMs}ms`) : ''}`),
    row('database', cfg.database.url.startsWith('sqlite:') ? 'sqlite' : 'postgres'),
    row('images', onoff(cfg.images.provider !== 'none', cfg.images.provider === 'comfyui' ? `comfyui · ${cut(cfg.images.checkpoint, 30)}` : `${cfg.images.provider} · ${cfg.images.model || ''}`)),
    row('search', onoff(cfg.search.provider !== 'none', cfg.search.provider)),
    '',
    bold(yellow('Tools')),
    cut(tools.join(', '), R),
    '',
    bold(yellow('Commands')),
    row('chat', '/new  /exit'),
    row('memory', '/memories  /search  /remember  /correct  /forget'),
    row('make', '/image <prompt>'),
    '',
    dim(`${tools.length} tools · ${conversations} conversations · /help for commands`),
  ];
  const rows = Math.max(left.length, right.length);
  for (let i = 0; i < rows; i++) {
    console.log(orange('│') + ' ' + pad(left[i] || '', L) + '  ' + pad(cut(right[i] || '', R), R) + ' ' + orange('│'));
  }
  console.log(orange('╰' + '─'.repeat(W - 2) + '╯'));
  console.log(`\nWelcome to ${bold(cfg.assistant.name)}. Type a message, or /help for commands.`);
  console.log(dim('✦ Tip: everything you say here is remembered. /correct fixes a wrong memory without deleting it.\n'));
}

// ▌ model │ ctx 3.2k/262k │ [██░░░░░░░░] 1% │ 4.1s │ 48 tok/s
export function statusBar(model, s) {
  const W = width();
  const used = s.contextTokens || 0, max = s.ctxWindow;
  let gauge = '[' + '░'.repeat(10) + '] --';
  if (max && used) {
    const pct = Math.min(100, (used / max) * 100);
    const n = Math.round(pct / 10);
    const bar = '█'.repeat(n) + '░'.repeat(10 - n);
    const color = pct > 85 ? red : pct > 60 ? yellow : green;
    gauge = `[${color(bar)}] ${pct < 1 ? '<1' : Math.round(pct)}%`;
  }
  const secs = s.genMs ? `${(s.genMs / 1000).toFixed(1)}s` : '0s';
  const tps = s.tokensPerSec ? `${s.tokensPerSec} tok/s`
    : s.genMs && s.completionTokens ? `${Math.round(s.completionTokens / (s.genMs / 1000))} tok/s` : '-- tok/s';
  const sep = dim(' │ ');
  const line = `${yellow('▌')} ${bold(yellow(model))}${sep}ctx ${fmtTokens(used || null)}/${fmtTokens(max)}${sep}${gauge}${sep}${secs}${sep}${tps}`;
  console.log(line);
  console.log(orange('─'.repeat(W)));
}

export function rule() { console.log(orange('─'.repeat(width()))); }
