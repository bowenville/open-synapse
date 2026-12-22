// Plays the PaperBrain iOS app's launch + chat sequence against a running server and checks every
// response has the fields the app decodes. Usage: node scripts/app-compat.mjs [baseUrl]
const BASE = (process.argv[2] || 'http://localhost:8080').replace(/\/+$/, '');
let token = '', failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failed++; };
async function call(method, path, body, extra = {}) {
  const res = await fetch(BASE + path, { method, body: body ? JSON.stringify(body) : undefined,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra } });
  return { status: res.status, json: await res.json().catch(() => null), res };
}
const email = process.env.SMOKE_EMAIL || `app-${Date.now()}@example.com`, password = process.env.SMOKE_PASSWORD || 'app-compat-pass-1';
let r;
if (!process.env.SMOKE_EMAIL) {
  r = await call('POST', '/auth/register', { email, password, name: 'Robin' });
  check('register', r.status === 200 && typeof r.json.message === 'string');
}
r = await call('POST', '/auth/login', { email, password });
check('login AuthResponse', r.status === 200 && ['token', 'userId', 'email'].every(k => typeof r.json[k] === 'string'), Object.keys(r.json || {}).join(','));
token = r.json.token;
r = await call('GET', '/capabilities');
check('capabilities all booleans', r.status === 200 && Object.values(r.json).every(v => typeof v === 'boolean'));
r = await call('GET', '/subscription/status');
check('subscription status', typeof r.json.status === 'string' && Number.isInteger(r.json.trial_days_remaining), JSON.stringify(r.json));
r = await call('GET', '/status');
check('status', typeof r.json.model === 'string' && typeof r.json.ollamaOnline === 'boolean', JSON.stringify(r.json));
for (const p of ['/users/cortex', '/users/enhance-prompts', '/chat/pending', '/imagine/jobs', '/synapse/stats', '/chat/quality', '/journal/dates']) {
  r = await call('GET', p); check(`GET ${p}`, r.status === 200 && r.json, JSON.stringify(r.json).slice(0, 80));
}
r = await call('GET', '/shop/searches'); check('unbuilt feature -> JSON 404', r.status === 404 && r.json?.error);
r = await call('POST', '/users/device-token', { token: 'ab12', platform: 'ios' }); check('device token', r.status === 200);

// streaming chat, parsed the way the app parses it
const reqId = crypto.randomUUID();
const res = await fetch(BASE + '/chat/stream', { method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Authorization: `Bearer ${token}`, 'X-Request-Id': reqId },
  body: JSON.stringify({ text: 'My favourite tea is genmaicha. Reply in one short sentence.', userId: crypto.randomUUID(), incognito: false, systemPrompt: 'Your name is Axon.', model: 'backend' }) });
let deltas = '', done = null;
for (const line of (await res.text()).split('\n')) {
  if (!line.startsWith('data:')) continue;
  let o; try { o = JSON.parse(line.slice(5).trim()); } catch { continue; }
  if (o.delta) deltas += o.delta;
  if (o.done) done = o;
  if (o.error) check('stream error', false, o.error);
}
check('stream: 200 + deltas + done', res.status === 200 && deltas.length > 0 && done?.replyId, (done?.text || '').slice(0, 60));
r = await call('POST', '/chat', { text: 'My favourite tea is genmaicha. Reply in one short sentence.' }, { 'X-Request-Id': reqId });
check('same X-Request-Id -> same reply', r.json?.replyId === done?.replyId);
r = await call('POST', '/chat/ack', { replyId: done.replyId }); check('ack', r.status === 200);
await new Promise(ok => setTimeout(ok, 5500));
r = await call('GET', '/chat/pending');
check('acked reply never comes back', !r.json.replies.some(x => x.replyId === done.replyId), `${r.json.replies.length} pending`);
r = await call('POST', '/chat', { text: 'What is my favourite tea?' });
check('memory through the app path', /genmaicha/i.test(r.json.text), r.json.text.slice(0, 60));

// ── features added 2026-12 (photos, edits, translate, speech, usage, upload, files, Apple) ──
const caps = (await call('GET', '/capabilities')).json;
const photo = (await import('node:fs')).readFileSync(new URL('./fixtures/red-circle.jpg', import.meta.url)).toString('base64');
{
  const res = await fetch(BASE + '/chat/stream', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Authorization: `Bearer ${token}`, 'X-Request-Id': crypto.randomUUID() },
    body: JSON.stringify({ text: 'What shape and colour is in this photo? Answer in a few words.', imageBase64: photo, mimeType: 'image/jpeg' }) });
  const header = res.headers.get('x-pb-photo');
  let text = '';
  for (const line of (await res.text()).split('\n')) { try { const o = JSON.parse(line.slice(5)); if (o.done) text = o.text; } catch {} }
  if (caps.vision) check('photo in chat: X-PB-Photo + reads it', header === '1' && /red/i.test(text) && /circle|round|dot|ball|disc/i.test(text), text.slice(0, 80));
  else check('photo in chat without vision: no X-PB-Photo', header !== '1');
}
r = await call('POST', '/vision', { imageBase64: photo, mimeType: 'image/jpeg', text: 'What colour is the shape? One word.' });
check('vision: [String:String] text', r.status === 200 && typeof r.json.text === 'string' && Object.values(r.json).every(v => typeof v === 'string')
  && (!caps.vision || /red/i.test(r.json.text)), r.json?.text?.slice(0, 60));
