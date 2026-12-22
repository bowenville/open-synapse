// Optional Qdrant vector index, one collection per user for strict isolation.
// The memories table stays the source of truth; Qdrant only holds vectors + ids.
import cfg from '../config.js';
import { db } from '../db/index.js';

const base = () => cfg.memory.qdrantUrl.replace(/\/+$/, '');
const H = () => ({ 'Content-Type': 'application/json', ...(cfg.memory.qdrantApiKey ? { 'api-key': cfg.memory.qdrantApiKey } : {}) });
const col = (userId) => `synapse_${String(userId).replace(/-/g, '_')}`;
const known = new Set();

async function q(method, path, body) {
  const res = await fetch(base() + path, { method, headers: H(), body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
  if (!res.ok && res.status !== 404) throw new Error(`qdrant ${method} ${path} ${res.status}`);
  return res.status === 404 ? null : res.json();
}

async function ensure(userId, dim) {
  const c = col(userId);
  if (known.has(c)) return c;
  if (!(await q('GET', `/collections/${c}`))) {
    await q('PUT', `/collections/${c}`, { vectors: { size: dim, distance: 'Cosine' } });
  }
  known.add(c);
  return c;
}

export default {
  name: 'qdrant',
  async init() {
    if (!cfg.memory.qdrantUrl) throw new Error('memory.store is "qdrant" but memory.qdrantUrl is empty');
    for (let i = 1; ; i++) {          // Qdrant started alongside us may not be listening yet
      try { await q('GET', '/collections'); break; }
      catch (e) {
        if (i >= 30) throw new Error(`memory: cannot reach Qdrant at ${cfg.memory.qdrantUrl}: ${e.message}`);
        await new Promise(r => setTimeout(r, 2000));
      }
    }
  },
  async upsert(userId, id, vector) {
    const c = await ensure(userId, vector.length);
    await q('PUT', `/collections/${c}/points?wait=true`, { points: [{ id, vector, payload: {} }] });
  },
  async search(userId, vector, limit) {
    const c = col(userId);
    const r = await q('POST', `/collections/${c}/points/search`, {
      vector, limit, with_payload: false,
      filter: { must_not: [{ key: 'superseded', match: { value: true } }] },
    });
    const hits = r?.result || [];
    if (!hits.length) return [];
    const marks = hits.map(() => '?').join(',');
    const rows = await db.all(`SELECT id, text, source, created_at FROM memories WHERE user_id = ? AND superseded_at IS NULL AND id IN (${marks})`,
      [userId, ...hits.map(h => h.id)]);
    const byId = new Map(rows.map(r => [r.id, r]));
    return hits.filter(h => byId.has(h.id)).map(h => ({ ...byId.get(h.id), created_at: Number(byId.get(h.id).created_at), score: h.score }));
  },
  async supersede(userId, ids) {
    await q('POST', `/collections/${col(userId)}/points/payload?wait=true`, { points: ids, payload: { superseded: true } });
  },
  async remove(userId, ids) {
    await q('POST', `/collections/${col(userId)}/points/delete?wait=true`, { points: ids });
  },
  async removeUser(userId) {
    await q('DELETE', `/collections/${col(userId)}`);
    known.delete(col(userId));
  },
};
