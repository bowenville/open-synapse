// `synapse useradd <email> [--admin]`: add an account from the server itself (sign-ups stay closed).
import { initDb, db } from '../db/index.js';
import { register } from '../auth.js';
import { askHidden, ok, bad, closePrompts } from './ui.js';

export async function useradd(email, { password, admin } = {}) {
  await initDb();
  try {
    let pw = password ? String(password) : '';
    for (;;) {
      if (!pw) pw = await askHidden('Password for the new account (8+ characters, hidden)');
      if (pw.length < 8) { bad('Too short.'); if (password) return false; pw = ''; continue; }
      if (password || (await askHidden('Type it again')) === pw) break;
      bad("They don't match."); pw = '';
    }
    const r = await register({ email, password: pw, name: String(email).split('@')[0] }, null, { fromCli: true });
    if (admin && r.user.role !== 'admin') await db.run("UPDATE users SET role = 'admin' WHERE id = ?", [r.user.id]);
    ok(`Created ${r.user.email} (${admin ? 'admin' : r.user.role}).`);
    return true;
  } catch (e) { bad(e.message); return false; }
  finally { closePrompts(); await db.close(); }
}
