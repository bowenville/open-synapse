// End-to-end check against a running server:
//   register -> chat -> recall a fact in a NEW conversation -> correct it -> recall the fix -> (image)
// Usage: node scripts/smoke.mjs [baseUrl] [--image]
const BASE = (process.argv.find(a => a.startsWith('http')) || 'http://localhost:8080').replace(/\/+$/, '');
const WANT_IMAGE = process.argv.includes('--image');
let token = '';
let failed = 0;

async function api(method, path, body) {
  const res = await fetch(BASE + path, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${data.error || ''}`);
  return data;
}

function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failed++;
}

const t0 = Date.now();
// Each step reports PASS/FAIL instead of crashing, and the throwaway account is always deleted.
async function step(name, fn) {
  try { await fn(); }
  catch (e) { check(name, false, e.message); }
}
try {
  await step('health', async () => { const h = await api('GET', '/api/health'); check('health', h.ok, JSON.stringify(h)); });
  // SMOKE_EMAIL/SMOKE_PASSWORD: a throwaway account made for the test (`synapse smoke` does this, so the
  // test works with sign-ups closed). Otherwise it registers one, which needs open sign-ups.
  const email = process.env.SMOKE_EMAIL || `smoke-${Date.now()}@example.com`;
  await step('register', async () => {
    token = process.env.SMOKE_EMAIL
      ? (await api('POST', '/api/auth/login', { email, password: process.env.SMOKE_PASSWORD })).token
      : (await api('POST', '/api/auth/register', { email, password: 'smoke-test-password', name: 'Sam' })).token;
    check(process.env.SMOKE_EMAIL ? 'sign in (test account)' : 'register', !!token);
  });
  if (!token) throw new Error('could not register, stopping');
  await step('chat reply', async () => {
    const a = await api('POST', '/api/chat', { message: 'Please remember this: my dog is a beagle named Biscuit.' });
    check('chat reply', a.reply.length > 0, a.reply.slice(0, 80));
  });
  await step('recall across conversations', async () => {
    const b = await api('POST', '/api/chat', { message: 'What is my dog called?' });   // new conversation: memory, not history
    check('recall across conversations', /biscuit/i.test(b.reply), b.reply.slice(0, 80));
  });
  await step('correction', async () => {
    const fix = await api('POST', '/api/memories/correct', { wrong: 'my dog is named Biscuit', right: 'my dog is named Pepper' });
    check('correction', fix.superseded >= 1, JSON.stringify(fix));
  });
  await step('recall after correction', async () => {
    const c = await api('POST', '/api/chat', { message: "What's my dog's name?" });
    // The reply may mention the old name while explaining the correction, so judge the first sentence.
    const first = c.reply.split(/(?<=[.!?])\s/)[0];
    check('recall after correction', /pepper/i.test(first) && !/biscuit/i.test(first), first.slice(0, 80));
  });
  if (WANT_IMAGE) await step('image', async () => {
    const img = await api('POST', '/api/images', { prompt: 'a beagle puppy sitting in a sunny garden, photo' });
    const r = await fetch(`${BASE}${img.url}`, { headers: { Authorization: `Bearer ${token}` } });
    check('image', r.ok && (await r.arrayBuffer()).byteLength > 10000, img.url);
  });
} finally {
  if (token) {
    try { await api('DELETE', '/api/me', { password: process.env.SMOKE_PASSWORD || 'smoke-test-password' }); check('delete test account', true); }
    catch (e) { check('delete test account', false, e.message); }
  }
}
console.log(`\n${failed ? `${failed} FAILED` : 'ALL PASSED'} in ${Math.round((Date.now() - t0) / 1000)}s`);
process.exit(failed ? 1 : 0);
