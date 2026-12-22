// `synapse doctor`: checks every piece the config points at, with a real request each time.
// A web page answering is not proof a model works, so inference and images are actually exercised.
import { existsSync, readFileSync } from 'node:fs';
import cfg from '../config.js';
import { initDb, db } from '../db/index.js';
import { initMemory } from '../memory/index.js';
import { embedQuery } from '../memory/embed.js';
import { complete } from '../llm.js';
import { listModels, comfyAlive, comfyCheckpoints, braveWorks } from './probe.js';
import { webSearch } from '../tools/web-search.js';
import { ok, bad, warn, dim, bold } from './ui.js';

export async function doctor({ image = false } = {}) {
  let failures = 0;
  const fail = (s) => { bad(s); failures++; };
  console.log(bold('Config'));
  cfg.configFile ? ok(`config: ${cfg.configFile}`) : warn(`no config file found, using defaults (run \`synapse setup\`)`);
  cfg.auth.jwtSecret ? ok('JWT_SECRET is set') : warn('JWT_SECRET is empty: `synapse serve` will refuse to start (chat still works)');

  console.log(bold('\nDatabase & memory'));
  try { await initDb(); ok(`database: ${db.kind}`); } catch (e) { fail(`database: ${e.message}`); }
  try { await initMemory(); ok(`memory store: ${cfg.memory.store}`); } catch (e) { fail(`memory store: ${e.message}`); }
  try {
    const t = Date.now(); const v = await embedQuery('hello');
    ok(`embeddings: ${cfg.embeddings.mode}, ${v.length} dims ${dim(`(${Date.now() - t} ms)`)}`);
  } catch (e) { fail(`embeddings: ${e.message}`); }

  console.log(bold('\nChat model'));
  try {
    const models = await listModels(cfg.inference.baseUrl, cfg.inference.apiKey);
    ok(`${cfg.inference.baseUrl} answers (${models.length} models)`);
    if (models.length && !models.includes(cfg.inference.model)) warn(`model "${cfg.inference.model}" is not in its list; it may still work if it is an alias`);
  } catch (e) { warn(`could not list models (${e.message}); trying a chat anyway`); }
  try {
    const t = Date.now();
    const r = await complete([{ role: 'user', content: 'Reply with just the word: ready' }], { maxTokens: 400, temperature: 0 });
    r.content ? ok(`${cfg.inference.model} replied "${r.content.slice(0, 40)}" ${dim(`(${((Date.now() - t) / 1000).toFixed(1)} s)`)}`)
              : fail(`${cfg.inference.model} returned an empty reply`);
  } catch (e) { fail(`chat: ${e.message}`); }

  console.log(bold('\nImages'));
  if (cfg.images.provider === 'none') ok('off');
  else if (cfg.images.provider === 'comfyui') {
    try {
      await comfyAlive(cfg.images.url); ok(`ComfyUI at ${cfg.images.url}`);
      existsSync(cfg.images.workflow) ? ok(`workflow ${cfg.images.workflow}`) : fail(`workflow file missing: ${cfg.images.workflow}`);
      const ck = await comfyCheckpoints(cfg.images.url);
      if (readText(cfg.images.workflow).includes('{{checkpoint}}')) {
        ck.includes(cfg.images.checkpoint) ? ok(`checkpoint ${cfg.images.checkpoint}`) : fail(`checkpoint "${cfg.images.checkpoint}" not in ComfyUI (has: ${ck.slice(0, 5).join(', ')}${ck.length > 5 ? ', ...' : ''})`);
      }
    } catch (e) { fail(`ComfyUI: ${e.message}`); }
  } else {
    cfg.images.apiKey ? ok(`${cfg.images.provider}: ${cfg.images.model}, key set`) : fail(`${cfg.images.provider}: IMAGES_API_KEY is empty`);
  }
  if (image && cfg.images.provider !== 'none') {
    try {
      const { generateImage, imagePath } = await import('../images/index.js');
      const u = await db.one('SELECT id FROM users ORDER BY created_at LIMIT 1');
      if (!u) warn('no user yet to own a test image; run `synapse chat` once');
      else { const t = Date.now(); const img = await generateImage(u.id, 'a red apple on a wooden table, photo'); ok(`test image ${imagePath(u.id, img.id + '.png')} ${dim(`(${Math.round((Date.now() - t) / 1000)} s)`)}`); }
    } catch (e) { fail(`image generation: ${e.message}`); }
  } else if (cfg.images.provider !== 'none') console.log(dim('  (run `synapse doctor --image` to make a real test image)'));

  if (cfg.images.provider !== 'none') {
    const { editEnabled } = await import('../images/index.js');
    if (cfg.images.provider === 'comfyui' && cfg.images.editWorkflow) {
      existsSync(cfg.images.editWorkflow) ? (readText(cfg.images.editWorkflow).includes('{{image}}')
        ? ok(`photo editing: workflow ${cfg.images.editWorkflow}`) : fail(`edit workflow has no {{image}} placeholder: ${cfg.images.editWorkflow}`))
        : fail(`edit workflow file missing: ${cfg.images.editWorkflow}`);
    } else ok(`photo editing: ${editEnabled() ? 'on' : 'off (comfyui needs images.editWorkflow)'}`);
  }

  console.log(bold('\nPhotos (reading them)'));
  try {
    const { visionEnabled, visionModel } = await import('../vision.js');
    const forcedOff = [false, 'false'].includes(cfg.vision.enabled);
    (await visionEnabled()) ? ok(`${visionModel()} reads photos`)
      : forcedOff ? ok('off (vision.enabled: false)')
      : warn(`off: ${visionModel()} does not read images (set vision.model to a vision model to turn photos on)`);
  } catch (e) { warn(`could not check: ${e.message}`); }

  console.log(bold('\nSpeech'));
  if (!cfg.voice.ttsUrl) ok('off');
  else {
    try {
      const { speak, listVoices } = await import('../voice.js');
      const t = Date.now(); const mp3 = await speak('Ready.');
      const v = await listVoices();
      ok(`${cfg.voice.ttsUrl} spoke ${mp3.length} bytes ${dim(`(${Date.now() - t} ms)`)}, ${v.length} voice(s)`);
    } catch (e) { fail(`speech: ${e.message}`); }
  }

  console.log(bold('\nWeb search'));
  if (cfg.search.provider === 'none') ok('off');
  else if (cfg.search.provider === 'brave') {
    !cfg.search.braveApiKey ? fail('BRAVE_API_KEY is empty') : (await braveWorks(cfg.search.braveApiKey).catch(() => false)) ? ok('Brave key works') : fail('Brave rejected the key');
  } else {
    try { const r = await webSearch('test'); ok(`SearXNG answers (${r.split('\n')[0].slice(0, 50)})`); } catch (e) { fail(`SearXNG: ${e.message}`); }
  }

  await db.close().catch(() => {});
  console.log(failures ? `\n${failures} problem(s) found.` : '\nAll good.');
  return failures;
}

function readText(p) { try { return readFileSync(p, 'utf8'); } catch { return ''; } }
