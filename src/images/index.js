// Image generation. Providers:
//   comfyui  any ComfyUI server + a workflow you export with "Save (API Format)", using placeholders
//            {{prompt}} {{negative}} {{seed}} {{width}} {{height}} {{checkpoint}} in its inputs (see workflows/)
//   openai   any OpenAI-compatible /v1/images/generations
//   openrouter  image models on OpenRouter (Gemini image, GPT image, Flux...) via chat completions
//   none     image tool is not offered to the model
import { readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID, randomInt } from 'node:crypto';
import cfg from '../config.js';
import { db } from '../db/index.js';

const I = cfg.images;
export const imagesEnabled = () => ['comfyui', 'openai', 'openrouter'].includes(I.provider);

function fill(node, vars) {
  if (typeof node === 'string') {
    const whole = node.match(/^\{\{(\w+)\}\}$/);
    if (whole && whole[1] in vars) return vars[whole[1]];          // keeps numbers as numbers
    return node.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  }
  if (Array.isArray(node)) return node.map(n => fill(n, vars));
  if (node && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, fill(v, vars)]));
  return node;
}

async function comfy(prompt, { width, height, negative, workflow, extra = {} }) {
  const base = I.url.replace(/\/+$/, '');
  const wfPath = resolve(workflow || I.workflow);
  if (!existsSync(wfPath)) throw new Error(`images: workflow file not found: ${wfPath}`);
  const graph = fill(JSON.parse(readFileSync(wfPath, 'utf8')), {
    prompt, negative: negative || I.negative || '', seed: randomInt(0, 2 ** 31), width, height, checkpoint: I.checkpoint, ...extra,
  });
  const headers = { 'Content-Type': 'application/json', ...(I.apiKey ? { Authorization: `Bearer ${I.apiKey}` } : {}) };
  const sub = await fetch(`${base}/prompt`, { method: 'POST', headers, body: JSON.stringify({ prompt: graph, client_id: randomUUID() }) });
  if (!sub.ok) throw new Error(`comfyui /prompt ${sub.status}: ${(await sub.text()).slice(0, 300)}`);
  const { prompt_id } = await sub.json();

  const deadline = Date.now() + I.timeoutMs;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 1500));
    const h = await fetch(`${base}/history/${prompt_id}`, { headers });
    if (!h.ok) continue;
    const entry = (await h.json())[prompt_id];
    if (!entry) continue;
    if (entry.status?.status_str === 'error') throw new Error('comfyui: workflow failed (check the ComfyUI console)');
    for (const out of Object.values(entry.outputs || {})) {
      const img = out.images?.find(i => i.type === 'output') || out.images?.[0];
      if (!img) continue;
      const q = new URLSearchParams({ filename: img.filename, subfolder: img.subfolder || '', type: img.type || 'output' });
      const v = await fetch(`${base}/view?${q}`, { headers });
      if (!v.ok) throw new Error(`comfyui /view ${v.status}`);
      return Buffer.from(await v.arrayBuffer());
    }
  }
  throw new Error(`comfyui: no image after ${Math.round(I.timeoutMs / 1000)}s`);
}

async function openai(prompt, { width, height }) {
  const base = (I.url || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const res = await fetch(`${base}/images/generations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(I.apiKey ? { Authorization: `Bearer ${I.apiKey}` } : {}) },
    body: JSON.stringify({ model: I.model, prompt, size: `${width}x${height}`, n: 1 }),
    signal: AbortSignal.timeout(I.timeoutMs),
  });
  if (!res.ok) throw new Error(`images ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const d = (await res.json()).data?.[0];
  if (d?.b64_json) return Buffer.from(d.b64_json, 'base64');
  if (d?.url) return Buffer.from(await (await fetch(d.url)).arrayBuffer());
  throw new Error('images: response had no image');
}

// OpenRouter serves image models through chat completions with modalities: ["image", "text"].
// The picture comes back as a data URL in message.images (or as an image part in content).
async function openrouter(prompt, { width, height }) {
  const base = (I.url && /\/v1\/?$/.test(I.url) ? I.url : 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
  const shape = width > height ? 'landscape (wide)' : width < height ? 'portrait (tall)' : 'square';
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(I.apiKey ? { Authorization: `Bearer ${I.apiKey}` } : {}) },
    body: JSON.stringify({
      model: I.model,
      modalities: ['image', 'text'],
      image_config: { aspect_ratio: width > height ? '16:9' : width < height ? '9:16' : '1:1' },   // honored by Gemini image models
      messages: [{ role: 'user', content: `Generate an image, ${shape} format: ${prompt}` }],
    }),
    signal: AbortSignal.timeout(I.timeoutMs),
  });
  if (!res.ok) throw new Error(`openrouter ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const msg = (await res.json()).choices?.[0]?.message || {};
  const parts = [...(msg.images || []), ...(Array.isArray(msg.content) ? msg.content : [])];
  const url = parts.map(p => p?.image_url?.url || p?.url).find(Boolean);
  if (!url) throw new Error('openrouter: the model returned no image (is it an image model?)');
  if (url.startsWith('data:')) return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  return Buffer.from(await (await fetch(url)).arrayBuffer());
}

// Saves a finished picture under dataDir/images/<user>/ and records it. Returns { id, url }.
async function save(userId, png, prompt) {
  const id = randomUUID();
  const dir = join(cfg.dataDir, 'images', userId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.png`), png);
  await db.run('INSERT INTO images (id, user_id, prompt, file, created_at) VALUES (?, ?, ?, ?, ?)',
    [id, userId, String(prompt).slice(0, 2000), `${id}.png`, Date.now()]);
  return { id, url: `/api/images/${id}` };
}

