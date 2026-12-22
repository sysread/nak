/**
 * Coverage for the desk-liveness read the Feedback drawer's
 * indicator is built on: the settings slice's
 * getFeedbackDeskLastSeen (app_config.feedback_desk_last_seen) and
 * the SupabaseService facade's delegation to it. The verdict logic
 * itself is deskLiveness's, covered in tests/feedback-ui.test.ts;
 * here the contract is the read - the right table/column, the
 * degrade-to-absent error posture, and the passthrough.
 */
import { describe, it, expect, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getFeedbackDeskLastSeen } from '../src/lib/supabase/settings';
import { SupabaseService } from '../src/lib/supabase';

// Minimal stub of the PostgREST builder chain the slice walks:
// from().select().eq().maybeSingle(). The select argument is captured
// so the column pin can assert the venice_api_key never rides along.
function makeClient(
  result: { data: unknown; error: unknown },
  captured: { select?: string } = {}
): SupabaseClient {
  const builder: Record<string, unknown> = {};
  builder.select = (cols: string) => {
    captured.select = cols;
    return builder;
  };
  builder.eq = () => builder;
  builder.maybeSingle = () => Promise.resolve(result);
  return {
    from: vi.fn(() => builder),
  } as unknown as SupabaseClient;
}

const STAMP = '2026-12-22T10:00:00+00:00';

describe('getFeedbackDeskLastSeen (settings slice)', () => {
  it('reads the heartbeat column from app_config and returns it', async () => {
    const captured: { select?: string } = {};
    const client = makeClient(
      { data: { feedback_desk_last_seen: STAMP }, error: null },
      captured
    );
    expect(await getFeedbackDeskLastSeen(client)).toBe(STAMP);
    expect(captured.select).toBe('feedback_desk_last_seen');
  });

  it('degrades a read error to null (absence, never a fake live time)', async () => {
    const client = makeClient({ data: null, error: { message: 'boom' } });
    expect(await getFeedbackDeskLastSeen(client)).toBeNull();
  });

  it('degrades a missing row to null', async () => {
    const client = makeClient({ data: null, error: null });
    expect(await getFeedbackDeskLastSeen(client)).toBeNull();
  });

  it('degrades a non-string or empty stamp to null', async () => {
    for (const value of [42, {}, null, '']) {
      const client = makeClient({ data: { feedback_desk_last_seen: value }, error: null });
      expect(await getFeedbackDeskLastSeen(client)).toBeNull();
    }
  });
});

describe('SupabaseService.getFeedbackDeskLastSeen (facade passthrough)', () => {
  it('delegates to the slice with the injected client', async () => {
    const captured: { select?: string } = {};
    const client = makeClient(
      { data: { feedback_desk_last_seen: STAMP }, error: null },
      captured
    );
    const svc = new SupabaseService(
      { supabaseUrl: 'http://example.test', supabasePublishableKey: 'anon' },
      { client }
    );
    expect(await svc.getFeedbackDeskLastSeen()).toBe(STAMP);
    expect(captured.select).toBe('feedback_desk_last_seen');
  });
});
