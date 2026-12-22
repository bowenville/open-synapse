// `synapse passwd <email>`: set a new password (also logs that account out everywhere).
import bcrypt from 'bcryptjs';
import { initDb, db } from '../db/index.js';
import { askHidden, ok, bad, closePrompts } from './ui.js';

export async function passwd(email, given) {
  await initDb();
  try {
    const u = await db.one('SELECT id FROM users WHERE email = ?', [String(email).toLowerCase()]);
    if (!u) { bad(`No account ${email}.`); return false; }
    let pw = given ? String(given) : '';
    for (;;) {
      if (!pw) pw = await askHidden('New password (8+ characters, hidden)');
      if (pw.length < 8) { bad('Too short.'); if (given) return false; pw = ''; continue; }
      if (given || (await askHidden('Type it again')) === pw) break;
      bad("They don't match."); pw = '';
    }
    await db.run('UPDATE users SET password = ?, token_version = token_version + 1 WHERE id = ?', [await bcrypt.hash(pw, 12), u.id]);
    ok(`Password changed for ${email}. Signed out of all devices; sign in again with the new one.`);
    return true;
  } finally { closePrompts(); await db.close(); }
}
