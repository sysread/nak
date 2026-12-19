/**
 * Unit coverage for the read-aloud (text-to-speech) UI primitives in
 * src/lib/ui/speech.ts. Runs in the default node environment: the
 * browser surfaces (window.speechSynthesis, SpeechSynthesisUtterance)
 * are stubbed per-test with vi.stubGlobal, so no jsdom registration
 * is needed and no real audio engine is ever touched.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cancelSpeech,
  isSpeechSupported,
  listVoices,
  onSpeechInterrupted,
  pickerOptionsWithFallback,
  pickVoice,
  speakText,
  speakableText,
  subscribeVoicesChanged,
  voiceOptionLabel,
  type SpeechVoiceOption,
} from '../src/lib/ui/speech';

/** Stand-in for SpeechSynthesisUtterance: records the spoken text and
 * the voice assignment, and carries the event handlers the module wires. */
class MockUtterance {
  text: string;
  voice: unknown = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(text: string) {
    this.text = text;
  }
}

/** Minimal SpeechSynthesis double: records speak/cancel calls and can
 * fire the voiceschanged event at its captured listeners. */
function makeSynth(voices: SpeechSynthesisVoice[] = []) {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const synth = {
    speaking: false,
    getVoices: () => voices,
    cancel: vi.fn(() => {
      synth.speaking = false;
    }),
    speak: vi.fn(),
    addEventListener: vi.fn((type: string, cb: (event: unknown) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    }),
    removeEventListener: vi.fn((type: string, cb: (event: unknown) => void) => {
      listeners.get(type)?.delete(cb);
    }),
    fire(type: string): void {
      listeners.get(type)?.forEach((cb) => cb({ type }));
    },
  };
  return synth;
}

function makeVoice(voiceURI: string, name = voiceURI, lang = 'en-US') {
  return { voiceURI, name, lang, default: false, localService: true } as unknown as SpeechSynthesisVoice;
}

/** Point the module at a fake browser. Pass null for a browser without
 * the speechSynthesis property; pass undefined to leave window unset
 * entirely (the node default). */
