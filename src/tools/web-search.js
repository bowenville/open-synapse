// Web search. Providers: "brave" (Brave Search API key) or "searxng" (your own SearXNG url).
import cfg from '../config.js';

const S = cfg.search;
export const searchEnabled = () => (S.provider === 'brave' && !!S.braveApiKey) || (S.provider === 'searxng' && !!S.searxngUrl);

export async function webSearch(query, count = 6) {
  query = String(query || '').trim();
  if (!query) return 'Empty query.';
  let results = [];
  if (S.provider === 'brave') {
    const res = await fetch(`https://api.search.brave.com/res/v1/web/search?${new URLSearchParams({ q: query, count: String(count) })}`, {
      headers: { Accept: 'application/json', 'X-Subscription-Token': S.braveApiKey },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`Brave Search ${res.status}`);
    results = ((await res.json()).web?.results || []).map(r => ({ title: r.title, url: r.url, snippet: r.description }));
  } else if (S.provider === 'searxng') {
    const res = await fetch(`${S.searxngUrl.replace(/\/+$/, '')}/search?${new URLSearchParams({ q: query, format: 'json' })}`, {
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`SearXNG ${res.status}`);
    results = ((await res.json()).results || []).slice(0, count).map(r => ({ title: r.title, url: r.url, snippet: r.content }));
  }
  if (!results.length) return `No results for "${query}".`;
  const strip = (s) => String(s || '').replace(/<[^>]+>/g, '');
  return results.map((r, i) => `${i + 1}. ${strip(r.title)}\n   ${r.url}\n   ${strip(r.snippet)}`).join('\n');
}
