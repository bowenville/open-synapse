// `synapse service install | uninstall | status | logs`: keep the server running in the background
// and start it at boot. systemd user service on Linux, launchd agent on macOS. No sudo.
import { writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir, userInfo, platform } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { HOME } from '../config.js';
import { ok, bad, warn, dim, bold } from './ui.js';

const LOGS = join(HOME, 'logs');
const UNIT = 'open-synapse.service';
const UNIT_FILE = join(homedir(), '.config', 'systemd', 'user', UNIT);
const PLIST_ID = 'ai.opensynapse.server';
const PLIST = join(homedir(), 'Library', 'LaunchAgents', `${PLIST_ID}.plist`);
const run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' });
// systemd quoting: wrap in quotes, escape backslash, quote, and the % and $ specifiers.
const sdQuote = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%').replace(/\$/g, '$$$$')}"`;
// WorkingDirectory and the log paths take a bare path: systemd rejects quotes there. Only % is special.
const sdPath = (s) => String(s).replace(/%/g, '%%');

// The command that starts the server: the same node + entry point running this CLI.
const START = [process.execPath, join(new URL('../../bin/synapse.js', import.meta.url).pathname), 'serve'];

function linuxInstall() {
  if (run('systemctl', ['--user', '--version']).status !== 0) {
    bad('systemd user services are not available here. Run `synapse serve` yourself (e.g. in tmux), or use Docker.');
    return false;
  }
  mkdirSync(join(homedir(), '.config', 'systemd', 'user'), { recursive: true });
  mkdirSync(LOGS, { recursive: true });
  writeFileSync(UNIT_FILE, `[Unit]
Description=Open Synapse (AI assistant server)
After=network-online.target

[Service]
ExecStart=${START.map(sdQuote).join(' ')}
Environment=${sdQuote(`SYNAPSE_HOME=${HOME}`)}
WorkingDirectory=${sdPath(HOME)}
UMask=0077
Restart=on-failure
RestartSec=5
StandardOutput=append:${sdPath(join(LOGS, 'serve.log'))}
StandardError=append:${sdPath(join(LOGS, 'serve.log'))}

[Install]
WantedBy=default.target
`);
  run('systemctl', ['--user', 'daemon-reload']);
  const r = run('systemctl', ['--user', 'enable', '--now', UNIT]);
  if (r.status !== 0) { bad(`could not start: ${r.stderr.trim()}`); return false; }
  // systemctl can report success for a service that then fails, so check it is still up after a moment.
  spawnSync('sleep', ['3']);
  if (run('systemctl', ['--user', 'is-active', UNIT]).stdout.trim() !== 'active') {
    bad(`the background service did not start. See why: journalctl --user -u ${UNIT} and ${join(LOGS, 'serve.log')}`);
    return false;
  }
  // Without "linger" a user service stops when you log out and doesn't start at boot.
  const linger = run('loginctl', ['enable-linger', userInfo().username]);
  if (linger.status !== 0) warn(`to start at boot even when you're not logged in, run once: sudo loginctl enable-linger ${userInfo().username}`);
  ok(`running as a background service (${UNIT}), starts at boot`);
  return true;
}

function macInstall() {
  mkdirSync(join(homedir(), 'Library', 'LaunchAgents'), { recursive: true });
  mkdirSync(LOGS, { recursive: true });
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  writeFileSync(PLIST, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${PLIST_ID}</string>
  <key>ProgramArguments</key><array>${START.map(a => `<string>${esc(a)}</string>`).join('')}</array>
  <key>EnvironmentVariables</key><dict><key>SYNAPSE_HOME</key><string>${esc(HOME)}</string></dict>
  <key>WorkingDirectory</key><string>${esc(HOME)}</string>
  <key>Umask</key><integer>63</integer>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${esc(join(LOGS, 'serve.log'))}</string>
  <key>StandardErrorPath</key><string>${esc(join(LOGS, 'serve.log'))}</string>
</dict></plist>
`);
  run('launchctl', ['unload', PLIST]);
  const r = run('launchctl', ['load', '-w', PLIST]);
  if (r.status !== 0) { bad(`could not start: ${r.stderr.trim()}`); return false; }
  ok(`running in the background (launchd ${PLIST_ID}), starts at login`);
  return true;
}

export async function service(action = 'status') {
  const linux = platform() === 'linux', mac = platform() === 'darwin';
  if (!linux && !mac) { bad('background service is supported on Linux and macOS; run `synapse serve` yourself.'); return false; }
  if (action === 'install') {
    const done = linux ? linuxInstall() : macInstall();
    if (done) console.log(`  logs: ${dim(join(LOGS, 'serve.log'))}   stop: ${bold('synapse service uninstall')}`);
    return done;
  }
  if (action === 'uninstall') {
    if (linux) { run('systemctl', ['--user', 'disable', '--now', UNIT]); if (existsSync(UNIT_FILE)) rmSync(UNIT_FILE); run('systemctl', ['--user', 'daemon-reload']); }
    else { run('launchctl', ['unload', '-w', PLIST]); if (existsSync(PLIST)) rmSync(PLIST); }
    ok('background service removed (your config and data are untouched)');
    return true;
  }
  if (action === 'logs') {
    try { console.log(execFileSync('tail', ['-n', '50', join(LOGS, 'serve.log')], { encoding: 'utf8' })); } catch { warn('no log yet'); }
    return true;
  }
  if (action === 'restart') {
    const r = linux ? run('systemctl', ['--user', 'restart', UNIT]) : run('launchctl', ['kickstart', '-k', `gui/${process.getuid()}/${PLIST_ID}`]);
    r.status === 0 ? ok('restarted') : bad(`restart failed: ${(r.stderr || '').trim()}`);
    return r.status === 0;
  }
  // status
  const active = linux ? run('systemctl', ['--user', 'is-active', UNIT]).stdout.trim() === 'active'
                       : run('launchctl', ['list', PLIST_ID]).status === 0;
  active ? ok('background service is running') : warn('background service is not running (synapse service install)');
  return active;
}

// After a settings change: restart the background service if there is one. Returns what happened.
export function restartIfInstalled() {
  const linux = platform() === 'linux';
  if (linux ? !existsSync(UNIT_FILE) : !existsSync(PLIST)) return 'none';
  const r = linux ? run('systemctl', ['--user', 'restart', UNIT]) : run('launchctl', ['kickstart', '-k', `gui/${process.getuid()}/${PLIST_ID}`]);
  return r.status === 0 ? 'restarted' : 'failed';
}
