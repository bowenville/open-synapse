// Per-user text files the assistant writes (notes, lists, drafts) and the user can open, edit and
// delete from the app. Plain files under dataDir/workspace/<user>/.
import { mkdir, readdir, readFile, writeFile, stat, rm } from 'node:fs/promises';
import { join, resolve, sep, relative, dirname } from 'node:path';
import cfg from './config.js';

const TEXT = /\.(txt|md|markdown|csv|json|yaml|yml|html|xml|log|ics|vcf)$/i;
const MAX_FILES = 500;

const userDir = (userId) => join(cfg.dataDir, 'workspace', String(userId).replace(/[^\w-]/g, ''));

// A relative path inside the user's folder, or a 400. No "..", no absolute paths, no hidden files.
function safePath(userId, path) {
  const p = String(path || '').replace(/\\/g, '/').trim();
  if (!p || p.startsWith('/') || p.length > 200 || p.split('/').some(s => !s || s === '.' || s === '..' || s.startsWith('.'))
      || /[\0\r\n<>:"|?*]/.test(p)) {
    throw Object.assign(new Error('Invalid file name'), { status: 400 });
  }
  if (!TEXT.test(p)) throw Object.assign(new Error('Only text files (.txt .md .csv .json ...)'), { status: 415 });
  const root = resolve(userDir(userId));
  const full = resolve(root, p);
  if (!full.startsWith(root + sep)) throw Object.assign(new Error('Invalid file name'), { status: 400 });
  return { root, full, rel: relative(root, full).split(sep).join('/') };
}

export async function listFiles(userId) {
  const root = resolve(userDir(userId));
  const out = [];
  async function walk(dir) {
    let entries; try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= MAX_FILES || e.name.startsWith('.')) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) {
        const s = await stat(full);
        out.push({ path: relative(root, full).split(sep).join('/'), size: s.size, modified: s.mtime.toISOString() });
      }
    }
  }
  await walk(root);
  return out.sort((a, b) => b.modified.localeCompare(a.modified));
}

export async function readFileText(userId, path) {
  const { full } = safePath(userId, path);
  try { return await readFile(full, 'utf8'); }
  catch { throw Object.assign(new Error('Not found'), { status: 404 }); }
}

export async function writeFileText(userId, path, content) {
  const { full, rel } = safePath(userId, path);
  const text = String(content ?? '');
  if (Buffer.byteLength(text) > cfg.workspace.maxFileKb * 1024) throw Object.assign(new Error(`File too large (max ${cfg.workspace.maxFileKb} KB)`), { status: 413 });
  const exists = await stat(full).then(() => true, () => false);
  if (!exists && (await listFiles(userId)).length >= MAX_FILES) throw Object.assign(new Error('Too many files'), { status: 409 });
  await mkdir(dirname(full), { recursive: true, mode: 0o700 });
  await writeFile(full, text, { mode: 0o600 });
  return rel;
}

export async function deleteFile(userId, path) {
  const { full } = safePath(userId, path);
  await rm(full, { force: true });
}

export const deleteAllFiles = (userId) => rm(userDir(userId), { recursive: true, force: true });
