// Vector search inside the main database: vectors live in memories.embedding as Float32 bytes and
// search is a brute-force cosine scan of one user's rows. That is plenty for a personal assistant
// (tens of thousands of memories per user). Switch memory.store to "qdrant" for more.
import { db } from '../db/index.js';

const toBytes = (v) => Buffer.from(new Float32Array(v).buffer);
function toVec(b) {
  if (!b) return null;
  const buf = Buffer.isBuffer(b) ? b : Buffer.from(b);
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}
function dot(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }

export default {
  name: 'sqlite',
  async init() {},
  async upsert(userId, id, vector) {
    await db.run('UPDATE memories SET embedding = ? WHERE id = ? AND user_id = ?', [toBytes(vector), id, userId]);
  },
  async search(userId, vector, limit) {
    const rows = await db.all(
      'SELECT id, text, source, created_at, embedding FROM memories WHERE user_id = ? AND superseded_at IS NULL AND embedding IS NOT NULL',
      [userId]);
    const q = Float32Array.from(vector);
    return rows
      .map(r => ({ id: r.id, text: r.text, source: r.source, created_at: Number(r.created_at), score: dot(q, toVec(r.embedding)) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  },
  async supersede() {},          // the superseded_at column already excludes them from search
  async remove() {},             // the row delete removes the vector with it
  async removeUser() {},
};
