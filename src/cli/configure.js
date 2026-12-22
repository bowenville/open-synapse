// `synapse configure <part>`: change one part of an existing setup with the same questions setup
// asks. Only that part of config.yaml / .env changes; comments and hand edits elsewhere stay.
import { join, resolve } from 'node:path';
import cfg from '../config.js';
import { inference, images, photos, voice, search, resetSteps, keepWorkflow } from './setup.js';
import { patchConfig, patchEnv } from './configfile.js';
import { restartIfInstalled } from './service.js';
import { ask, yes, ok, warn, dim, bold, closePrompts } from './ui.js';

export const PARTS = {
  model: 'the chat model (provider, key, model)',
  photos: 'reading photos (which model sees images)',
  images: 'making and editing images',
  voice: 'speech (read replies aloud)',
  search: 'web search',
  signups: 'whether other people can create accounts',
  name: 'what the assistant is called',
};

export const CONFIGURE_HELP = `
  synapse configure <part> [flags]   change one part; everything else stays as it is

${Object.entries(PARTS).map(([k, v]) => `  ${k.padEnd(9)} ${v}`).join('\n')}

  Flags are the same as \`synapse setup\` (see synapse setup --help), e.g.
  synapse configure model --base-url https://openrouter.ai/api/v1 --api-key sk-or-... --model openai/gpt-4.1-mini
  synapse configure voice --tts-url http://localhost:8880 --voice af_heart
`;

export async function configure(part, f = {}) {
  if (!part || !PARTS[part]) { console.log(CONFIGURE_HELP); return false; }
  if (!cfg.configFile) { warn('No config yet. Run `synapse setup` first.'); return false; }
  const cfgPath = cfg.configFile, envPath = join(resolve(cfgPath, '..'), '.env');
  console.log(`Changing ${bold(PARTS[part])} in ${bold(cfgPath)}`);
  process.once('SIGINT', () => { console.log('\nCancelled. Nothing was saved.'); process.exit(130); });
  resetSteps(false);
  const env = {}, set = {};
  const current = { baseUrl: cfg.inference.baseUrl, model: cfg.inference.model, provider: /openrouter\.ai/.test(cfg.inference.baseUrl) ? 'openrouter' : 'other' };

  if (part === 'model') {
    const inf = await inference(env, f);
    Object.assign(set, { 'inference.baseUrl': inf.baseUrl, 'inference.model': inf.model });
    // A model that can't see would leave photos broken without anyone noticing: check it now.
    const pho = await photos(inf, env.LLM_API_KEY ?? cfg.inference.apiKey, f);
    Object.assign(set, { 'vision.enabled': pho.visionEnabled, 'vision.model': pho.visionModel });
    if (!env.LLM_API_KEY && inf.provider === 'local') env.LLM_API_KEY = null;   // a local server needs no key
  } else if (part === 'photos') {
    const pho = await photos(current, cfg.inference.apiKey, f);
    Object.assign(set, { 'vision.enabled': pho.visionEnabled, 'vision.model': pho.visionModel });
  } else if (part === 'images') {
    if (cfg.inference.apiKey && current.provider === 'openrouter') env.LLM_API_KEY = cfg.inference.apiKey;   // "use the same key"
    const v = await images(env, current, f);
    if (env.LLM_API_KEY === cfg.inference.apiKey) delete env.LLM_API_KEY;
    Object.assign(set, { 'images.provider': v.imageProvider, 'images.editWorkflow': keepWorkflow(resolve(cfgPath, '..'), v.editWorkflow) });
    if (v.imageUrl) set['images.url'] = v.imageUrl;
    if (v.imageModel) set['images.model'] = v.imageModel;
    if (v.imageProvider === 'comfyui') set['images.checkpoint'] = v.checkpoint;
  } else if (part === 'voice') {
    const v = await voice(env, f);
    set['voice.ttsUrl'] = v.ttsUrl;
    if (v.ttsUrl) set['voice.defaultVoice'] = v.defaultVoice;   // off keeps the chosen voice for next time
  } else if (part === 'search') {
    const s = await search(env, f);
    Object.assign(set, { 'search.provider': s.searchProvider, 'search.searxngUrl': s.searxngUrl });
  } else if (part === 'signups') {
    const open = f.open !== undefined ? !!f.open : f.closed ? false
      : await yes('Let other people create their own accounts (off: only you add them with synapse useradd)', !!cfg.auth.allowRegistration);
    set['auth.allowRegistration'] = open;
    ok(open ? 'sign-ups open' : 'sign-ups closed');
  } else if (part === 'name') {
    const name = f.name || (await ask('What should the assistant be called', cfg.assistant.name));
    set['assistant.name'] = name;
  }

  patchConfig(cfgPath, set);
  const envChanges = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined));
  if (Object.keys(envChanges).length) patchEnv(envPath, envChanges);
  console.log();
  ok(`Saved ${cfgPath} ${dim('(previous version: config.yaml.bak)')}`);
  if (Object.keys(envChanges).length) ok(`Saved ${envPath} ${dim('(secrets)')}`);
  const r = restartIfInstalled();
  if (r === 'restarted') ok('Restarted the background service: the change is live.');
  else if (r === 'failed') warn('Could not restart the background service. Run: synapse service restart');
  else console.log(dim('  If `synapse serve` is running, restart it to use the change.'));
  console.log(dim(`  Check it: synapse doctor`));
  closePrompts();
  return true;
}
