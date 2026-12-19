/**
 * UI-behavior primitives for the read-aloud (text-to-speech) feature:
 * the "read this reply aloud" button on assistant messages and the
 * voice-selection setting behind it. Everything here rides the Web
 * Speech API (`window.speechSynthesis`) - purely client-side, no
 * backend, no edge-function change. Venice exposes no TTS surface at
 * all (its catalog is text/image/inpaint only), so the browser's own
 * voices are the whole feature.
 *
 * Browser-API quirks this module owns, named by observable behavior:
 *
 *   - The voice list populates ASYNCHRONOUSLY on Chromium and Safari:
 *     `getVoices()` returns [] right after load, and the engine fires
 *     `voiceschanged` when the real list arrives (Safari only starts
 *     that population after a first `getVoices()` call). Surfaces
 *     must re-read on the event, not just once at startup.
 *   - The engine is page-global and speaks one utterance at a time.
 *     A second `speak()` would QUEUE behind the first read rather
 *     than replace it, so the speak path cancels first - and fires
 *     the interrupted signal so the preempted button drops its
 *     toggle state (the spec fires no end event for a canceled
 *     utterance, so the button would otherwise stick on "stop").
 *
 * Known engine limits, deliberately NOT worked around (no chunking in
 * the MVP): some engines cut off a long utterance at a length or time
 * ceiling (Chromium has historically truncated multi-minute reads), so
 * a very long reply may stop early. The user can always press stop and
 * read the rest themselves.
 *
 * Tested in the node environment: `synth()` reads `window`
 * defensively so the tests stub the API surface with vi.stubGlobal
 * (no jsdom registration, no real audio).
 */

export interface SpeechVoiceOption {
  /** Persistent identifier: SpeechSynthesisVoice.voiceURI. */
  uri: string;
  /** Human label, e.g. "Samantha". */
  name: string;
  /** BCP-47 tag, e.g. "en-US". Empty only on the not-on-this-device fallback row. */
  lang: string;
}

/**
 * The engine, or null when this browser has no speechSynthesis. The
 * `typeof window` guard keeps the node test environment (and any
 * future SSR pass) at a clean false instead of a ReferenceError.
 */
function synth(): SpeechSynthesis | null {
  if (typeof window === 'undefined') return null;
  return 'speechSynthesis' in window ? window.speechSynthesis : null;
}

/**
 * Feature gate for every read-aloud surface, same posture as the
 * other optional browser surfaces: gate on API presence and render
 * nothing when absent.
 */
export function isSpeechSupported(): boolean {
  return synth() !== null;
}

/**
 * The OS voice list as plain option rows. Dedupes by voiceURI (a few
 * platforms expose the same voice through more than one engine entry)
 * and drops malformed rows (empty uri or name) rather than letting
 * them render as dead options.
 */
export function listVoices(): readonly SpeechVoiceOption[] {
  const s = synth();
  if (!s) return [];
  const out: SpeechVoiceOption[] = [];
  const seen = new Set<string>();
  for (const v of s.getVoices()) {
    if (!v || typeof v.voiceURI !== 'string' || v.voiceURI.length === 0) continue;
    if (typeof v.name !== 'string' || v.name.length === 0) continue;
    if (seen.has(v.voiceURI)) continue;
    seen.add(v.voiceURI);
    out.push({
      uri: v.voiceURI,
      name: v.name,
      lang: typeof v.lang === 'string' ? v.lang : '',
    });
  }
  return out;
}

/**
 * Listen for the engine's voiceschanged event - the async voice-list
 * population announced above. Returns an unsubscribe function; on an
 * unsupported browser the subscription (and its unsubscribe) are
 * no-ops.
 */
export function subscribeVoicesChanged(cb: () => void): () => void {
  const s = synth();
  if (!s) return () => {};
  const handler = () => cb();
  s.addEventListener('voiceschanged', handler);
  return () => s.removeEventListener('voiceschanged', handler);
}

/**
 * The saved-voice resolution rule: exact uri match, or null meaning
 * "speak with the engine's default voice". Null is a routine answer,
 * not an error - it covers "never picked a voice" and "the picked
 * voice isn't installed on this device" alike. Both degrade to the
 * default rather than failing the read.
 */
export function pickVoice(
  voices: readonly SpeechVoiceOption[],
  savedUri: string | null | undefined
): SpeechVoiceOption | null {
  if (!savedUri) return null;
  return voices.find((v) => v.uri === savedUri) ?? null;
}

/**
 * The picker's option list. When the saved voice isn't available on
 * this device (picked on another machine, or the OS dropped it), a
 * placeholder option keeps the saved selection visible instead of the
 * select silently reading as "Browser default" while the stored value
 * still says otherwise.
 */
export function pickerOptionsWithFallback(
  voices: readonly SpeechVoiceOption[],
  savedUri: string | null | undefined
): readonly SpeechVoiceOption[] {
  if (savedUri && !voices.some((v) => v.uri === savedUri)) {
    return [{ uri: savedUri, name: 'Saved voice (not on this device)', lang: '' }, ...voices];
  }
  return voices;
}

