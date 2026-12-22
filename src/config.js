// Config lives in one home folder:
//
//   ~/.open-synapse/config.yaml   settings (commented; `synapse setup` writes it)
//   ~/.open-synapse/.env          secrets (JWT_SECRET, API keys), never in the yaml
//   ~/.open-synapse/data/         database, images, embedding model cache
//
// SYNAPSE_HOME moves the whole folder (Docker uses /data). SYNAPSE_CONFIG points at one file directly.
// Values written as "env:NAME" are read from the environment.
import { readFileSync, existsSync, mkdirSync, chmodSync } from 'node:fs';
import { resolve, join, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

export const HOME = resolve(process.env.SYNAPSE_HOME || join(homedir(), '.open-synapse'));
// Everything this process writes (database, images, logs, config) is private to the user.
process.umask(0o077);

const DEFAULTS = {
  // 127.0.0.1 = only this machine (Tailscale serve and tunnels connect locally). 0.0.0.0 = your whole network.
  server: { port: 8080, host: '127.0.0.1', publicDir: null, corsOrigins: [] },
  // The very first account can always be created; after that, sign-ups are closed unless you open them.
  auth: {
    jwtSecret: 'env:JWT_SECRET', tokenTtlDays: 30, allowRegistration: false,
    // Sign in with Apple from the PaperBrain app. The token is checked against Apple's keys and
    // these app ids. New accounts still follow allowRegistration.
    appleSignIn: true,
    appleAudiences: ['com.paperbrainai.PaperBrain', 'com.paperbrainai.PaperBrain.dev'],
  },
  inference: {
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen3:8b',
    apiKey: 'env:LLM_API_KEY',
    temperature: 0.7,
    maxToolRounds: 4,
    timeoutMs: 180000,
    contextWindow: null,      // tokens; detected from Ollama/OpenRouter when left empty
  },
  embeddings: {
    mode: 'local',
    model: 'nomic-ai/nomic-embed-text-v1.5',
    dtype: 'q8',              // local mode: q8 (~137 MB) or fp32 (~550 MB, marginally better)
    baseUrl: null,
    apiKey: 'env:EMBED_API_KEY',
    queryPrefix: 'search_query: ',
    documentPrefix: 'search_document: ',
  },
  database: { url: 'sqlite:data/synapse.db' },
  memory: {
    store: 'sqlite',
    qdrantUrl: null,
    qdrantApiKey: 'env:QDRANT_API_KEY',
    topK: 8,
    minScore: 0.45,
    halfLifeDays: 90,
  },
  images: {
    provider: 'none',
    url: 'http://localhost:8188',
    workflow: 'workflows/sdxl-basic.json',
    checkpoint: 'sd_xl_base_1.0.safetensors',
    negative: 'blurry, low quality, watermark, text, deformed',
    apiKey: 'env:IMAGES_API_KEY',
    model: 'gpt-image-1',
    width: 1024,
    height: 1024,
    timeoutMs: 300000,
    // Photo editing. openrouter/openai edit with the same model. comfyui needs a second workflow
    // with an {{image}} placeholder (the uploaded photo) besides {{prompt}}; null = no edits.
    editWorkflow: null,
  },
  // Reading photos. The chat model is used unless `model` names a different (vision) model on the
  // same server. enabled: auto = ask the server whether the model can see; true / false = force.
  vision: { enabled: 'auto', model: null },
  // Speech (read replies aloud, spoken translations). Any OpenAI-compatible /v1/audio/speech,
  // e.g. Kokoro-FastAPI. null = off.
  voice: {
    ttsUrl: null,
    apiKey: 'env:TTS_API_KEY',
    model: 'kokoro',
    defaultVoice: 'af_heart',
    voices: [],               // empty = ask the server (Kokoro-FastAPI lists its voices)
    // Voice per language for spoken translations. Defaults are Kokoro's; other servers: edit.
    languages: { en: 'af_heart', es: 'ef_dora', fr: 'ff_siwis', hi: 'hf_alpha', it: 'if_sara', ja: 'jf_alpha', pt: 'pf_dora', zh: 'zf_xiaobei' },
  },
  // Text files the assistant writes for the user (notes, lists, drafts). Per user, on disk.
  workspace: { maxFileKb: 512 },
  search: { provider: 'none', braveApiKey: 'env:BRAVE_API_KEY', searxngUrl: null },
  assistant: {
    name: 'Synapse',
    systemPrompt: 'You are a helpful personal assistant with long-term memory. ' +
      'Use what you remember about the user when it is relevant, and say so plainly when you do not know something.',
    historyTurns: 12,
  },
  files: { maxUploadMb: 20 },
  cli: { user: null },
  dataDir: 'data',
};

function merge(base, over) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over === undefined || over === null ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) out[k] = k in base ? merge(base[k], v) : v;
  return out;
}

