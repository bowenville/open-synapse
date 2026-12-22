// Network checks shared by `setup` and `doctor`.
const get = async (url, headers = {}, ms = 4000) => {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

export async function listModels(baseUrl, apiKey) {
  const d = await get(`${baseUrl.replace(/\/+$/, '')}/models`, apiKey ? { Authorization: `Bearer ${apiKey}` } : {});
  return (d.data || []).map(m => m.id).filter(Boolean).sort();
}

// Looks for model servers on this machine (and host.docker.internal when in a container).
export async function findInferenceServers() {
  const hosts = ['localhost', 'host.docker.internal'];
  const ports = [[11434, 'Ollama'], [8080, 'llama.cpp'], [1234, 'LM Studio'], [8000, 'vLLM']];
  const tries = hosts.flatMap(h => ports.map(([p, name]) => ({ url: `http://${h}:${p}/v1`, name })));
  const found = await Promise.all(tries.map(async (t) => {
    try { return { ...t, models: await listModels(t.url) }; } catch { return null; }
  }));
  return found.filter(f => f && f.models.length);
}

export async function comfyCheckpoints(url) {
  const d = await get(`${url.replace(/\/+$/, '')}/object_info/CheckpointLoaderSimple`);
  return d.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0] || [];
}

export async function comfyAlive(url) {
  await get(`${url.replace(/\/+$/, '')}/system_stats`);
  return true;
}

export async function openrouterImageModels(apiKey) {
  const d = await get('https://openrouter.ai/api/v1/models', apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, 8000);
  return (d.data || []).filter(m => (m.architecture?.output_modalities || []).includes('image')).map(m => m.id).sort();
}

export async function braveWorks(key) {
  const res = await fetch('https://api.search.brave.com/res/v1/web/search?q=test&count=1', {
    headers: { 'X-Subscription-Token': key, Accept: 'application/json' }, signal: AbortSignal.timeout(8000),
  });
  return res.ok;
}

// How many tokens the model can hold. Config wins; otherwise ask Ollama (/api/show) or an
// OpenAI-style /models list that reports context_length (OpenRouter does). null = unknown.
export async function contextWindow(inference) {
  if (inference.contextWindow) return Number(inference.contextWindow);
  const base = inference.baseUrl.replace(/\/+$/, '');
  try {
    const res = await fetch(base.replace(/\/v1$/, '') + '/api/show', {
      method: 'POST', body: JSON.stringify({ model: inference.model }), signal: AbortSignal.timeout(3000),
    });
    if (res.ok) {
      const d = await res.json();
      const p = String(d.parameters || '').match(/num_ctx\s+(\d+)/);
      if (p) return Number(p[1]);
      const k = Object.keys(d.model_info || {}).find(x => x.endsWith('.context_length'));
      if (k) return Number(d.model_info[k]);
    }
  } catch { /* not ollama */ }
  try {
    const d = await get(`${base}/models`, inference.apiKey ? { Authorization: `Bearer ${inference.apiKey}` } : {}, 5000);
    const m = (d.data || []).find(x => x.id === inference.model);
    if (m?.context_length) return Number(m.context_length);
  } catch { /* unknown */ }
  return null;
}

// Can this model read images? Asks the server (Ollama capabilities, a model list with input
// modalities, llama.cpp's loaded projector), then falls back to common names of vision models.
export const LOOKS_VISUAL = /(vision|[-_.]vl\b|[-_]vl[-_:]|llava|bakllava|moondream|minicpm-v|pixtral|gemma-?[34]|gemma[34]|gpt-4o|gpt-4\.1|gpt-5|claude|gemini|qwen2\.5-?vl|qwen3-?vl|internvl|mistral-small-3|llama-?4|llama3\.2-vision)/i;
export async function modelSeesImages(baseUrl, apiKey, model) {
  const base = baseUrl.replace(/\/+$/, '');
  const auth = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
  try {
    const r = await fetch(base.replace(/\/v1$/, '') + '/api/show', { method: 'POST', body: JSON.stringify({ model }), signal: AbortSignal.timeout(3000) });
    if (r.ok) { const d = await r.json(); if (Array.isArray(d.capabilities)) return d.capabilities.includes('vision'); }
  } catch { /* not ollama */ }
  try {
    const m = (await get(`${base}/models`, auth, 8000)).data?.find(x => x.id === model);
    const inputs = m?.architecture?.input_modalities;
    if (Array.isArray(inputs)) return inputs.includes('image');
  } catch { /* no list */ }
  try {
    const d = await get(base.replace(/\/v1$/, '') + '/props', {}, 3000);
    if (d?.modalities && 'vision' in d.modalities) return !!d.modalities.vision;
  } catch { /* not llama.cpp */ }
  return LOOKS_VISUAL.test(model);
}

// The models on a server that read images (best effort; may be empty when the server can't say).
export async function visionModels(baseUrl, apiKey, models) {
  const base = baseUrl.replace(/\/+$/, '');
  try {
    const d = await get(`${base}/models`, apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, 8000);
    if ((d.data || []).some(m => Array.isArray(m.architecture?.input_modalities))) {
      return d.data.filter(m => m.architecture?.input_modalities?.includes('image')).map(m => m.id).sort();
    }
  } catch { /* fall through */ }
  if (models.length > 40) return models.filter(m => LOOKS_VISUAL.test(m));
  const seen = await Promise.all(models.map(async m => ((await modelSeesImages(baseUrl, apiKey, m).catch(() => false)) ? m : null)));
  return seen.filter(Boolean);
}

// Speech: says a word through an OpenAI-compatible /v1/audio/speech and lists voices.
export async function speechWorks(url, apiKey, voice) {
  const base = url.replace(/\/+$/, '').replace(/\/v1$/, '');
  const h = { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) };
  const r = await fetch(`${base}/v1/audio/speech`, { method: 'POST', headers: h, signal: AbortSignal.timeout(30000),
    body: JSON.stringify({ model: 'kokoro', input: 'Ready.', voice, response_format: 'mp3' }) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const bytes = (await r.arrayBuffer()).byteLength;
  let voices = [];
  try {
    const d = await get(`${base}/v1/audio/voices`, h, 5000);
    voices = (d.voices || []).map(v => (typeof v === 'string' ? v : v?.id || v?.name)).filter(Boolean);
  } catch { /* server doesn't list */ }
  return { bytes, voices };
}
