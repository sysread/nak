// feedback (function-side combination tool) - the THIN dispatcher.
//
// The op implementations live in feedback-ops.ts (shared with the
// /feedback route so the admin UI and the chat tool run one
// b-strict implementation). This file is the chat surface only:
// the ToolDef + its registration. The wire schema's header
// (src/lib/tools/feedback.schema.ts) carries the tool's surface
// rationale and the capture-trigger teaching; the ops module's
// header carries the authority + gate contracts.

import { registerTool, type ToolContext, type ToolDef } from '../performToolCall.ts';
import { dispatchFeedbackOp } from './feedback-ops.ts';

export const feedbackTool: ToolDef = {
  name: 'feedback',
  async execute(args: Record<string, unknown>, ctx: ToolContext) {
    // The chat tool's writer identity is always 'nak' (the model).
    return dispatchFeedbackOp(args, ctx, { author: 'nak' });
  },
};

registerTool(feedbackTool);
