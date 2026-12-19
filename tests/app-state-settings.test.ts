import { describe, expect, it } from 'vitest';
import { applyServerSettings } from '../src/lib/state.svelte';
import { app } from '../src/lib/state.svelte';

/**
 * Hydration-default coverage for the boolean settings toggles. The
 * default DIRECTION (absent key resolves to the seed) is the one
 * semantic nothing else catches - a flipped default reads as a
 * silently-inverted feature. Runs in the default node environment:
 * no theme keys are passed, so setTheme (the only DOM touchpoint in
 * applyServerSettings) is never invoked.
 */
describe('applyServerSettings boolean hydration defaults', () => {
  it('resolves an absent intuitionEnabled to the default-on seed', () => {
    applyServerSettings({});
    expect(app.intuitionEnabled).toBe(true);
  });

  it('keeps an explicit intuitionEnabled false', () => {
    applyServerSettings({ intuitionEnabled: false });
    expect(app.intuitionEnabled).toBe(false);
  });

  it('keeps an explicit intuitionEnabled true', () => {
    applyServerSettings({ intuitionEnabled: false });
    applyServerSettings({ intuitionEnabled: true });
    expect(app.intuitionEnabled).toBe(true);
  });

  it('re-seeds the toggles the seed covers when the blob is empty (bug fix: sign-out used to leave the prior account values)', () => {
    applyServerSettings({ clearWritingEnabled: true });
    applyServerSettings({ wikiRecordExtractionEnabled: false });
    applyServerSettings({});
    expect(app.clearWritingEnabled).toBe(false);
    expect(app.wikiRecordExtractionEnabled).toBe(true);
  });
});

describe('applyServerSettings speechVoiceUri hydration', () => {
  it('resolves an absent speechVoiceUri to undefined (browser default)', () => {
    applyServerSettings({ speechVoiceUri: 'voice.fred' });
    applyServerSettings({});
    expect(app.speechVoiceUri).toBeUndefined();
  });

  it('keeps a saved uri', () => {
    applyServerSettings({ speechVoiceUri: 'voice.fred' });
    expect(app.speechVoiceUri).toBe('voice.fred');
  });
});
