// Terminal helpers: colors, the banner, prompts.
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { Writable } from 'node:stream';

const tty = stdout.isTTY && !process.env.NO_COLOR;
const c = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
export const cyan = c('0;36'), green = c('0;32'), red = c('0;31'), yellow = c('0;33'), dim = c('2'), bold = c('1');

export const VERSION = '0.1.0';

export const LOGO = [
  String.raw`   ___  _   ___ ___ ___ ___ ___    _   ___ _  _`,
  String.raw`  | _ \/_\ | _ \ __| _ \ _ ) _ \  /_\ |_ _| \| |`,
  String.raw`  |  _/ _ \|  _/ _||   / _ \   / / _ \ | || .${'`'} |`,
  String.raw`  |_|/_/ \_\_| |___|_|_\___/_|_\/_/ \_\___|_|\_|`,
];
// "Open Synapse" in the same font, under the PaperBrain mark (the iOS app is PaperBrain).
export const LOGO_SUB = [
  String.raw`    ___  ___ ___ _  _   _____   ___  _   _   ___  ___ ___ `,
  String.raw`   / _ \| _ \ __| \| | / __\ \ / / \| | /_\ | _ \/ __| __|`,
  String.raw`  | (_) |  _/ _|| .${'`'} | \__ \\ V /| .${'`'} |/ _ \|  _/\__ \ _| `,
  String.raw`   \___/|_| |___|_|\_| |___/ |_| |_|\_/_/ \_\_|  |___/___|`,
];

export function banner(sub = '') {
  console.log();
  for (const l of LOGO) console.log(cyan(l));
  for (const l of LOGO_SUB) console.log(yellow(l));
  console.log(`  ${dim(`v${VERSION}`)}${sub ? dim('  ·  ' + sub) : ''}\n`);
}

let rl = null;
export function prompts() {
  rl ||= createInterface({ input: stdin, output: stdout, terminal: stdin.isTTY });
  return rl;
}
export function closePrompts() { rl?.close(); rl = null; }

// Piped input (scripts, CI): readline drops lines that arrive before the next question is asked,
// so read them all up front and answer from the queue.
let piped = null;
async function pipedLine(q) {
  if (!piped) { let all = ''; for await (const c of stdin) all += c; piped = all.split('\n'); }
  stdout.write(q + '\n');
  if (!piped.length) throw new Error('input ended before setup finished');
  return piped.shift();
}

// One line of input, or null at end of input. Used by the chat loop.
export async function readLine(q) {
  if (stdin.isTTY) { try { return await prompts().question(q); } catch { return null; } }
  try { return await pipedLine(q); } catch { return null; }
}

export async function ask(question, def = '') {
  const q = `${question}${def !== '' ? dim(` [${def}]`) : ''}: `;
  const a = (stdin.isTTY ? await prompts().question(q) : await pipedLine(q)).trim();
  return a === '' ? def : a;
}

// Like ask(), but typed characters are not shown (passwords, API keys). Uses its own readline
// whose output is muted while typing.
export async function askHidden(question) {
  if (!stdin.isTTY) return (await pipedLine(`${question}: `)).trim();
  closePrompts();
  let muted = false;
  const out = new Writable({ write(chunk, enc, cb) { if (!muted) stdout.write(chunk, enc); cb(); } });
  const r = createInterface({ input: stdin, output: out, terminal: true });
  stdout.write(`${question}: `);
  muted = true;
  try { return (await r.question('')).trim(); }
  finally { muted = false; r.close(); stdout.write('\n'); }
}

export async function yes(question, def = true) {
  const a = (await ask(`${question} ${dim(def ? '(Y/n)' : '(y/N)')}`)).toLowerCase();
  return a === '' ? def : a.startsWith('y');
}

export async function choose(question, options, def = 0) {
  options.forEach((o, i) => console.log(`  ${cyan(String(i + 1).padStart(2))}  ${o}`));
  for (;;) {
    const a = await ask(question, def >= 0 ? String(def + 1) : '');   // def < 0: no default, must pick
    const n = Number(a);
    if (n >= 1 && n <= options.length) return n - 1;
    console.log(red(`  Pick a number from 1 to ${options.length}.`));
  }
}

export const ok = (s) => console.log(`  ${green('✔')} ${s}`);
export const bad = (s) => console.log(`  ${red('✘')} ${s}`);
export const warn = (s) => console.log(`  ${yellow('!')} ${s}`);
