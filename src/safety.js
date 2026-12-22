// Output safety shared by every reply and everything stored as memory.
const OWN = /^(\/api\/images\/[0-9a-f-]{36}|\/images\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.png)$/;

// ![alt](url) and [text](url) pointing anywhere but this server's own images become plain text
// (the address shown, not loadable or clickable), so a reply can't load or link a tracking URL.
export function neutraliseLinks(text) {
  return String(text || '')
    .replace(/!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?[^)]*\)/g, (m, alt, url) => (OWN.test(url) ? m : `[image not shown: ${host(url)}]`))
    .replace(/(^|[^!])\[([^\]]+)\]\(\s*<?([^)\s>]+)>?[^)]*\)/g, (m, pre, label, url) => (OWN.test(url) ? m : `${pre}${label} (${host(url)})`));
}
function host(url) { try { return new URL(url).host || 'link'; } catch { return 'link'; } }

// Terminal output: drop control characters and escape sequences (clipboard writes, title changes).
export function cleanForTerminal(s) {
  return String(s).replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[@-_]/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f\x9b]/g, '');
}
