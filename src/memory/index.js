// Long-term memory.
//
// Write: after each exchange, the turn is stored as text (memories table = source of truth) and
// embedded into the vector index. Read: the user's message is embedded and the closest memories
// are ranked by similarity x recency, then injected into the system prompt in time order.
//
// Corrections SUPERSEDE: when the user says a remembered fact is wrong, the model finds the old
// memories that assert it and marks them superseded. They are kept as history (never deleted by
// a correction) but are never recalled again. Without this, a correction is just one more memory
// competing with the wrong ones, and recall keeps returning the stale fact.
import { randomUUID } from 'node:crypto';
import cfg from '../config.js';
import { db } from '../db/index.js';
import { complete } from '../llm.js';
import { embedDocument, embedQuery } from './embed.js';
import { neutraliseLinks } from '../safety.js';
import sqliteStore from './store-sqlite.js';
import qdrantStore from './store-qdrant.js';

const store = cfg.memory.store === 'qdrant' ? qdrantStore : sqliteStore;

// Replies that only report a failure are not worth remembering: recalled later, they convince
// the model the tool is broken.
const FAILURE_RX = /\b(i (can(no|')t|am unable to|wasn't able to) (access|reach|connect|search|generate)|tool (failed|error)|service (is )?unavailable)\b/i;

export async function initMemory() {
  await store.init();
  console.log(`[memory] store: ${store.name}`);
}

export async function remember(userId, text, source = 'exchange') {
  text = String(text || '').trim();
  if (!text) return null;
  const id = randomUUID();
  await db.run('INSERT INTO memories (id, user_id, text, source, created_at) VALUES (?, ?, ?, ?, ?)',
    [id, userId, text, source, Date.now()]);
  try {
    await store.upsert(userId, id, await embedDocument(text));
  } catch (e) {
    console.warn('[memory] index failed (row kept, run reindex later):', e.message);
  }
  return id;
}

export async function rememberExchange(userId, userMsg, assistantMsg) {
  if (FAILURE_RX.test(assistantMsg)) return null;
  const text = `User: ${userMsg}\nAssistant: ${neutraliseLinks(assistantMsg)}`;
  // The same question with the same answer adds nothing; keep one copy.
  if (await db.one('SELECT id FROM memories WHERE user_id = ? AND text = ? AND superseded_at IS NULL', [userId, text])) return null;
  return remember(userId, text, 'exchange');
}

// Ranked search. Returns [{ id, text, source, created_at, score }].
export async function search(userId, query, limit = cfg.memory.topK) {
  const vector = await embedQuery(query);
  const hits = (await store.search(userId, vector, limit * 3)).filter(h => h.score >= cfg.memory.minScore);
  const now = Date.now();
  const weight = (h) => h.score / (1 + Math.max(0, now - h.created_at) / 86400000 / cfg.memory.halfLifeDays);
  return hits.sort((a, b) => weight(b) - weight(a)).slice(0, limit);
}

// Text block for the system prompt, oldest first so the model reads them as a timeline.
export async function recallForPrompt(userId, query) {
  try {
    const hits = await search(userId, query);
    if (!hits.length) return '';
    return hits.sort((a, b) => a.created_at - b.created_at)
      .map(h => `[${new Date(h.created_at).toISOString().slice(0, 10)}] ${h.text}`)
      .join('\n\n');
  } catch (e) {
    console.warn('[memory] recall failed (answering without memory):', e.message);
    return '';
  }
}

export async function supersede(userId, ids, reason = '') {
  if (!ids.length) return 0;
  const now = Date.now();
  for (const id of ids) {
    await db.run('UPDATE memories SET superseded_at = ?, superseded_reason = ? WHERE id = ? AND user_id = ?',
      [now, String(reason).slice(0, 300), id, userId]);
  }
  await store.supersede(userId, ids);
  return ids.length;
}

const CORRECT_SYSTEM = `You check old memory entries against a correction.
For each numbered entry, decide whether it STATES OR ASSUMES the wrong fact as true.
NOT wrong: an entry that reports the correction, quotes the wrong fact in order to fix it,
or only mentions the same people or topic without the wrong claim.
Reply with ONLY the numbers of the wrong entries, comma-separated, or NONE.`;

const REWRITE_SYSTEM = `You fix one memory entry. Rewrite it so it states the corrected fact instead of the wrong one.
Keep every other detail exactly (names, relationships, dates, other facts). Do not add anything new.
Reply with ONLY the rewritten entry.`;

// "X is wrong, it's actually Y": supersede what asserts X, and replace each one with a corrected copy.
// A memory usually holds more than the wrong fact ("my sister Dana lives in Denver and climbs"), so
// superseding it alone would also lose the true parts. The rewrite keeps them.
export async function correct(userId, wrong, right) {
  const cands = (await search(userId, wrong, 20)).filter(c => c.text.trim());
  let ids = [];
  if (cands.length) {
    const list = cands.map((c, i) => `${i + 1}. ${c.text.replace(/\s+/g, ' ').slice(0, 600)}`).join('\n');
    let content = '';
    try {
      ({ content } = await complete([
        { role: 'system', content: CORRECT_SYSTEM },
        { role: 'user', content: `Wrong: ${wrong}\nRight: ${right}\n\nEntries:\n${list}` },
      ], { temperature: 0, timeoutMs: 60000 }));
    } catch (e) {
      // The model is slow or down: still record the correction (it ranks as the newest fact),
      // just without retiring the old memories this time.
      console.warn('[memory] correction check failed, saving the correction only:', e.message);
      await remember(userId, `Correction: ${right} (not ${wrong})`, 'correction');
      return { superseded: 0, checked: cands.length, note: 'model unavailable; correction saved, old memories not retired' };
    }
    const nums = (/\bnone\b/i.test(content) && !/\d/.test(content)) ? []
      : [...new Set((content.match(/\d+/g) || []).map(Number))].filter(n => n >= 1 && n <= cands.length);
    ids = nums.slice(0, 10).map(n => cands[n - 1].id);
  }
  const picked = cands.filter(c => ids.includes(c.id));
  await supersede(userId, ids, `${wrong} -> ${right}`);
  for (const old of picked) {
    try {
      const { content } = await complete([
        { role: 'system', content: REWRITE_SYSTEM },
        { role: 'user', content: `Wrong: ${wrong}\nRight: ${right}\n\nEntry:\n${old.text}` },
      ], { temperature: 0 });
      if (content.trim()) await remember(userId, content.trim(), 'corrected');
    } catch (e) { console.warn('[memory] rewrite failed:', e.message); }
  }
  await remember(userId, `Correction: ${right} (not ${wrong})`, 'correction');
  return { superseded: ids.length, checked: cands.length };
}

export async function list(userId, { limit = 100, offset = 0, includeSuperseded = false } = {}) {
  const where = includeSuperseded ? '' : 'AND superseded_at IS NULL';
  const rows = await db.all(
    `SELECT id, text, source, created_at, superseded_at FROM memories WHERE user_id = ? ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    [userId, limit, offset]);
  return rows.map(r => ({ ...r, created_at: Number(r.created_at), superseded_at: r.superseded_at ? Number(r.superseded_at) : null }));
}

// Explicit delete, only from the user's own request (the API / UI), never from a correction.
export async function forget(userId, id) {
  const r = await db.run('DELETE FROM memories WHERE id = ? AND user_id = ?', [id, userId]);
  if (r.changes) await store.remove(userId, [id]);
  return r.changes > 0;
}

export async function forgetUser(userId) {
  await store.removeUser(userId);
}

// Re-embed everything (after changing the embedding model, or moving sqlite <-> qdrant).
export async function reindex(userId, log = console.log) {
  const rows = await db.all('SELECT id, text FROM memories WHERE user_id = ?', [userId]);
  let n = 0;
  for (const r of rows) { await store.upsert(userId, r.id, await embedDocument(r.text)); n++; }
  log(`[memory] reindexed ${n} memories for ${userId}`);
  return n;
}