// Generates, saves, records. Returns { id, url }.
export async function generateImage(userId, prompt, opts = {}) {
  if (!imagesEnabled()) throw new Error('Image generation is not configured on this server');
  const width = opts.width || I.width, height = opts.height || I.height;
  const png = I.provider === 'comfyui' ? await comfy(prompt, { width, height, negative: opts.negative })
            : I.provider === 'openrouter' ? await openrouter(prompt, { width, height })
            : await openai(prompt, { width, height });
  return save(userId, png, prompt);
}

// ── editing an existing picture ──────────────────────────────────────────────
export const editEnabled = () => ['openai', 'openrouter'].includes(I.provider)
  || (I.provider === 'comfyui' && !!I.editWorkflow);

async function openrouterEdit(instruction, photo) {
  const base = (I.url && /\/v1\/?$/.test(I.url) ? I.url : 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(I.apiKey ? { Authorization: `Bearer ${I.apiKey}` } : {}) },
    body: JSON.stringify({
      model: I.model, modalities: ['image', 'text'],
      messages: [{ role: 'user', content: [
        { type: 'text', text: `Edit this image: ${instruction}. Keep everything else the same.` },
        { type: 'image_url', image_url: { url: `data:${photo.mime};base64,${photo.b64}` } },
      ] }],
    }),
    signal: AbortSignal.timeout(I.timeoutMs),
  });
  if (!res.ok) throw new Error(`openrouter ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const msg = (await res.json()).choices?.[0]?.message || {};
  const parts = [...(msg.images || []), ...(Array.isArray(msg.content) ? msg.content : [])];
  const url = parts.map(p => p?.image_url?.url || p?.url).find(Boolean);
  if (!url) throw publicError('The image model did not return an edited picture.');
  if (url.startsWith('data:')) return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  return Buffer.from(await (await fetch(url)).arrayBuffer());
}

async function openaiEdit(instruction, photo) {
  const base = (I.url || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const form = new FormData();
  form.append('model', I.model);
  form.append('prompt', instruction);
  form.append('image', new Blob([photo.buf], { type: photo.mime }), `photo.${photo.mime.split('/')[1]}`);
  const res = await fetch(`${base}/images/edits`, {
    method: 'POST', headers: I.apiKey ? { Authorization: `Bearer ${I.apiKey}` } : {}, body: form,
    signal: AbortSignal.timeout(I.timeoutMs),
  });
  if (!res.ok) throw new Error(`images/edits ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const d = (await res.json()).data?.[0];
  if (d?.b64_json) return Buffer.from(d.b64_json, 'base64');
  if (d?.url) return Buffer.from(await (await fetch(d.url)).arrayBuffer());
  throw publicError('The image server did not return an edited picture.');
}

// ComfyUI: upload the photo, then run editWorkflow with {{image}} = the uploaded file name.
async function comfyEdit(instruction, photo) {
  const base = I.url.replace(/\/+$/, '');
  const headers = I.apiKey ? { Authorization: `Bearer ${I.apiKey}` } : {};
  const form = new FormData();
  form.append('image', new Blob([photo.buf], { type: photo.mime }), `synapse-edit-${randomUUID()}.${photo.mime.split('/')[1]}`);
  form.append('overwrite', 'true');
  const up = await fetch(`${base}/upload/image`, { method: 'POST', headers, body: form });
  if (!up.ok) throw new Error(`comfyui /upload/image ${up.status}`);
  const { name, subfolder } = await up.json();
  return comfy(instruction, { width: I.width, height: I.height, workflow: I.editWorkflow,
    extra: { image: subfolder ? `${subfolder}/${name}` : name } });
}

// Edits a photo ({ b64, mime, buf } from vision.readPhoto). Saves and records the result.
export async function editImage(userId, instruction, photo) {
  if (!editEnabled()) throw publicError('Photo editing is not set up on this server.');
  const png = I.provider === 'comfyui' ? await comfyEdit(instruction, photo)
            : I.provider === 'openrouter' ? await openrouterEdit(instruction, photo)
            : await openaiEdit(instruction, photo);
  return save(userId, png, `edit: ${instruction}`);
}

// The user's newest picture as a photo object, so "change the sky in that" works after a chat.
export async function lastImage(userId) {
  const row = await db.one('SELECT file FROM images WHERE user_id = ? ORDER BY created_at DESC LIMIT 1', [userId]);
  if (!row) return null;
  const buf = readFileSync(join(cfg.dataDir, 'images', userId, row.file));
  return { buf, b64: buf.toString('base64'), mime: 'image/png' };
}

function publicError(msg) { const e = new Error(msg); e.public = true; e.status = 422; return e; }

export function imagePath(userId, file) {
  return join(cfg.dataDir, 'images', userId, file);
}
