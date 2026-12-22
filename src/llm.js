// OpenAI-compatible chat client. One protocol covers Ollama (/v1), llama.cpp server, vLLM,
// LM Studio, OpenRouter and OpenAI itself.
import cfg from './config.js';

const base = () => cfg.inference.baseUrl.replace(/\/+$/, '');

function headers() {
  const h = { 'Content-Type': 'application/json' };
  if (cfg.inference.apiKey) h.Authorization = `Bearer ${cfg.inference.apiKey}`;
  return h;
}

// Non-streaming call. Returns the assistant message ({ content, tool_calls }).
export async function complete(messages, { tools, temperature, model, maxTokens, timeoutMs } = {}) {
  const body = {
    model: model || cfg.inference.model,
    messages,
    temperature: temperature ?? cfg.inference.temperature,
    stream: false,
  };
  if (tools?.length) body.tools = tools;
  if (maxTokens) body.max_tokens = maxTokens;
  const res = await fetch(`${base()}/chat/completions`, {
    method: 'POST', headers: headers(), body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs || cfg.inference.timeoutMs),
  });
  if (!res.ok) { console.error(`[llm] ${res.status}: ${(await res.text()).slice(0, 500)}`); throw publicError(`The model server returned an error (${res.status})`); }
  const data = await res.json();
  const msg = data.choices?.[0]?.message;
  if (!msg) throw new Error('inference: response had no message');
  return { content: stripThinking(msg.content || ''), tool_calls: msg.tool_calls || [] };
}

// Streaming call. onToken(text) gets content as it arrives. Tool calls are assembled from the
// deltas and returned at the end, so the caller can run them and go round again.
export async function stream(messages, { tools, onToken, signal, model } = {}) {
  const body = {
    model: model || cfg.inference.model, messages, temperature: cfg.inference.temperature,
    stream: true, stream_options: { include_usage: true },   // final chunk reports token counts
  };
  if (tools?.length) body.tools = tools;
  const res = await fetch(`${base()}/chat/completions`, {
    method: 'POST', headers: headers(), body: JSON.stringify(body),
    signal: signal || AbortSignal.timeout(cfg.inference.timeoutMs),
  });
  if (!res.ok) { console.error(`[llm] ${res.status}: ${(await res.text()).slice(0, 500)}`); throw publicError(`The model server returned an error (${res.status})`); }

  const decoder = new TextDecoder();
  let buf = '', content = '', usage = null;
  const calls = [];
  const think = thinkFilter(onToken);
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') continue;
      let evt; try { evt = JSON.parse(payload); } catch { continue; }
      if (evt.usage) usage = evt.usage;
      const d = evt.choices?.[0]?.delta || {};
      if (d.content) { content += d.content; think.push(d.content); }
      for (const tc of d.tool_calls || []) {
        const i = tc.index ?? 0;
        calls[i] ||= { id: tc.id || `call_${i}`, type: 'function', function: { name: '', arguments: '' } };
        if (tc.id) calls[i].id = tc.id;
        if (tc.function?.name) calls[i].function.name += tc.function.name;
        if (tc.function?.arguments) calls[i].function.arguments += tc.function.arguments;
      }
    }
  }
  think.flush();
  return { content: stripThinking(content), tool_calls: calls.filter(Boolean), usage };
}

// Details of upstream failures go to the server log only; clients get a short message.
function publicError(msg) { const e = new Error(msg); e.public = true; return e; }

// Reasoning models put their thinking in <think>...</think>. It is not part of the answer.
export function stripThinking(text) {
  return String(text).replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^[\s\S]*?<\/think>/, '').trim();
}

// Streams tokens to the client but holds back anything inside <think>...</think>.
function thinkFilter(onToken) {
  let inThink = false, pending = '';
  return {
    push(t) {
      if (!onToken) return;
      pending += t;
      for (;;) {
        if (inThink) {
          const end = pending.indexOf('</think>');
          if (end < 0) { pending = pending.slice(-8); return; }
          pending = pending.slice(end + 8); inThink = false;
        } else {
          const start = pending.indexOf('<think>');
          if (start < 0) {
            const safe = pending.length - 7;              // keep a possible partial "<think>" tag
            if (safe > 0) { onToken(pending.slice(0, safe)); pending = pending.slice(safe); }
            return;
          }
          if (start > 0) onToken(pending.slice(0, start));
          pending = pending.slice(start + 7); inThink = true;
        }
      }
    },
    flush() { if (!inThink && pending && onToken) onToken(pending); pending = ''; },
  };
}