function stubBrowser(synth: ReturnType<typeof makeSynth> | null | undefined): void {
  vi.stubGlobal('SpeechSynthesisUtterance', MockUtterance);
  if (synth !== undefined) {
    vi.stubGlobal('window', synth ? { speechSynthesis: synth } : {});
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('isSpeechSupported', () => {
  it('is true when window exposes speechSynthesis', () => {
    stubBrowser(makeSynth());
    expect(isSpeechSupported()).toBe(true);
  });

  it('is false when the browser lacks the API', () => {
    stubBrowser(null);
    expect(isSpeechSupported()).toBe(false);
  });

  it('is false when window itself is undefined (node / SSR)', () => {
    // No stub at all: running under plain node.
    expect(isSpeechSupported()).toBe(false);
  });
});

describe('listVoices', () => {
  it('returns an empty list on an unsupported browser', () => {
    stubBrowser(null);
    expect(listVoices()).toEqual([]);
  });

  it('coerces the raw engine voices to option rows', () => {
    stubBrowser(makeSynth([makeVoice('voice.fred', 'Fred'), makeVoice('voice.sam', 'Samantha', 'en-GB')]));
    expect(listVoices()).toEqual([
      { uri: 'voice.fred', name: 'Fred', lang: 'en-US' },
      { uri: 'voice.sam', name: 'Samantha', lang: 'en-GB' },
    ]);
  });

  it('dedupes by voiceURI, keeping the first entry', () => {
    stubBrowser(makeSynth([makeVoice('voice.fred', 'Fred'), makeVoice('voice.fred', 'Fred again')]));
    const voices = listVoices();
    expect(voices).toHaveLength(1);
    expect(voices[0].name).toBe('Fred');
  });

  it('drops malformed entries (missing uri or name)', () => {
    stubBrowser(
      makeSynth([
        { voiceURI: '', name: 'No uri', lang: 'en' } as unknown as SpeechSynthesisVoice,
        { voiceURI: 'v2', name: '', lang: 'en' } as unknown as SpeechSynthesisVoice,
        makeVoice('voice.ok', 'Ok'),
      ])
    );
    expect(listVoices()).toEqual([{ uri: 'voice.ok', name: 'Ok', lang: 'en-US' }]);
  });
});

describe('subscribeVoicesChanged', () => {
  it('is a no-op unsubscribe on an unsupported browser', () => {
    stubBrowser(null);
    const unsub = subscribeVoicesChanged(() => {
      throw new Error('should never fire');
    });
    expect(() => unsub()).not.toThrow();
  });

  it('fires the callback when the engine announces voiceschanged', () => {
    const synth = makeSynth();
    stubBrowser(synth);
    let fired = 0;
    subscribeVoicesChanged(() => {
      fired += 1;
    });
    synth.fire('voiceschanged');
    expect(fired).toBe(1);
  });

  it('stops firing after the unsubscribe', () => {
    const synth = makeSynth();
    stubBrowser(synth);
    let fired = 0;
    const unsub = subscribeVoicesChanged(() => {
      fired += 1;
    });
    synth.fire('voiceschanged');
    unsub();
    synth.fire('voiceschanged');
    expect(fired).toBe(1);
  });
});

describe('pickVoice', () => {
  const voices: SpeechVoiceOption[] = [
    { uri: 'voice.fred', name: 'Fred', lang: 'en-US' },
    { uri: 'voice.sam', name: 'Samantha', lang: 'en-GB' },
  ];

  it('returns null for an absent saved uri (engine default)', () => {
    expect(pickVoice(voices, undefined)).toBeNull();
    expect(pickVoice(voices, null)).toBeNull();
    expect(pickVoice(voices, '')).toBeNull();
  });

  it('matches the saved uri exactly', () => {
    expect(pickVoice(voices, 'voice.sam')).toEqual(voices[1]);
  });

  it('returns null when the saved voice is not in the list (picked elsewhere)', () => {
    expect(pickVoice(voices, 'voice.gone')).toBeNull();
  });
});

describe('pickerOptionsWithFallback', () => {
  const voices: SpeechVoiceOption[] = [{ uri: 'voice.fred', name: 'Fred', lang: 'en-US' }];

  it('passes the list through when nothing is saved', () => {
    expect(pickerOptionsWithFallback(voices, undefined)).toBe(voices);
  });

  it('passes the list through when the saved voice is present', () => {
    expect(pickerOptionsWithFallback(voices, 'voice.fred')).toBe(voices);
  });

  it('prepends a placeholder when the saved voice is missing on this device', () => {
    const options = pickerOptionsWithFallback(voices, 'voice.elsewhere');
    expect(options).toHaveLength(2);
    expect(options[0]).toEqual({
      uri: 'voice.elsewhere',
      name: 'Saved voice (not on this device)',
      lang: '',
    });
  });
});

describe('voiceOptionLabel', () => {
  it('appends the language tag when present', () => {
    expect(voiceOptionLabel({ uri: 'u', name: 'Fred', lang: 'en-US' })).toBe('Fred (en-US)');
  });

  it('omits the language tag when absent (the fallback row)', () => {
    expect(voiceOptionLabel({ uri: 'u', name: 'Saved voice (not on this device)', lang: '' })).toBe(
      'Saved voice (not on this device)'
    );
  });
});

describe('speakText', () => {
  it('refuses on an unsupported browser and never constructs an utterance', () => {
    stubBrowser(null);
    expect(speakText('hello', undefined)).toBe(false);
  });

  it('refuses empty content', () => {
    const synth = makeSynth();
    stubBrowser(synth);
    expect(speakText('', undefined)).toBe(false);
    expect(synth.speak).not.toHaveBeenCalled();
  });

  it('refuses content that strips to nothing (a reply that is only a code fence)', () => {
    const synth = makeSynth();
    stubBrowser(synth);
    expect(speakText('```\nconst x = 1;\n```', undefined)).toBe(false);
    expect(synth.speak).not.toHaveBeenCalled();
  });

  it('cancels any active speech, then speaks the stripped text', () => {
    const synth = makeSynth();
    stubBrowser(synth);
    const ok = speakText('Hello **world**', undefined);
    expect(ok).toBe(true);
    expect(synth.cancel).toHaveBeenCalledTimes(1);
    expect(synth.speak).toHaveBeenCalledTimes(1);
    const utterance = synth.speak.mock.calls[0][0] as MockUtterance;
    expect(utterance.text).toBe('Hello world');
  });

  it('assigns the raw engine voice matching the saved uri', () => {
    const fred = makeVoice('voice.fred', 'Fred');
    const synth = makeSynth([fred]);
    stubBrowser(synth);
    speakText('hello', 'voice.fred');
    const utterance = synth.speak.mock.calls[0][0] as MockUtterance;
    expect(utterance.voice).toBe(fred);
  });

  it('leaves the voice unset when the saved uri resolves to nothing', () => {
    const synth = makeSynth([makeVoice('voice.fred', 'Fred')]);
    stubBrowser(synth);
    speakText('hello', 'voice.gone');
    const utterance = synth.speak.mock.calls[0][0] as MockUtterance;
    expect(utterance.voice).toBeNull();
  });

  it('wires onDone to the utterance end event', () => {
    const synth = makeSynth();
    stubBrowser(synth);
    let done = 0;
    speakText('hello', undefined, { onDone: () => (done += 1) });
    const utterance = synth.speak.mock.calls[0][0] as MockUtterance;
    utterance.onend?.();
    expect(done).toBe(1);
  });

  it('wires onError to the utterance error event', () => {
    const synth = makeSynth();
    stubBrowser(synth);
    let failed = 0;
    speakText('hello', undefined, { onError: () => (failed += 1) });
    const utterance = synth.speak.mock.calls[0][0] as MockUtterance;
    utterance.onerror?.();
    expect(failed).toBe(1);
  });

  it('notifies interrupted listeners when it preempts active speech', () => {
    const synth = makeSynth();
    synth.speaking = true;
    stubBrowser(synth);
    let interrupted = 0;
    onSpeechInterrupted(() => (interrupted += 1));
    speakText('hello', undefined);
    expect(interrupted).toBe(1);
  });

  it('does not notify interrupted listeners when nothing was speaking', () => {
    const synth = makeSynth();
    stubBrowser(synth);
    let interrupted = 0;
    onSpeechInterrupted(() => (interrupted += 1));
    speakText('hello', undefined);
    expect(interrupted).toBe(0);
  });
});

describe('cancelSpeech', () => {
  it('cancels the engine and notifies listeners when speech was active', () => {
    const synth = makeSynth();
    synth.speaking = true;
    stubBrowser(synth);
    let interrupted = 0;
    onSpeechInterrupted(() => (interrupted += 1));
    cancelSpeech();
    expect(synth.cancel).toHaveBeenCalledTimes(1);
    expect(interrupted).toBe(1);
  });

  it('cancels without notifying when nothing was speaking', () => {
    const synth = makeSynth();
    stubBrowser(synth);
    let interrupted = 0;
    onSpeechInterrupted(() => (interrupted += 1));
    cancelSpeech();
    expect(synth.cancel).toHaveBeenCalledTimes(1);
    expect(interrupted).toBe(0);
  });

  it('is a safe no-op on an unsupported browser', () => {
    stubBrowser(null);
    expect(() => cancelSpeech()).not.toThrow();
  });
});

describe('onSpeechInterrupted unsubscribe', () => {
  it('stops the callback after unsubscribing', () => {
    stubBrowser(makeSynth());
    let interrupted = 0;
    const unsub = onSpeechInterrupted(() => (interrupted += 1));
    unsub();
    // Trigger an interruption the only way a test can: cancel with the
    // engine reporting active speech.
    const synth = makeSynth();
    synth.speaking = true;
    vi.stubGlobal('window', { speechSynthesis: synth });
    cancelSpeech();
    expect(interrupted).toBe(0);
  });
});

describe('speakableText', () => {
  it('returns empty for empty input', () => {
    expect(speakableText('')).toBe('');
  });

  it('drops fenced code blocks entirely (source code is noise when heard)', () => {
    expect(speakableText('Before:\n```js\nconst x = 1;\n```\nAfter')).toBe('Before:\nAfter');  });

  it('keeps inline code contents but drops the backticks', () => {
    expect(speakableText('Run `mise run check` now')).toBe('Run mise run check now');
  });

  it('replaces links with their visible text and images with their alt', () => {
    expect(speakableText('See [the docs](https://example.com) and ![a cat](cat.png)')).toBe(
      'See the docs and a cat'
    );
  });

  it('drops citation superscripts', () => {
    expect(speakableText('Claims ^1^ and ^2,3^ hold.')).toBe('Claims and hold.');
  });

  it('strips heading, bold, italic, strikethrough, blockquote and list markers', () => {
    const md = '## Heading\n\n**bold** *ital* ~~gone~~\n> quoted\n- item one\n1. step one';
    expect(speakableText(md)).toBe('Heading\nbold ital gone\nquoted\nitem one\nstep one');
  });

  it('collapses runs of whitespace', () => {
    expect(speakableText('a\n\n\n\nb\t  c   d')).toBe('a\nb c d');
  });
});