r = await call('POST', '/vision', { imageBase64: Buffer.from('not an image at all, just text, long enough to pass the size check........').toString('base64') });
check('vision rejects a non-image', r.status === 415);
r = await call('POST', '/edit-image', { imageBase64: photo, text: 'make the circle blue' });
check(caps.edit_image ? 'edit-image returns image_url' : 'edit-image off -> clear 422',
  caps.edit_image ? r.status === 200 && /^\/images\//.test(r.json.image_url) : r.status === 422 && /not set up/.test(r.json.error), JSON.stringify(r.json).slice(0, 80));
r = await call('POST', '/translate', { text: 'Good morning, my friend.', target_lang: 'es' });
check('translate', r.status === 200 && /buen|buenos/i.test(r.json.translation) && r.json.target === 'es' && typeof r.json.speakable === 'boolean', r.json?.translation);
r = await call('POST', '/translate/warm'); check('translate warm', r.json?.warmed === true);
r = await call('GET', '/translate/languages'); check('translate languages', Array.isArray(r.json?.speakable) && r.json.speakable.every(l => l.code && l.name));
if (caps.tts) {
  const a = await fetch(BASE + '/tts', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ text: '**Hello** there.' }) });
  const bytes = Buffer.from(await a.arrayBuffer());
  check('tts returns mp3', a.status === 200 && a.headers.get('content-type') === 'audio/mpeg' && bytes.length > 1000, `${bytes.length} bytes`);
  r = await call('GET', '/voices'); check('voices list', r.json?.voices?.length > 0 && r.json.voices.every(v => v.id && v.label), `${r.json?.voices?.length} voices`);
  const s = await fetch(BASE + '/translate/speak', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ text: 'Hola', lang: 'es' }) });
  check('translate speak', s.status === 200 && (await s.arrayBuffer()).byteLength > 500);
} else {
  r = await call('GET', '/voices'); check('voices off -> 404 (app keeps its list)', r.status === 404);
}
r = await call('GET', '/usage');
check('usage decodes', typeof r.json.period === 'string' && ['chat', 'meetings', 'images'].every(k => Number.isInteger(r.json[k].used) && r.json[k].limit === -1 && r.json[k].at_limit === false), JSON.stringify(r.json.chat));
{
  const u = await fetch(BASE + '/upload', { method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-Filename': 'trip.txt', Authorization: `Bearer ${token}` },
    body: 'Trip notes. We drove to Asheville in October. The leaves were orange. We ate at a small diner and hiked to a waterfall. Robin wants to go back in spring.' });
  const j = await u.json();
  check('upload: summary + lists + rawText', u.status === 200 && j.summary.length > 10 && Array.isArray(j.keyTakeaways) && Array.isArray(j.memorySuggestions) && /Asheville/.test(j.rawText), j.summary?.slice(0, 60));
}
r = await call('PUT', '/workspace/file', { path: 'lists/groceries.md', content: '- eggs\n- milk' }); check('workspace save', r.status === 200);
r = await call('GET', '/workspace/files'); check('workspace list', r.json.files.some(f => f.path === 'lists/groceries.md' && f.size > 0 && f.modified));
r = await call('GET', '/workspace/file?path=lists%2Fgroceries.md'); check('workspace read', r.json.content === '- eggs\n- milk');
for (const bad of ['../../etc/passwd', '/etc/passwd.txt', 'x/../../y.txt', '.hidden.txt', 'run.sh']) {
  r = await call('GET', `/workspace/file?path=${encodeURIComponent(bad)}`); check(`workspace refuses ${bad}`, r.status === 400 || r.status === 415);
}
r = await call('DELETE', '/workspace/file?path=lists%2Fgroceries.md'); check('workspace delete', r.status === 200);
r = await call('GET', '/workspace/files'); check('workspace empty after delete', r.json.files.length === 0);
r = await call('POST', '/auth/apple', { identityToken: 'not-a-token' }); check('apple: junk token refused', r.status === 400 || r.status === 401);
{
  // A token signed by someone other than Apple must fail even with a real-looking header.
  const fake = ['{"alg":"RS256","kid":"fake"}', '{"iss":"https://appleid.apple.com","sub":"x","aud":"com.paperbrainai.PaperBrain"}', 'sig']
    .map((s, i) => (i < 2 ? Buffer.from(s).toString('base64url') : s)).join('.');
  r = await call('POST', '/auth/apple', { identityToken: fake }); check('apple: forged token refused', r.status === 401, `${r.status}`);
}
r = await call('PUT', '/journal/2026-10-20', { content: 'Test entry.' }); check('journal save', r.status === 200);
r = await call('GET', '/journal/2026-10-20'); check('journal load', r.json.content === 'Test entry.' && r.json.exists === true);
r = await call('DELETE', '/auth/account'); check('delete account', r.status === 200);
console.log(`\n${failed ? `${failed} FAILED` : 'ALL PASSED'}`);
process.exit(failed ? 1 : 0);
