// Re-embed every memory for every user. Run after changing the embedding model or moving
// between memory stores (sqlite <-> qdrant). The memories table is the source of truth.
import { initDb, db } from '../src/db/index.js';
import { initMemory, reindex } from '../src/memory/index.js';

await initDb();
await initMemory();
const users = await db.all('SELECT id, email FROM users');
for (const u of users) await reindex(u.id, (m) => console.log(m.replace(u.id, u.email)));
await db.close();
