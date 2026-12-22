// `synapse setup`: asks a few questions, checks every answer against the real service, then writes
// config.yaml and .env into the Synapse home folder and creates your login.
//
// Every question can be answered with a flag instead; with --yes nothing is asked at all
// (scripts, Docker, CI). See `synapse setup --help`.
import { existsSync, mkdirSync, writeFileSync, copyFileSync, readFileSync, chmodSync } from 'node:fs';
import { join, basename, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { ask, askHidden, yes, choose, ok, bad, warn, dim, bold, closePrompts } from './ui.js';
import { listModels, findInferenceServers, comfyCheckpoints, comfyAlive, openrouterImageModels, braveWorks, modelSeesImages, visionModels, speechWorks } from './probe.js';
import { configYaml } from './template.js';

export const SETUP_HELP = `
  synapse setup [flags]        interactive; any flag below answers that question
  synapse setup --yes [flags]  ask nothing, use the flags and defaults

  --base-url URL       chat model endpoint, ends in /v1 (default: first server found, else http://localhost:11434/v1)
  --model NAME         chat model (default: first chat model the server lists)
  --api-key KEY        key for the chat endpoint (OpenRouter, OpenAI...)
  --images none|comfyui|openrouter|openai        (default none)
  --comfyui-url URL    --checkpoint FILE         (ComfyUI)
  --image-model ID     --image-key KEY           (openrouter / openai)
  --edit-workflow FILE ComfyUI photo-edit workflow (API format, uses {{image}} and {{prompt}})
  --vision-model NAME  a model on the same server for reading photos (default: the chat model if it can)
  --no-vision          turn photo reading off
  --tts-url URL        speech server (OpenAI-compatible /v1/audio/speech, e.g. Kokoro-FastAPI on :8880)
  --voice ID           default voice (default af_heart)
  --search none|brave|searxng                    (default none)
  --brave-key KEY      --searxng-url URL
  --database URL       sqlite:data/synapse.db (default) or postgres://...
  --name NAME          what the assistant is called (default Synapse)
  --email EMAIL --password PASS   your login (skipped if not given with --yes)
  --port N             web app / API port (default 8080). In Docker use SYNAPSE_PORT instead.
  --host 0.0.0.0       listen on your whole network (default 127.0.0.1: this machine, Tailscale, tunnels)
  --force              with --yes: replace an existing config (kept as .bak)
`;

export const IN_CONTAINER = process.env.SYNAPSE_DOCKER === '1';   // our own Docker image, not any container
// Container paths shown to the user as the host folder they mounted.
export const hostPath = (p) => (IN_CONTAINER ? String(p).replace(/^\/data(?=\/|$)/, './synapse-home') : p);
const LOCALHOST = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/;
const EMBED_RX = /embed|nomic|bge|e5-|minilm|rerank/i;   // not chat models

const PRESETS = [
  { label: 'A model server on this machine or my network (Ollama, llama.cpp, LM Studio, vLLM)', key: 'local' },
  { label: 'OpenRouter (hundreds of hosted models, one key)', key: 'openrouter', url: 'https://openrouter.ai/api/v1', model: 'qwen/qwen3-235b-a22b-2507' },
  { label: 'OpenAI', key: 'openai', url: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' },
  { label: 'Another OpenAI-compatible service (Together, Groq, Fireworks, DeepInfra, ...)', key: 'other' },
];

// Section headings are numbered in setup and plain in `synapse configure`.
let stepNo = 0;
export const resetSteps = (numbered = true) => { stepNo = numbered ? 0 : -1; };
const step = (title) => console.log(bold(`\n${stepNo >= 0 ? `${++stepNo}. ` : ''}${title}`));

function containerWarn(url, what) {
  if (IN_CONTAINER && LOCALHOST.test(url)) {
    warn(`${what} is "${url}", but this is running inside a container, where localhost is the container itself.
    Use http://host.docker.internal:PORT for a service on the host machine, or its LAN address.`);
  }
}

// The URL must end in /v1; people often know their server's address without it.
async function normalizeBase(url, apiKey) {
  url = String(url).trim().replace(/\/+$/, '');
  if (/\/v1$/.test(url)) return url;
  try { await listModels(url + '/v1', apiKey); ok(`using ${url}/v1 (added /v1)`); return url + '/v1'; }
  catch { return url; }
}

async function chatModels(baseUrl, apiKey) {
  try { return (await listModels(baseUrl, apiKey)).filter(m => !EMBED_RX.test(m)); }
  catch (e) {
    warn(`Could not list models at ${baseUrl} (${e.message}).${/\/v1$/.test(baseUrl) ? '' : ' The URL usually ends in /v1.'}`);
    return [];
  }
}

async function pickModel(baseUrl, apiKey, suggested) {
  const models = await chatModels(baseUrl, apiKey);
  if (!models.length) return ask('Model name', suggested || '');
  if (models.length > 40) {
    ok(`${models.length} models available.`);
    const want = await ask('Model id (type part of a name to search)', suggested || models[0]);
    if (models.includes(want)) return want;
    const hits = models.filter(m => m.toLowerCase().includes(want.toLowerCase())).slice(0, 20);
    if (!hits.length) { warn('No match, using what you typed.'); return want; }
    return hits[await choose('Which one', hits)];
  }
  if (models.length === 1) { ok(`one model available: ${models[0]}`); return models[0]; }
  // No default: the first name alphabetically is often a tiny model, so make it a real choice.
  return models[await choose('Which model (type its number)', models, models.indexOf(suggested))];
}

export async function inference(env, f) {
  step('Chat model');
  if (f.yes) {
    let baseUrl = f['base-url'];
    if (!baseUrl) {
      const found = await findInferenceServers();
      baseUrl = found[0]?.url || 'http://localhost:11434/v1';
      found.length ? ok(`found ${found[0].name} at ${baseUrl}`) : warn(`no model server found; using ${baseUrl}`);
    }
    if (f['api-key']) env.LLM_API_KEY = f['api-key'];
    baseUrl = await normalizeBase(baseUrl, f['api-key']);
    const model = f.model || (await chatModels(baseUrl, f['api-key']))[0] || 'qwen3:8b';
    ok(`model ${model} at ${baseUrl}`);
    containerWarn(baseUrl, 'The model URL');
    return { baseUrl: baseUrl.replace(/\/+$/, ''), model, provider: 'flags' };
  }

  const p = PRESETS[await choose('Where does the model run', PRESETS.map(x => x.label))];
  let baseUrl = f['base-url'] || p.url, apiKey = f['api-key'] || '';
  if (p.key === 'local' && !f['base-url']) {
    console.log(dim('  Looking for model servers...'));
    const found = await findInferenceServers();
    if (!found.length) warn('No model server found on this machine. Enter its address below (e.g. another computer on your network).');
    const opts = [...found.map(f => `${f.name} at ${f.url} (${f.models.length} models)`), 'Enter a URL'];
    const i = found.length ? await choose('Use', opts) : opts.length - 1;
    baseUrl = i < found.length ? found[i].url : await ask('Server URL (ends in /v1)', IN_CONTAINER ? 'http://host.docker.internal:11434/v1' : 'http://localhost:11434/v1');
  } else if (p.key === 'other' && !baseUrl) {
    baseUrl = await ask('Base URL (ends in /v1)');
  }
  containerWarn(baseUrl, 'The model URL');
  baseUrl = await normalizeBase(baseUrl, apiKey);
  if (!apiKey && p.key !== 'local') apiKey = await askHidden(`API key${p.key === 'other' ? ' (blank if none)' : ''}`);
  else if (!apiKey && p.key === 'local' && (await yes('Does it need an API key', false))) apiKey = await askHidden('API key');
  if (apiKey) env.LLM_API_KEY = apiKey;
  const model = f.model || (await pickModel(baseUrl, apiKey, p.model));
  return { baseUrl: baseUrl.replace(/\/+$/, ''), model, provider: p.key };
}

export async function images(env, inf, f) {
  step('Images');
  const kinds = ['none', 'comfyui', 'openrouter', 'openai'];
  const i = f.images ? Math.max(0, kinds.indexOf(f.images)) : f.yes ? 0
    : await choose('How should it make images', ['No image generation', 'ComfyUI (local or on my network)', 'OpenRouter image model', 'OpenAI-compatible images API'], 0);
  const v = { imageProvider: kinds[i], imageUrl: null, imageModel: null, checkpoint: 'sd_xl_base_1.0.safetensors', editWorkflow: null };
  if (i === 0) { ok('off'); return v; }
  if (i === 1) {
    const def = IN_CONTAINER ? 'http://host.docker.internal:8188' : 'http://localhost:8188';
    v.imageUrl = f['comfyui-url'] || (f.yes ? def : await ask('ComfyUI URL', def));
    containerWarn(v.imageUrl, 'The ComfyUI URL');
    try {
      await comfyAlive(v.imageUrl);
      const all = await comfyCheckpoints(v.imageUrl);
      // The bundled workflow is SDXL: refiners, Flux, video and audio checkpoints won't work in it.
      const NOT_SDXL = /refiner|flux|svd|video|ace_step|audio|sd3|hunyuan|wan2|ltx/i;
      const good = all.filter(c => !NOT_SDXL.test(c)), other = all.filter(c => NOT_SDXL.test(c));
      ok(`ComfyUI is up, ${all.length} checkpoint(s)${other.length ? `, ${good.length} ${good.length === 1 ? 'suits' : 'suit'} the bundled SDXL workflow` : ''}.`);
      const ckpts = [...good, ...other];
      if (f.checkpoint) v.checkpoint = f.checkpoint;
      else if (ckpts.length) v.checkpoint = f.yes ? ckpts[0]
        : ckpts[await choose('Checkpoint for the bundled SDXL workflow', [...good, ...other.map(c => `${c} ${dim(/refiner/i.test(c) ? '(a refiner: not usable alone)' : '(not SDXL: needs its own workflow)')}`)])];
      if (f.yes) ok(`checkpoint ${v.checkpoint}`);
      if (!ckpts.includes(v.checkpoint)) warn(`checkpoint ${v.checkpoint} is not in ComfyUI`);
      console.log(dim('  Want Flux, Qwen-Image or your own graph? Export it with "Save (API Format)" and set images.workflow.'));
    } catch (e) {
      if (/abort|closed/i.test(e.message)) throw e;
      warn(`Could not reach ComfyUI (${e.message}). Continuing; fix images.url in config.yaml later.`);
    }
    v.editWorkflow = await editWorkflow(f);
  } else if (i === 2) {
    const reuse = !f['image-key'] && inf.provider === 'openrouter' && env.LLM_API_KEY && (f.yes || (await yes('Use the same OpenRouter key', true)));
    env.IMAGES_API_KEY = f['image-key'] || (reuse ? env.LLM_API_KEY : f.yes ? '' : await askHidden('OpenRouter API key'));
    if (f['image-model'] || f.yes) v.imageModel = f['image-model'] || 'google/gemini-2.5-flash-image';
    else {
      let models = [];
      try { models = await openrouterImageModels(env.IMAGES_API_KEY); } catch { /* offline */ }
      v.imageModel = models.length ? models[await choose('Image model', models.slice(0, 30), Math.max(0, models.indexOf('google/gemini-2.5-flash-image')))]
                                   : await ask('Image model id', 'google/gemini-2.5-flash-image');
    }
  } else {
    v.imageUrl = f['comfyui-url'] || (f.yes ? 'https://api.openai.com/v1' : await ask('Base URL (ends in /v1)', 'https://api.openai.com/v1'));
    v.imageModel = f['image-model'] || (f.yes ? 'gpt-image-1' : await ask('Model', 'gpt-image-1'));
    env.IMAGES_API_KEY = f['image-key'] || (f.yes ? '' : await askHidden('API key'));
  }
  if (v.imageProvider !== 'comfyui' && !env.IMAGES_API_KEY) warn('no image API key set; add IMAGES_API_KEY to .env');
  if (v.imageProvider !== 'comfyui') ok('photo editing: included with this image model');
  return v;
}

// ComfyUI needs its own graph to edit a photo. Optional: without it, photo editing is off.
async function editWorkflow(f) {
  let file = f['edit-workflow'];
  if (!file && !f.yes) {
    console.log(dim('  Photo editing ("make the sky a sunset") needs an edit workflow: a ComfyUI graph saved with'));
    console.log(dim('  "Save (API Format)" whose LoadImage input is {{image}} and whose instruction is {{prompt}}.'));
    file = await ask('Path to an edit workflow (blank: no photo editing)', '');
  }
  if (!file) { ok('photo editing: off'); return null; }
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (!text) { warn(`${file} not found; photo editing stays off`); return null; }
  if (!text.includes('{{image}}')) { warn(`${file} has no {{image}} placeholder; photo editing stays off`); return null; }
  try { JSON.parse(text); } catch { warn(`${file} is not valid JSON; photo editing stays off`); return null; }
  ok(`photo editing: ${file}`);
  return file;
}

// Reading photos: the chat model if it can, else another model on the same server, else off.
export async function photos(inf, apiKey, f) {
  step('Photos');
  if (f['no-vision']) { ok('off'); return { visionEnabled: false, visionModel: null }; }
  if (f['vision-model']) { ok(`photos read by ${f['vision-model']}`); return { visionEnabled: 'auto', visionModel: f['vision-model'] }; }
  if (await modelSeesImages(inf.baseUrl, apiKey, inf.model).catch(() => false)) {
    ok(`${inf.model} reads photos.`); return { visionEnabled: 'auto', visionModel: null };
  }
  warn(`${inf.model} can't read photos (questions like "what plant is this?").`);
  if (f.yes) return { visionEnabled: 'auto', visionModel: null };
  let models = [];
  try { models = (await listModels(inf.baseUrl, apiKey)).filter(m => !EMBED_RX.test(m)); } catch { /* none */ }
  const seeing = models.length ? await visionModels(inf.baseUrl, apiKey, models) : [];
  const opts = [...seeing.slice(0, 30).map(m => `Use ${m} for photos`), 'Type a model name', 'No photos'];
  const i = await choose(seeing.length ? 'Models on this server that read photos' : 'No model on this server says it reads photos', opts, opts.length - 1);
  if (opts[i] === 'No photos') { ok('off'); return { visionEnabled: 'auto', visionModel: null }; }
  const m = i < seeing.length ? seeing[i] : await ask('Vision model name (e.g. qwen2.5vl:7b, gemma3:12b)');
  if (!m) return { visionEnabled: 'auto', visionModel: null };
  (await modelSeesImages(inf.baseUrl, apiKey, m).catch(() => false)) ? ok(`photos read by ${m}`) : warn(`${m} doesn't say it reads images; saved anyway`);
  return { visionEnabled: 'auto', visionModel: m };
}

// Speech: any OpenAI-compatible /v1/audio/speech server. Tested with a real request.
export async function voice(env, f) {
  step('Speech (read replies aloud)');
  let url = f['tts-url'];
  if (!url && !f.yes) {
    const i = await choose('Speech', ['No speech', 'A speech server (Kokoro-FastAPI, or any OpenAI-compatible /v1/audio/speech)'], 0);
    if (i === 1) {
      console.log(dim('  No speech server yet? One command: docker run -d -p 8880:8880 ghcr.io/remsky/kokoro-fastapi-cpu'));
      url = await ask('Speech server URL', IN_CONTAINER ? 'http://host.docker.internal:8880' : 'http://localhost:8880');
    }
  }
  if (!url) { ok('off'); return { ttsUrl: null, defaultVoice: 'af_heart' }; }
  url = url.replace(/\/+$/, '').replace(/\/v1$/, '');
  containerWarn(url, 'The speech URL');
  let voiceId = f.voice || 'af_heart';
  try {
    const r = await speechWorks(url, env.TTS_API_KEY, voiceId);
    ok(`speech works (${r.bytes} bytes)${r.voices.length ? `, ${r.voices.length} voices` : ''}.`);
    if (!f.voice && !f.yes && r.voices.length) {
      const want = await ask('Default voice (type part of a name to search)', r.voices.includes(voiceId) ? voiceId : r.voices[0]);
      const hits = r.voices.includes(want) ? [want] : r.voices.filter(v => v.toLowerCase().includes(want.toLowerCase())).slice(0, 20);
      voiceId = hits.length === 1 ? hits[0] : hits.length ? hits[await choose('Which voice', hits)] : voiceId;
      ok(`voice ${voiceId}`);
    }
  } catch (e) {
    if (/abort|closed/i.test(e.message)) throw e;
    warn(`Could not use the speech server (${e.message}). Saved anyway; check it with synapse doctor.`);
  }
  return { ttsUrl: url, defaultVoice: voiceId };
}

export async function search(env, f) {
  step('Web search');
  const kinds = ['none', 'brave', 'searxng'];
  const i = f.search ? Math.max(0, kinds.indexOf(f.search)) : f.yes ? 0
    : await choose('Search provider', ['None', 'Brave Search (free key at brave.com/search/api)', 'SearXNG (self-hosted)'], 0);
  if (i === 1) {
    const key = f['brave-key'] || (f.yes ? '' : await askHidden('Brave API key'));
    env.BRAVE_API_KEY = key;
    key && (await braveWorks(key).catch(() => false)) ? ok('Brave key works.') : warn('Brave key missing or rejected. Saved anyway.');
    return { searchProvider: 'brave', searxngUrl: null };
  }
  if (i === 2) return { searchProvider: 'searxng', searxngUrl: f['searxng-url'] || (f.yes ? 'http://localhost:8888' : await ask('SearXNG URL', 'http://localhost:8888')) };
  ok('off');
  return { searchProvider: 'none', searxngUrl: null };
}

async function storage(f) {
  step('Storage');
  let database = f.database;
  if (!database) {
    const i = f.yes ? 0 : await choose('Database', ['SQLite file (recommended, nothing to install)', 'Postgres'], 0);
    database = i === 0 ? 'sqlite:data/synapse.db' : await ask('Postgres URL', 'postgres://synapse:synapse@localhost:5432/synapse');
  }
  const q = !f.yes && !f.database && (await yes('Use Qdrant for memory vectors (only for very large setups)', false));
  ok(database.startsWith('sqlite:') ? 'SQLite' : 'Postgres');
  return { database, memoryStore: q ? 'qdrant' : 'sqlite', qdrantUrl: q ? await ask('Qdrant URL', 'http://localhost:6333') : null };
}

async function credentials(f) {
  step('Your account');
  console.log(dim('  The login for the web app and phone app. `synapse chat` uses it too, so they share one memory.'));
  if (f.yes) {
    if (!f.email || !f.password) { warn('no --email/--password given: skipped. Create it later on this machine: synapse useradd you@example.com'); return null; }
    if (String(f.password).length < 8) { bad('--password must be at least 8 characters; account skipped'); return null; }
    return { email: String(f.email).toLowerCase(), password: String(f.password) };
  }
  const email = (f.email || (await ask('Email (blank to skip)'))).toLowerCase();
  if (!email) { warn('Skipped. Create it later on this machine: synapse useradd you@example.com'); return null; }
  let password = f.password || '';
  for (;;) {
    if (!password) password = await askHidden('Password (8+ characters, hidden)');
    if (password.length < 8) { bad('Too short.'); password = ''; continue; }
    if (f.password) break;
    if ((await askHidden('Type it again')) === password) break;
    bad("They don't match. Try again."); password = '';
  }
  return { email, password };
}

// Creates the login in the database the new config points at.
async function createAccount(home, { secret, database, absolute }, creds) {
  const { default: cfg } = await import('../config.js');
  cfg.auth.jwtSecret = secret;   // config was loaded before the new files existed
  cfg.database.url = absolute || !database.startsWith('sqlite:') ? database : 'sqlite:' + join(home, database.slice(7));
  const { initDb, db } = await import('../db/index.js');
  const { register } = await import('../auth.js');
  try {
    await initDb();
    if (await db.one('SELECT id FROM users WHERE email = ?', [creds.email])) {
      warn(`${creds.email} already exists: kept it, password NOT changed. To change it: ${IN_CONTAINER ? 'docker compose exec synapse ' : ''}synapse passwd ${creds.email}`);
    }
    else { const r = await register({ ...creds, name: creds.email.split('@')[0] }, null, { fromCli: true }); ok(`Created ${r.user.email} (${r.user.role}).`); }
  } catch (e) { bad(`Could not create the account: ${e.message}`); }
  finally { await db.close().catch(() => {}); }
}

async function chooseAccess(f) {
  step('Reaching it from your phone');
  if (f.host) return f.host === '0.0.0.0' ? 2 : 3;
  return f.yes ? 3 : await choose('How will you reach it from other devices', [
    'Tailscale (recommended: private, HTTPS, no ports opened)',
    'Cloudflare Tunnel or my own reverse proxy (public HTTPS URL)',
    'Only on this computer / my local network for now',
    'Skip',
  ], 3);
}

function explainAccess(i, port) {
  if (i === 0) {
    console.log(`  1. Install Tailscale on this machine and your phone, signed in to the same account.
  2. Run:  ${bold(`tailscale serve --bg ${port}`)}   (on Linux: sudo tailscale serve --bg ${port})
  3. Your server URL is https://<this-machine>.<your-tailnet>.ts.net  (shown by ${bold('tailscale serve status')})
  4. Use that URL in a client. For the PaperBrain iPhone app, follow "Using it from your phone" in the README.`);
  } else if (i === 1) {
    console.log(`  Point your tunnel or proxy at http://localhost:${port} and use its https:// URL.
  Set auth.allowRegistration: false in config.yaml so strangers cannot sign up.`);
  } else if (i === 2) {
    const lan = IN_CONTAINER ? [] : lanUrls(port);
    console.log(`  ${bold('Listening on your whole network')} (server.host 0.0.0.0). Anyone on it can reach the sign-in page;
  sign-ups stay closed, but traffic is plain http. Prefer Tailscale for anything beyond your own LAN.`);
    console.log(dim(`  The web app will be at http://localhost:${IN_CONTAINER ? (process.env.SYNAPSE_PORT || '8080') : port}${lan.length ? `, and on your network at ${lan.join(', ')}` : ''}.
  Phones need HTTPS for the app; add Tailscale later.`));
  } else {
    console.log(dim('  Skipped. See "Using it from your phone" in the README when you need it.'));
  }
}

export function lanUrls(port) {
  return Object.values(networkInterfaces()).flat()
    .filter(a => a && a.family === 'IPv4' && !a.internal && !/^(172\.(1[7-9]|2\d|3[01])|169\.254)\./.test(a.address))
    .map(a => `http://${a.address}:${port}`);
}

function portBusy(port) {
  return new Promise((done) => {
    const s = createServer().once('error', () => done(true)).once('listening', () => s.close(() => done(false)));
    s.listen(port, '0.0.0.0');
  });
}

// Workflows live next to the config (like the bundled one), so they survive the original moving.
export function keepWorkflow(home, file) {
  if (!file) return null;
  const dir = join(home, 'workflows'), dest = join(dir, basename(file));
  mkdirSync(dir, { recursive: true });
  if (resolve(file) !== resolve(dest)) copyFileSync(file, dest);
  return `workflows/${basename(file)}`;
}

export async function setup(home, f = {}) {
  mkdirSync(home, { recursive: true });
  const cfgPath = join(home, 'config.yaml'), envPath = join(home, '.env');
  const port = Number(f.port) || 8080;
  console.log(`This writes ${bold(hostPath(cfgPath))} and ${bold(hostPath(envPath))}${f.yes ? dim('  (--yes: no questions)') : ''}.`);
  if (existsSync(cfgPath)) {
    const replace = f.yes ? !!f.force : await yes('A config already exists. Replace it (the old one is kept as .bak)', false);
    if (!replace) {
      console.log(`Kept your existing config.${f.yes ? ' (add --force to replace it)' : ''}`);
      if (f.email && f.password) {        // still create the login if one was asked for
        console.log(dim(`  Creating the account you passed (${f.email}); the terminal keeps using the account already in config.yaml.`));
        const { default: cfg } = await import('../config.js');
        await createAccount(home, { secret: cfg.auth.jwtSecret, database: cfg.database.url, absolute: true }, { email: String(f.email).toLowerCase(), password: String(f.password) });
      }
      closePrompts(); return;
    }
  }

  process.once('SIGINT', () => { console.log('\nSetup cancelled. Nothing was saved.'); process.exit(130); });
  // Ask everything first; write nothing until the end, so a stopped setup leaves no half config.
  const env = {};
  resetSteps(true);
  const inf = await inference(env, f);
  const pho = await photos(inf, env.LLM_API_KEY, f);
  const img = await images(env, inf, f);
  const spk = await voice(env, f);
  const srch = await search(env, f);
  const store = await storage(f);
  step('Name');
  const name = f.name || (f.yes ? 'Synapse' : await ask('What should the assistant be called', 'Synapse'));
  if (f.yes) ok(name);
  const creds = await credentials(f);
  const access = await chooseAccess(f);
  const host = access === 2 && !IN_CONTAINER ? '0.0.0.0' : '127.0.0.1';

  // Your workflows live next to your config, so images keep working if the install folder moves.
  mkdirSync(join(home, 'workflows'), { recursive: true });
  const wf = join(home, 'workflows', 'sdxl-basic.json');
  if (!existsSync(wf)) copyFileSync(new URL('../../workflows/sdxl-basic.json', import.meta.url), wf);
  if (existsSync(cfgPath)) {
    const prevUser = readFileSync(cfgPath, 'utf8').match(/^cli:\s*\n\s*user:\s*"?([^"\n]+)"?/m)?.[1];
    if (prevUser && prevUser !== 'null' && prevUser !== (creds?.email || 'null')) {
      warn(`the terminal (synapse chat) will now use ${creds?.email || 'a terminal-only account'} instead of ${prevUser}; that account has its own memory.`);
    }
    copyFileSync(cfgPath, cfgPath + '.bak');
  }
  if (existsSync(envPath)) copyFileSync(envPath, envPath + '.bak');
  img.editWorkflow = keepWorkflow(home, img.editWorkflow);
  writeFileSync(cfgPath, configYaml({ ...inf, ...pho, ...img, ...spk, ...srch, ...store, name, port, host, cliUser: creds?.email || null }));
  const old = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
  const secret = old.match(/^JWT_SECRET=(.+)$/m)?.[1] || randomBytes(32).toString('hex');   // keep logins valid
  const lines = ['# Open Synapse secrets. Keep this file private.', `JWT_SECRET=${secret}`];
  for (const [k, v] of Object.entries(env)) if (v) lines.push(`${k}=${v}`);
  writeFileSync(envPath, lines.join('\n') + '\n');
  try { chmodSync(envPath, 0o600); } catch { /* windows */ }
  console.log();
  ok(`Saved ${hostPath(cfgPath)}`);
  ok(`Saved ${hostPath(envPath)} ${dim('(secrets, mode 600)')}`);
  if (creds) await createAccount(home, { secret, database: store.database }, creds);

  if (!IN_CONTAINER && (await portBusy(port))) {
    const ours = await fetch(`http://localhost:${port}/api/health`, { signal: AbortSignal.timeout(2000) }).then(r => r.ok).catch(() => false);
    if (ours) warn(`Open Synapse is already running on port ${port}. Restart \`synapse serve\` to use the new settings.`);
    else warn(`port ${port} is already in use on this machine. Set server.port in config.yaml (or PORT=...) before \`synapse serve\`.`);
  }
  explainAccess(access, port);
  const run = IN_CONTAINER ? 'docker compose exec synapse synapse' : 'synapse';
  const rows = IN_CONTAINER
    ? [['docker compose up -d', `start it: web app at http://localhost:${process.env.SYNAPSE_PORT || 8080}`],
       [`${run} doctor`, 'check everything'], [`${run} chat`, 'talk to it in the terminal']]
    : [['synapse doctor', 'check everything'], ['synapse chat', 'talk to it in the terminal'],
       ['synapse serve', `web app at http://localhost:${port}`]];
  const w = Math.max(...rows.map(r => r[0].length));
  console.log('\nNext:  ' + rows.map(([c, d]) => `${bold(c.padEnd(w))}   ${d}`).join('\n       ') + '\n');
  closePrompts();
}
