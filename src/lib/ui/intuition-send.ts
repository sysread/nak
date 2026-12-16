/**
 * Per-turn intuition options for the chat loop - the pure decision
 * behind the send-path option assembly in Chat.svelte.
 *
 * Two independent facts drive the output and must NOT be folded into
 * one boolean: `skipPrimingTurn` (refinement / quick-send turns skip
 * the whole priming stage, so even the shared mood snapshot is nulled)
 * and `intuitionEnabled` (the user's settings toggle - it gates the
 * intuition PIPELINE only, never the mood input, which also feeds
 * context recall's trigger and the pivot gate server-side).
 *
 * Omitting the model ids is the intuition feature's documented
 * off-switch (`ChatLoopOptions.intuitionModelId`: "Omitted / undefined
 * disables the intuition feature entirely on this turn") - the server
 * skips the pipeline, the cached-payload splice, and the fallback
 * pulse when the ids are absent.
 */
export interface IntuitionMoodSnapshot {
  band: number;
  column: 'confident' | 'tentative';
}

export interface IntuitionTurnOptions {
  intuitionModelId: string | undefined;
  intuitionPerceptionModelId: string | undefined;
  intuitionMood: IntuitionMoodSnapshot | null;
}

export function intuitionTurnOptions(input: {
  skipPrimingTurn: boolean;
  intuitionEnabled: boolean;
  intuitionModelId: string;
  intuitionPerceptionModelId: string;
  mood: IntuitionMoodSnapshot | null;
}): IntuitionTurnOptions {
  const pipelineOff = input.skipPrimingTurn || !input.intuitionEnabled;
  return {
    intuitionModelId: pipelineOff ? undefined : input.intuitionModelId,
    intuitionPerceptionModelId: pipelineOff
      ? undefined
      : input.intuitionPerceptionModelId,
    intuitionMood: input.skipPrimingTurn ? null : input.mood,
  };
}
