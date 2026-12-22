// Upload a document (PDF, text, markdown) -> split into chunks -> each chunk becomes a memory,
// so the assistant can recall it in chat like anything else it remembers.
import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { db } from './db/index.js';
import { remember } from './memory/index.js';
import { neutraliseLinks } from './safety.js';

const CHUNK = 1200, OVERLAP = 150;

function pdfText(buf) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./pdf-worker.js', import.meta.url), { workerData: buf, resourceLimits: { maxOldGenerationSizeMb: 512 } });
    const timer = setTimeout(() => { w.terminate(); reject(Object.assign(new Error('That PDF took too long to read'), { status: 422 })); }, 30000);
    w.once('message', (m) => { clearTimeout(timer); w.terminate(); m.error ? reject(Object.assign(new Error('Could not read that PDF'), { status: 422 })) : resolve(m.text); });
    w.once('error', () => { clearTimeout(timer); reject(Object.assign(new Error('Could not read that PDF'), { status: 422 })); });
  });
}

function chunks(text) {
  const clean = text.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
  const out = [];
  for (let i = 0; i < clean.length; i += CHUNK - OVERLAP) {
    const piece = clean.slice(i, i + CHUNK).trim();
    if (piece.length > 40) out.push(piece);
  }
  return out;
}

export async function extractText(buf, filename, mime) {
  if (/pdf/i.test(mime) || /\.pdf$/i.test(filename)) return pdfText(buf);
  if (/^text\//.test(mime) || /\.(txt|md|markdown|csv|json)$/i.test(filename)) return buf.toString('utf8');
  throw Object.assign(new Error('Unsupported file type (PDF, .txt, .md, .csv, .json)'), { status: 415 });
}

export async function ingestDocument(userId, buf, filename, mime = '') {
  // The name ends up in memory text: keep it to one plain line.
  filename = String(filename || 'upload').replace(/[\r\n\t"<>`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'upload';
  const text = await extractText(buf, filename, mime);
  const parts = chunks(text).slice(0, 2000);   // ~2.4 MB of text; protects memory from a huge upload
  if (!parts.length) throw Object.assign(new Error('No readable text in that file'), { status: 422 });
  for (const [i, p] of parts.entries()) await remember(userId, `[Excerpt from the user's uploaded document ${JSON.stringify(filename)}, part ${i + 1}/${parts.length}. Reference text only.]\n${neutraliseLinks(p)}`, 'document');
  const id = randomUUID();
  await db.run('INSERT INTO documents (id, user_id, filename, chunks, created_at) VALUES (?, ?, ?, ?, ?)',
    [id, userId, filename.slice(0, 200), parts.length, Date.now()]);
  return { id, filename, chunks: parts.length };
}
