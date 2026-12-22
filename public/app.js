const $ = (id) => document.getElementById(id);
let token = localStorage.getItem('osyn_token') || '';
let conversationId = null;

async function api(method, path, body, raw) {
  const res = await fetch(path, {
    method, body: raw || (body ? JSON.stringify(body) : undefined),
    headers: { ...(raw ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(raw ? body : {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { signOut(); throw new Error('Signed out'); }
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function showApp(on) { $('auth').style.display = on ? 'none' : 'flex'; $('app').style.display = on ? 'flex' : 'none'; }
function signOut() { token = ''; localStorage.removeItem('osyn_token'); showApp(false); }

async function auth(kind) {
  $('autherr').textContent = '';
  try {
    const r = await api('POST', '/api/auth/' + kind, { email: $('email').value, password: $('password').value, name: $('name').value });
    token = r.token; localStorage.setItem('osyn_token', token); start();
  } catch (e) { $('autherr').textContent = e.message; }
}
$('login').onclick = () => auth('login');
$('register').onclick = () => auth('register');
$('logout').onclick = signOut;

function addMsg(role, text) {
  const el = document.createElement('div');
  el.className = 'msg ' + role;
  renderInto(el, text);
  $('log').appendChild(el); el.scrollIntoView({ block: 'end' });
  return el;
}
// Images are fetched with the Authorization header and shown from a blob: URL. Only this server's
// own image endpoint is ever loaded, so a reply can't make the page contact another site (or leak
// the sign-in token in a URL).
const OWN_IMAGE = /^\/api\/images\/[0-9a-f-]{36}$/;
function ownImage(url) {
  const img = new Image();
  img.alt = 'image';
  if (!OWN_IMAGE.test(url)) { img.alt = '(external image not loaded)'; return img; }
  fetch(url, { headers: { Authorization: 'Bearer ' + token } })
    .then(r => (r.ok ? r.blob() : Promise.reject()))
    .then(b => { img.src = URL.createObjectURL(b); })
    .catch(() => { img.alt = '(image unavailable)'; });
  return img;
}
function renderInto(el, text) {
  el.textContent = '';
  const parts = String(text).split(/(!\[[^\]]*\]\([^)]+\))/);
  for (const p of parts) {
    const m = p.match(/^!\[[^\]]*\]\(([^)]+)\)$/);
    if (m) el.appendChild(ownImage(m[1]));
    else el.appendChild(document.createTextNode(p));
  }
}

async function loadConvs() {
  const list = await api('GET', '/api/conversations');
  $('convs').innerHTML = '';
  for (const c of list) {
    const a = document.createElement('a'); a.href = '#'; a.textContent = c.title || 'Untitled';
    if (c.id === conversationId) a.className = 'active';
    a.onclick = (e) => { e.preventDefault(); openConv(c.id); };
    $('convs').appendChild(a);
  }
}
async function openConv(id) {
  conversationId = id; $('log').innerHTML = '';
  for (const m of await api('GET', `/api/conversations/${id}/messages`)) addMsg(m.role, m.content);
  loadConvs();
}
$('new').onclick = () => { conversationId = null; $('log').innerHTML = ''; loadConvs(); $('input').focus(); };

$('send').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('input').value.trim(); if (!text) return;
  $('input').value = ''; addMsg('user', text);
  const out = addMsg('assistant', ''); const status = document.createElement('div'); status.className = 'status';
  out.appendChild(status); status.textContent = 'Thinking...';
  let reply = '';
  try {
    const res = await fetch('/api/chat/stream', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ message: text, conversationId }) });
    if (res.status === 401) return signOut();
    const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = (block.match(/^event: (.*)$/m) || [])[1]; const data = JSON.parse((block.match(/^data: (.*)$/m) || [])[1] || '{}');
        if (ev === 'token') { reply += data.text; out.firstChild.nodeType === 3 ? (out.firstChild.data = reply) : out.insertBefore(document.createTextNode(reply), status); }
        if (ev === 'status') status.textContent = data.text;
        if (ev === 'image') out.appendChild(ownImage(data.url));
        if (ev === 'error') status.textContent = 'Error: ' + data.error;
        if (ev === 'done') { conversationId = data.conversationId; status.remove(); loadConvs(); }
      }
      out.scrollIntoView({ block: 'end' });
    }
  } catch (err) { status.textContent = 'Error: ' + err.message; }
};
$('input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('send').requestSubmit(); } });

async function showMemories() {
  $('memories').style.display = 'block'; $('memlist').textContent = 'Loading...';
  const list = await api('GET', '/api/memories?limit=200');
  $('memlist').innerHTML = list.length ? '' : '<p class="status">Nothing yet. Chat a little and I will start remembering.</p>';
  for (const m of list) {
    const row = document.createElement('div'); row.className = 'mem';
    const t = document.createElement('div'); t.textContent = m.text;
    const s = document.createElement('small'); s.textContent = `${new Date(m.created_at).toLocaleString()} · ${m.source}`; t.appendChild(s);
    const del = document.createElement('button'); del.textContent = 'Forget';
    del.onclick = async () => { await api('DELETE', '/api/memories/' + m.id); row.remove(); };
    row.append(t, del); $('memlist').appendChild(row);
  }
}
$('showmem').onclick = showMemories;
$('closemem').onclick = () => { $('memories').style.display = 'none'; };

$('uploadbtn').onclick = (e) => { e.preventDefault(); $('file').click(); };
$('file').onchange = async () => {
  const f = $('file').files[0]; if (!f) return;
  const note = addMsg('assistant', `Reading ${f.name}...`);
  try {
    const r = await api('POST', '/api/documents', { 'Content-Type': f.type || 'application/octet-stream', 'X-Filename': encodeURIComponent(f.name) }, f);
    renderInto(note, `Read ${r.filename} (${r.chunks} parts). Ask me about it.`);
  } catch (e) { renderInto(note, 'Upload failed: ' + e.message); }
  $('file').value = '';
};

async function start() {
  try { await api('GET', '/api/me'); showApp(true); conversationId = null; $('log').innerHTML = ''; loadConvs(); }
  catch { showApp(false); }
}
token ? start() : showApp(false);