/** Select-row label: "Name (lang)". The fallback row carries no lang. */
export function voiceOptionLabel(v: SpeechVoiceOption): string {
  return v.lang ? `${v.name} (${v.lang})` : v.name;
}

/** Interrupted-speech listeners - see onSpeechInterrupted. */
const interruptedListeners = new Set<() => void>();

/**
 * Register a callback fired whenever active speech is interrupted:
 * by cancelSpeech (a stop click) or by a newer speakText preempting
 * the running utterance. The read-aloud button uses this to drop its
 * toggle state when its utterance dies without an end event.
 * Returns the unsubscribe function.
 */
export function onSpeechInterrupted(cb: () => void): () => void {
  interruptedListeners.add(cb);
  return () => {
    interruptedListeners.delete(cb);
  };
}

/** Cancel any in-flight utterance and fire the interrupted signal when
 * something was actually speaking. */
function stopActiveSpeech(s: SpeechSynthesis): void {
  const wasSpeaking = s.speaking;
  s.cancel();
  if (wasSpeaking) {
    for (const cb of interruptedListeners) cb();
  }
}

/** The raw engine voice object for a saved uri, or undefined for the
 * engine default. speakText needs the REAL voice object (the engine
 * reads lang/rate off it) - the coerced option rows are for UI matching. */
function findRawVoice(
  s: SpeechSynthesis,
  voiceUri: string | null | undefined
): SpeechSynthesisVoice | undefined {
  if (!voiceUri) return undefined;
  return s.getVoices().find((v) => v.voiceURI === voiceUri) ?? undefined;
}

/**
 * Speak `text` (assistant markdown - run through speakableText first)
 * with the device voice matching `voiceUri`, or the engine default
 * when null/unknown. Returns true when a read started; false when it
 * couldn't (no engine, or the text strips to nothing). Handlers fire
 * from the utterance's own end/error events.
 */
export function speakText(
  text: string,
  voiceUri: string | null | undefined,
  handlers: { onDone?: () => void; onError?: () => void } = {}
): boolean {
  const s = synth();
  const body = speakableText(text);
  if (!s || body.length === 0) return false;
  // Preempt any running read (the queue-instead-of-replace quirk
  // above); listeners reset the preempted button's toggle state.
  stopActiveSpeech(s);
  const utterance = new SpeechSynthesisUtterance(body);
  const voice = findRawVoice(s, voiceUri);
  if (voice) utterance.voice = voice;
  if (handlers.onDone) utterance.onend = () => handlers.onDone?.();
  if (handlers.onError) utterance.onerror = () => handlers.onError?.();
  s.speak(utterance);
  return true;
}

/** Stop the current read, if any. Safe on unsupported browsers and
 * when nothing is speaking. */
export function cancelSpeech(): void {
  const s = synth();
  if (s) stopActiveSpeech(s);
}

/**
 * Reduce assistant markdown to something pleasant to HEAR: syntax
 * markers that look fine on screen are noise when read aloud.
 * Display-side only - message storage is untouched.
 */
export function speakableText(markdown: string): string {
  if (!markdown) return '';
  let out = markdown;
  // Fenced code blocks first, before the inline passes can mangle
  // their contents: reading source code aloud is noise, so the block
  // drops entirely (to a line break, so surrounding paragraphs stay
  // separate).
  out = out.replace(/```[\s\S]*?```/g, '\n');
  // Images keep their alt text; links keep the visible label and drop
  // the URL (a raw URL heard aloud is pure noise).
  out = out.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  out = out.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  // Citation superscripts (^1^, ^2,3^) - the same shape the markdown
  // extension emits and assistant-body.ts detects. The number carries
  // nothing when heard.
  out = out.replace(/\^\d+(?:\s*,\s*\d+)*\^/g, ' ');
  // Heading markers, bold/italic/strikethrough, inline code,
  // blockquote and list markers: strip the syntax, keep the words.
  out = out.replace(/^#{1,6}\s+/gm, '');
  out = out.replace(/\*\*([^*]+)\*\*/g, '$1');
  out = out.replace(/\*([^*]+)\*/g, '$1');
  out = out.replace(/__([^_]+)__/g, '$1');
  out = out.replace(/~~([^~]+)~~/g, '$1');
  out = out.replace(/`([^`]+)`/g, '$1');
  out = out.replace(/^>\s?/gm, '');
  out = out.replace(/^\s*[-*+]\s+/gm, '');
  out = out.replace(/^\s*\d+\.\s+/gm, '');
  // Blank the lines the removals left holding only spaces, then
  // collapse the leftovers into breath-length lines.
  out = out.replace(/^[ \t]+$/gm, '');
  out = out.replace(/[ \t]+/g, ' ');
  out = out.replace(/\n{2,}/g, '\n');
  return out.trim();
}
