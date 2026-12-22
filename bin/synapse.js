#!/usr/bin/env node
// synapse: the Open Synapse command line.
const [cmd = 'help', ...args] = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? (args[i + 1] ?? true) : null; };
// --key value / --key=value / --switch  ->  { key: value | true }
function parseFlags(list) {
  const out = {};
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (!a.startsWith('--')) continue;
    const [k, v] = a.slice(2).split(/=(.*)/s);
    if (v !== undefined) out[k] = v;
    else if (list[i + 1] !== undefined && !list[i + 1].startsWith('--')) out[k] = list[++i];
    else out[k] = true;
  }
  return out;
}

const HELP = `
  synapse setup              interactive setup: model, images, search, storage, your login
  synapse setup --yes ...    the same with flags only, no questions (synapse setup --help)
  synapse chat               chat in the terminal (memory and tools included)
  synapse chat -q "..."      ask one question and print the answer
     --user <email>          use another account (default: the one setup created)
     --verbose               show internal log lines
  synapse login <name> <url> sign in to another server (Open Synapse or a PaperBrain backend)
  synapse chat --server <name>   chat with that server instead of this machine (also -q)
  synapse use <name>         make plain "synapse chat" talk to that server (synapse use --local to undo)
  synapse servers / logout <name>    list / forget saved servers
  synapse service install    run the server in the background and start it at boot (also: uninstall, status, logs, restart)
  synapse serve              start the web app + API (default http://localhost:8080)
  synapse doctor [--image]   check every connection with real requests
  synapse passwd <email>     set a new password for an account
  synapse useradd <email>    add an account (sign-ups stay closed) [--admin]
  synapse smoke [url] [--image] [--app]   end-to-end test against a running server (throwaway account)
  synapse reindex            rebuild memory vectors (after changing embeddings or store)
  synapse configure <part>   change one part later: model, photos, images, voice, search, signups, name
  synapse config             show where config lives and the active settings (secrets hidden)
  synapse version

  Home folder: ~/.open-synapse (override with SYNAPSE_HOME)
`;