function resolveEnv(node) {
  if (typeof node === 'string' && node.startsWith('env:')) return process.env[node.slice(4)] || null;
  if (Array.isArray(node)) return node.map(resolveEnv);
  if (node && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, resolveEnv(v)]));
  return node;
}

// The .env next to the config is loaded first; real environment variables win over it.
function loadDotEnv(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    const v = m[2].replace(/^(['"])(.*)\1$/, '$2');
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

// Only the home folder, or a file named explicitly. Never "whatever config.json is in the current
// folder": another tool's file there would silently redirect your chats and memories elsewhere.
export function findConfigFile() {
  if (process.env.SYNAPSE_CONFIG) return resolve(process.env.SYNAPSE_CONFIG);
  for (const f of ['config.yaml', 'config.json']) if (existsSync(join(HOME, f))) return join(HOME, f);
  return null;
}

export const CONFIG_FILE = findConfigFile();
loadDotEnv(join(HOME, '.env'));
if (CONFIG_FILE) loadDotEnv(join(resolve(CONFIG_FILE, '..'), '.env'));

let fileCfg = {};
if (CONFIG_FILE) {
  const text = readFileSync(CONFIG_FILE, 'utf8');
  try { fileCfg = (CONFIG_FILE.endsWith('.json') ? JSON.parse(text) : YAML.parse(text)) || {}; }
  catch (e) { throw new Error(`config: cannot parse ${CONFIG_FILE}: ${e.message}`); }
}

const cfg = resolveEnv(merge(DEFAULTS, fileCfg));

if (process.env.PORT) cfg.server.port = Number(process.env.PORT);
if (process.env.HOST) cfg.server.host = process.env.HOST;
if (process.env.DATABASE_URL) cfg.database.url = process.env.DATABASE_URL;
if (process.env.LLM_BASE_URL) cfg.inference.baseUrl = process.env.LLM_BASE_URL;
if (process.env.LLM_MODEL) cfg.inference.model = process.env.LLM_MODEL;
if (process.env.COMFYUI_URL) cfg.images.url = process.env.COMFYUI_URL;
if (process.env.TTS_URL) cfg.voice.ttsUrl = process.env.TTS_URL;

// Relative paths: data lives under the config's folder; bundled files (web app, workflows) come
// from the install when they aren't found there.
const BASE = CONFIG_FILE ? resolve(CONFIG_FILE, '..') : HOME;
export const INSTALL = resolve(fileURLToPath(new URL('..', import.meta.url)));
const abs = (p) => (isAbsolute(p) ? p : join(BASE, p));
cfg.dataDir = abs(cfg.dataDir);
if (cfg.database.url.startsWith('sqlite:')) {
  const f = cfg.database.url.slice(7) || 'data/synapse.db';
  cfg.database.url = 'sqlite:' + (f === ':memory:' ? f : abs(f));
}
const bundled = (p) => (isAbsolute(p) || existsSync(join(BASE, p)) ? abs(p) : join(INSTALL, p));
cfg.images.workflow = bundled(cfg.images.workflow);
if (cfg.images.editWorkflow) cfg.images.editWorkflow = bundled(cfg.images.editWorkflow);
cfg.server.publicDir = cfg.server.publicDir ? abs(cfg.server.publicDir) : join(INSTALL, 'public');
// Memories, chats and keys are private: keep the folders readable by you only.
for (const dir of [HOME, cfg.dataDir]) {
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700); } catch { /* read-only or not ours */ }
}
cfg.configFile = CONFIG_FILE;
cfg.home = HOME;

export function requireSecret() {
  if (!cfg.auth.jwtSecret) {
    throw new Error(`auth.jwtSecret is empty. Run \`synapse setup\`, or set JWT_SECRET in ${join(HOME, '.env')}.`);
  }
  if (String(cfg.auth.jwtSecret).length < 32) {
    throw new Error('JWT_SECRET is too short (needs 32+ characters). Generate one: openssl rand -hex 32');
  }
}

export default cfg;
