// Speech out: any OpenAI-compatible /v1/audio/speech server (Kokoro-FastAPI, openedai-speech,
// OpenAI). Off unless voice.ttsUrl is set.
import cfg from './config.js';

const V = cfg.voice;
export const ttsEnabled = () => !!V.ttsUrl;
const base = () => V.ttsUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
const auth = () => (V.apiKey ? { Authorization: `Bearer ${V.apiKey}` } : {});

// Markdown read aloud sounds like "star star"; speak the words only.
export function speakable(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ').replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*([^*]+)\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1').replace(/~~([^~]+)~~/g, '$1')
    .replace(/^\s*>\s?/gm, '').replace(/^\s*[-*+]\s+/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s*[-*_]{3,}\s*$/gm, '')
    .replace(/\|/g, ' ').replace(/[ \t]{2,}/g, ' ').trim()
    .slice(0, 8000);
}

// Returns MP3 bytes.
export async function speak(text, { voice, speed = 1 } = {}) {
  if (!ttsEnabled()) throw Object.assign(new Error('Speech is not set up on this server'), { status: 404 });
  const input = speakable(text);
  if (!input) throw Object.assign(new Error('Nothing to say'), { status: 400 });
  const res = await fetch(`${base()}/v1/audio/speech`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...auth() },
    body: JSON.stringify({ model: V.model, input, voice: voice || V.defaultVoice, response_format: 'mp3', speed }),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) {
    console.error(`[voice] ${res.status}: ${(await res.text()).slice(0, 300)}`);
    throw Object.assign(new Error('The speech server returned an error'), { status: 502 });
  }
  return Buffer.from(await res.arrayBuffer());
}

// Kokoro ids carry language and gender: af_heart = American female "Heart".
const LANG = { a: 'American', b: 'British', e: 'Spanish', f: 'French', h: 'Hindi', i: 'Italian', j: 'Japanese', p: 'Portuguese', z: 'Chinese' };
const SEX = { f: 'Female', m: 'Male' };
const title = (s) => s.charAt(0).toUpperCase() + s.slice(1);
export function voiceLabel(id) {
  const m = /^([a-z])([fm])_(.+)$/.exec(id);
  if (!m || !LANG[m[1]]) return title(id);
  const older = m[3].startsWith('v0');
  return `${title(older ? m[3].slice(2) : m[3])} (${LANG[m[1]]} ${SEX[m[2]]})${older ? ', older' : ''}`;
}

let cached = null;   // { at, ids }
export async function listVoices() {
  if (!ttsEnabled()) return [];
  let ids = V.voices?.length ? V.voices : null;
  if (!ids) {
    if (cached && Date.now() - cached.at < 10 * 60 * 1000) ids = cached.ids;
    else {
      try {
        const r = await fetch(`${base()}/v1/audio/voices`, { headers: auth(), signal: AbortSignal.timeout(5000) });
        const d = r.ok ? await r.json() : null;
        ids = (Array.isArray(d?.voices) ? d.voices : []).map(v => (typeof v === 'string' ? v : v?.id || v?.name)).filter(Boolean);
      } catch { ids = []; }
      if (!ids.length) ids = [V.defaultVoice].filter(Boolean);   // the server doesn't list: offer the default
      cached = { at: Date.now(), ids };
    }
  }
  // Newer voices first, older takes last.
  return [...ids].sort((a, b) => Number(/_v0/.test(a)) - Number(/_v0/.test(b)) || a.localeCompare(b))
    .map(id => ({ id, label: voiceLabel(id) }));
}
