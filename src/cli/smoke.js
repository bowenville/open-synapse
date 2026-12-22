// `synapse smoke [url] [--image] [--app]`: end-to-end test against a running server, using a
// throwaway account created straight in the database (so it works with sign-ups closed). The
// test deletes that account when it finishes.
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import cfg from '../config.js';
import { initDb, db } from '../db/index.js';

export async function smoke(url, { image = false, app = false } = {}) {
  url = url || `http://127.0.0.1:${cfg.server.port}`;
  if (!(await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(5000) }).then(r => r.ok, () => false))) {
    console.log(`No Open Synapse server answers at ${url}. Start it first (synapse serve, or synapse service install), then run this again.`);
    return false;
  }
  await initDb();
  const run = async (script, extra) => {
    const email = `smoke-${Date.now()}-${randomBytes(3).toString('hex')}@example.com`, password = randomBytes(18).toString('hex');
    await db.run('INSERT INTO users (id, email, password, name, role, token_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [randomUUID(), email, await bcrypt.hash(password, 10), 'Sam', 'user', 0, Date.now()]);
    const r = spawnSync(process.execPath, [new URL(`../../scripts/${script}`, import.meta.url).pathname, url, ...extra],
      { stdio: 'inherit', env: { ...process.env, SMOKE_EMAIL: email, SMOKE_PASSWORD: password } });
    await db.run('DELETE FROM users WHERE email = ?', [email]);      // in case the test stopped early
    return r.status === 0;
  };
  let okAll = await run('smoke.mjs', image ? ['--image'] : []);
  if (app) okAll = (await run('app-compat.mjs', [])) && okAll;
  await db.close();
  return okAll;
}