async function main() {
  // Internal [db]/[memory]/[embed] lines are for the server log; keep other commands clean.
  if (cmd !== 'serve' && !args.includes('--verbose')) {
    const log = console.log, warn = console.warn;
    const quiet = (a) => typeof a === 'string' && /^\[(db|memory|embed|tool|config)\]/.test(a);
    console.log = (...a) => { if (!quiet(a[0])) log(...a); };
    console.warn = (...a) => { if (!quiet(a[0])) warn(...a); };
  }
  // Silence Node's "SQLite is experimental" notice; it is stable in practice and only noise here.
  process.removeAllListeners('warning');
  process.on('warning', (w) => { if (!/SQLite/.test(w.message)) console.warn(w.message); });

  if (cmd === 'version' || cmd === '--version' || cmd === '-v') {
    const { VERSION } = await import('../src/cli/ui.js'); console.log(VERSION); return;
  }
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    const { banner } = await import('../src/cli/ui.js'); banner(); console.log(HELP); return;
  }
  if (cmd === 'setup') {
    const { setup, SETUP_HELP } = await import('../src/cli/setup.js');
    const f = parseFlags(args);
    if (f.help || args.includes('-h')) { console.log(SETUP_HELP); return; }
    const { HOME } = await import('../src/config.js');
    const { banner } = await import('../src/cli/ui.js');
    banner('setup');
    await setup(HOME, f); return;
  }
  if (cmd === 'configure') {
    const { configure, CONFIGURE_HELP } = await import('../src/cli/configure.js');
    const f = parseFlags(args);
    if (f.help || args.includes('-h')) { console.log(CONFIGURE_HELP); return; }
    const part = args[0] && !args[0].startsWith('--') ? args[0] : null;   // synapse configure <part> [flags]
    process.exitCode = (await configure(part, f)) ? 0 : 1; return;
  }
  if (cmd === 'login' || cmd === 'logout' || cmd === 'servers' || cmd === 'use') {
    const m = await import('../src/cli/remote.js');
    const pos = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
    if (cmd === 'servers') { m.listRemotes(); return; }
    if (cmd === 'logout') { process.exitCode = m.logout(pos[0]) ? 0 : 1; return; }
    if (cmd === 'use') { process.exitCode = m.useDefault(args.includes('--local') ? null : pos[0]) ? 0 : 1; return; }
    process.exitCode = (await m.login(pos[0], pos[1], parseFlags(args))) ? 0 : 1; return;
  }
  if (cmd === 'chat' && !args.includes('--local') && !flag('--user')) {
    const { remoteChat, defaultRemote } = await import('../src/cli/remote.js');
    const target = flag('--server') || defaultRemote();
    if (target) {
      const q = flag('-q') ?? flag('--query');
      process.exitCode = await remoteChat(target, { query: typeof q === 'string' ? q : null }); return;
    }
  }
  if (cmd === 'chat') {
    const { chat } = await import('../src/cli/chat.js');
    const q = flag('-q') ?? flag('--query');
    await chat({ query: typeof q === 'string' ? q : null, userEmail: flag('--user') });
    return;
  }
  if (cmd === 'serve') {
    const { banner } = await import('../src/cli/ui.js'); banner('server');
    const { startServer } = await import('../src/server.js'); await startServer(); return;
  }
  if (cmd === 'doctor') {
    const { banner } = await import('../src/cli/ui.js'); banner('doctor');
    const { doctor } = await import('../src/cli/doctor.js');
    process.exitCode = (await doctor({ image: args.includes('--image') })) ? 1 : 0; return;
  }
  if (cmd === 'passwd') {
    const email = args.find(a => !a.startsWith('--'));
    if (!email) { console.log('usage: synapse passwd <email> [--password NEW]'); process.exitCode = 1; return; }
    const { passwd } = await import('../src/cli/passwd.js');
    process.exitCode = (await passwd(email, parseFlags(args).password)) ? 0 : 1; return;
  }
  if (cmd === 'useradd') {
    const email = args.find(a => !a.startsWith('--'));
    if (!email) { console.log('usage: synapse useradd <email> [--admin] [--password P]'); process.exitCode = 1; return; }
    const { useradd } = await import('../src/cli/useradd.js');
    process.exitCode = (await useradd(email, { ...parseFlags(args), admin: args.includes('--admin') })) ? 0 : 1; return;
  }
  if (cmd === 'smoke') {
    const { smoke } = await import('../src/cli/smoke.js');
    process.exitCode = (await smoke(args.find(a => !a.startsWith('--')), { image: args.includes('--image'), app: args.includes('--app') })) ? 0 : 1; return;
  }
  if (cmd === 'service') {
    const { service } = await import('../src/cli/service.js');
    process.exitCode = (await service(args.find(a => !a.startsWith('--')) || 'status')) ? 0 : 1; return;
  }
  if (cmd === 'reindex') { await import('../scripts/reindex.mjs'); return; }
  if (cmd === 'config') {
    const { default: cfg } = await import('../src/config.js');
    const hide = (k, v) => (/key|secret|password/i.test(k) && v ? '••••' : v);
    console.log(`home:   ${cfg.home}\nconfig: ${cfg.configFile || '(none, run synapse setup)'}\n`);
    console.log(JSON.stringify(cfg, hide, 2).replace(/postgres:\/\/([^:]+):[^@]+@/, 'postgres://$1:••••@'));
    return;
  }
  console.error(`Unknown command "${cmd}".`); console.log(HELP); process.exitCode = 1;
}

main().catch((e) => {
  if (/aborted with ctrl\+c|readline was closed/i.test(e.message)) { console.log('\nCancelled. Nothing was saved.'); process.exit(130); }
  console.error(`\n  error: ${e.message}`); process.exit(1);
});
