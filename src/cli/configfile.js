// Changes single settings in config.yaml / .env and leaves everything else exactly as it was
// (comments, order, values the person edited by hand). Used by `synapse configure` and by the
// admin settings the app can change. The old file is kept as .bak before every write.
import { readFileSync, writeFileSync, existsSync, copyFileSync, chmodSync } from 'node:fs';
import YAML from 'yaml';

// changes: { 'inference.model': 'x', 'voice.ttsUrl': null, ... }
export function patchConfig(file, changes) {
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (text) copyFileSync(file, file + '.bak');
  if (file.endsWith('.json')) {
    const obj = text ? JSON.parse(text) : {};
    for (const [path, value] of Object.entries(changes)) {
      const keys = path.split('.'); let o = obj;
      for (const k of keys.slice(0, -1)) o = (o[k] && typeof o[k] === 'object') ? o[k] : (o[k] = {});
      o[keys.at(-1)] = value;
    }
    writeFileSync(file, JSON.stringify(obj, null, 2) + '\n');
    return;
  }
  writeFileSync(file, patchYamlText(text, changes));
}

const scalar = (v) => (v === null || v === undefined ? 'null' : typeof v === 'string' ? JSON.stringify(v) : String(v));

// Replaces only the characters of each changed value, using the parser's source ranges, so
// spacing, comments and wrapped text everywhere else stay byte-for-byte. Keys that don't exist
// yet are added: a missing section is appended at the end, a missing key under its section.
export function patchYamlText(text, changes) {
  let src = text || '';
  const pending = { ...changes };
  // 1. existing scalar values: replace in place (last offset first, so earlier offsets stay valid)
  const doc = YAML.parseDocument(src);
  const edits = [];
  for (const [path, value] of Object.entries(pending)) {
    const node = doc.getIn(path.split('.'), true);
    if (node && YAML.isScalar(node) && node.range) { edits.push([node.range[0], node.range[1], scalar(value)]); delete pending[path]; }
  }
  for (const [a, b, s] of edits.sort((x, y) => y[0] - x[0])) src = src.slice(0, a) + s + src.slice(b);
  if (!Object.keys(pending).length) return src;
  // 2. missing keys. Group by section; block-style sections get a line under their header.
  const bySection = {};
  for (const [path, value] of Object.entries(pending)) {
    const [sec, ...rest] = path.split('.');
    (bySection[sec] ||= []).push([rest.join('.'), value]);
  }
  for (const [sec, items] of Object.entries(bySection)) {
    const flat = items.every(([k]) => k && !k.includes('.'));
    const header = new RegExp(`^${sec}:[ \t]*(#.*)?$`, 'm').exec(src);
    if (header && flat) {
      const lines = items.map(([k, v]) => `  ${k}: ${scalar(v)}`).join('\n');
      const at = header.index + header[0].length;
      src = src.slice(0, at) + '\n' + lines + src.slice(at);
    } else if (!new RegExp(`^${sec}:`, 'm').test(src) && flat) {
      src = src.replace(/\n*$/, '\n') + `\n${sec}:\n` + items.map(([k, v]) => `  ${k}: ${scalar(v)}`).join('\n') + '\n';
    } else {
      // Unusual shapes (flow-style section, deeper paths): let the parser write it.
      const d = YAML.parseDocument(src);
      for (const [k, v] of items) d.setIn([sec, ...k.split('.').filter(Boolean)], v);
      src = d.toString({ lineWidth: 0 });
    }
  }
  return src;
}

// changes: { LLM_API_KEY: 'sk-...', OLD_KEY: null (removed) }. Other lines are kept as they are.
export function patchEnv(file, changes) {
  const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n') : ['# Open Synapse secrets. Keep this file private.'];
  if (existsSync(file)) copyFileSync(file, file + '.bak');
  const done = new Set();
  const out = [];
  for (const line of lines) {
    const k = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/)?.[1];
    if (k && k in changes) {
      done.add(k);
      if (changes[k]) out.push(`${k}=${changes[k]}`);
      continue;
    }
    out.push(line);
  }
  while (out.length && out.at(-1) === '') out.pop();
  for (const [k, v] of Object.entries(changes)) if (!done.has(k) && v) out.push(`${k}=${v}`);
  writeFileSync(file, out.join('\n') + '\n');
  try { chmodSync(file, 0o600); } catch { /* windows */ }
  try { chmodSync(file + '.bak', 0o600); } catch { /* no backup */ }
}
