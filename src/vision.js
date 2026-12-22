// Reading photos. A photo goes to the model as an OpenAI-style image part, so any server that
// takes images on /v1/chat/completions works (Ollama, llama.cpp with --mmproj, vLLM, LM Studio,
// OpenRouter, OpenAI).
import cfg from './config.js';
import { modelSeesImages } from './cli/probe.js';

const V = cfg.vision;
export const visionModel = () => V.model || cfg.inference.model;

let probed = null;   // { at, ok }
const probe = () => modelSeesImages(cfg.inference.baseUrl, cfg.inference.apiKey, visionModel());

// Can this server read photos? Cached for 10 minutes so a model change is picked up.
export async function visionEnabled() {
  if (V.enabled === true || V.enabled === 'true') return true;
  if (V.enabled === false || V.enabled === 'false') return false;
  if (probed && Date.now() - probed.at < 10 * 60 * 1000) return probed.ok;
  const ok = await probe().catch(() => false);
  probed = { at: Date.now(), ok };
  if (!ok) console.log(`[vision] ${visionModel()} does not read images; photos are off (set vision.model to a vision model)`);
  return ok;
}

// Checks a base64 photo from a client. Returns { b64, mime, buf } or throws a 400. The type comes
// from the bytes, not from the label the client sent.
export function readPhoto(b64) {
  const clean = String(b64 || '').replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  if (!clean) throw Object.assign(new Error('imageBase64 is required'), { status: 400 });
  const buf = Buffer.from(clean, 'base64');
  if (buf.length < 64) throw Object.assign(new Error('That image is empty or not base64'), { status: 400 });
  const sniffed = buf[0] === 0xff && buf[1] === 0xd8 ? 'image/jpeg'
    : buf.slice(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'image/png'
    : buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP' ? 'image/webp'
    : buf.slice(0, 3).toString() === 'GIF' ? 'image/gif' : null;
  if (!sniffed) throw Object.assign(new Error('Unsupported image (JPEG, PNG, WebP or GIF)'), { status: 415 });
  return { b64: clean, mime: sniffed, buf };
}

// The user turn with the photo attached.
export const photoContent = (text, photo) => [
  { type: 'text', text },
  { type: 'image_url', image_url: { url: `data:${photo.mime};base64,${photo.b64}` } },
];
