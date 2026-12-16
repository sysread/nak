import { describe, expect, it } from 'vitest';
import { intuitionTurnOptions } from '../src/lib/ui/intuition-send';

const MOOD = { band: 2, column: 'tentative' } as const;
const IDS = {
  intuitionModelId: 'fast-model',
  intuitionPerceptionModelId: 'perception-model',
} as const;

describe('intuitionTurnOptions', () => {
  it('passes everything through when intuition is on', () => {
    expect(
      intuitionTurnOptions({
        skipPrimingTurn: false,
        intuitionEnabled: true,
        ...IDS,
        mood: MOOD,
      })
    ).toEqual({
      intuitionModelId: 'fast-model',
      intuitionPerceptionModelId: 'perception-model',
      intuitionMood: MOOD,
    });
  });

  it('gates only the model ids when the setting is off - the mood keeps riding', () => {
    // B1 contract: the mood snapshot feeds context recall's trigger
    // and the pivot gate, so a toggle-off turn must preserve it.
    expect(
      intuitionTurnOptions({
        skipPrimingTurn: false,
        intuitionEnabled: false,
        ...IDS,
        mood: MOOD,
      })
    ).toEqual({
      intuitionModelId: undefined,
      intuitionPerceptionModelId: undefined,
      intuitionMood: MOOD,
    });
  });

  it('nulls the mood only on a skipPrimingTurn (refinement / quick send)', () => {
    expect(
      intuitionTurnOptions({
        skipPrimingTurn: true,
        intuitionEnabled: true,
        ...IDS,
        mood: MOOD,
      })
    ).toEqual({
      intuitionModelId: undefined,
      intuitionPerceptionModelId: undefined,
      intuitionMood: null,
    });
  });

  it('skipPrimingTurn dominates regardless of the setting', () => {
    expect(
      intuitionTurnOptions({
        skipPrimingTurn: true,
        intuitionEnabled: false,
        ...IDS,
        mood: null,
      })
    ).toEqual({
      intuitionModelId: undefined,
      intuitionPerceptionModelId: undefined,
      intuitionMood: null,
    });
  });

  it('preserves a null mood on a normal on-turn', () => {
    expect(
      intuitionTurnOptions({
        skipPrimingTurn: false,
        intuitionEnabled: true,
        ...IDS,
        mood: null,
      }).intuitionMood
    ).toBeNull();
  });
});
