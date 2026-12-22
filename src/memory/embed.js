// Text -> vector. "local" runs nomic-embed-text in-process (Transformers.js, no service needed);
// "endpoint" calls any OpenAI-compatible /v1/embeddings.
// nomic-embed is an instructed model: documents and queries get different prefixes so they match.
import cfg from '../config.js';
import { join } from 'node:path';
import { existsSync } from 'node:fs';

const E = cfg.embeddings;
let loading = null;   // one load, shared by every caller (the first request can race the warm-up)

function getExtractor() {
  loading ||= (async () => {
    const tf = await import('@huggingface/transformers');
    tf.env.cacheDir = join(cfg.dataDir, 'models');
    const cached = existsSync(join(cfg.dataDir, 'models', ...E.model.split('/')));
    // Not tagged [embed]: the download pause should be explained even where log lines are hidden.
    console.log(cached ? `[embed] loading ${E.model}...` : `  Downloading the memory model ${E.model} (~140 MB, first run only)...`);
    const ex = await tf.pipeline('feature-extraction', E.model, { dtype: E.dtype || 'q8' });   // q8 = ~137 MB
    console.log('[embed] ready');
    return ex;
  })().catch((e) => { loading = null; throw e; });
  return loading;
}

async function local(text) {
  const out = await (await getExtractor())(text, { pooling: 'mean', normalize: true });
  return Array.from(out.data);
}

async function endpoint(text) {
  const url = (E.baseUrl || cfg.inference.baseUrl).replace(/\/+$/, '') + '/embeddings';
  const h = { 'Content-Type': 'application/json' };
  const key = E.apiKey || cfg.inference.apiKey;
  if (key) h.Authorization = `Bearer ${key}`;
  const res = await fetch(url, {
    method: 'POST', headers: h, body: JSON.stringify({ model: E.model, input: text }),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`embeddings ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const v = (await res.json()).data?.[0]?.embedding;
  if (!v?.length) throw new Error('embeddings: empty vector');
  return normalize(v);
}

function normalize(v) {
  const n = Math.hypot(...v) || 1;
  return v.map(x => x / n);
}

const run = (text) => (E.mode === 'endpoint' ? endpoint(text) : local(text));
export const embedDocument = (t) => run((E.documentPrefix || '') + t);
export const embedQuery = (t) => run((E.queryPrefix || '') + t);

// Load the model at startup so the first chat isn't slow. Failure here is not fatal.
export async function warmEmbeddings() {
  try { await embedQuery('warm up'); } catch (e) { console.warn('[embed] warm-up failed:', e.message); }
}
