// Translation with the chat model. Spoken translations use voice.languages (a voice per language).
import cfg from './config.js';
import { complete } from './llm.js';
import { ttsEnabled, speak } from './voice.js';

const NAMES = {
  en: 'English', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', pt: 'Portuguese', nl: 'Dutch',
  pl: 'Polish', ru: 'Russian', uk: 'Ukrainian', ar: 'Arabic', he: 'Hebrew', hi: 'Hindi', ja: 'Japanese',
  ko: 'Korean', zh: 'Chinese', vi: 'Vietnamese', th: 'Thai', tr: 'Turkish', el: 'Greek', sv: 'Swedish',
  no: 'Norwegian', da: 'Danish', fi: 'Finnish', id: 'Indonesian', tl: 'Tagalog', sw: 'Swahili',
};
export const langName = (c) => NAMES[String(c || '').toLowerCase()] || String(c || '');
const voiceFor = (lang) => cfg.voice.languages?.[String(lang || '').toLowerCase()] || null;
export const canSpeak = (lang) => ttsEnabled() && !!voiceFor(lang);
export const speakableLanguages = () => (ttsEnabled() ? Object.keys(cfg.voice.languages || {}) : [])
  .map(code => ({ code, name: langName(code) }));

export async function translate(text, target) {
  const src = String(text || '').trim().slice(0, 4000);
  if (!src) throw Object.assign(new Error('text is required'), { status: 400 });
  const lang = String(target || 'en').toLowerCase().slice(0, 12);
  const t0 = Date.now();
  // Blunt on purpose: a chatty model answering the sentence instead of translating it is the failure mode.
  const out = await complete([
    { role: 'system', content: `You are a translator. Translate the user's text into ${langName(lang)}. Output ONLY the translation: no notes, no quotes, no answer to the text.` },
    { role: 'user', content: src },
  ], { temperature: 0.2, maxTokens: Math.min(4000, src.length * 4 + 200), timeoutMs: 60000 });
  const translation = String(out.content || '').trim().replace(/^["“”']+|["“”']+$/g, '');
  if (!translation) throw Object.assign(new Error('The model returned no translation'), { status: 502 });
  return { translation, target: lang, target_name: langName(lang), ms: Date.now() - t0, speakable: canSpeak(lang) };
}

export async function speakTranslation(text, lang, { slow = false } = {}) {
  if (!canSpeak(lang)) throw Object.assign(new Error(`${langName(lang)} can be translated but not spoken here`), { status: 422 });
  return speak(text, { voice: voiceFor(lang), speed: slow ? 0.7 : 1 });
}
