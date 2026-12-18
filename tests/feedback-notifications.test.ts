/**
 * Coverage for the notify-ingest router (src/lib/ui/notify-route.ts)
 * and the feedback notification shaper (feedback-notifications.ts):
 * the refined design's handler rule - the router HONORS the
 * emit-site's notify flag blindly (a non-flagged entry never
 * notifies, whatever its payload), and a flagged entry always lands
 * on a surface (unknown payloads fall back to the generic surface,
 * never dropped). Plain vitest, node env - pure functions, no mount.
 */
import { describe, expect, it } from 'vitest';
import { routeNotifyEntry } from '../src/lib/ui/notify-route';
import { feedbackNotificationFromEvent } from '../src/lib/ui/feedback-notifications';
import { FEEDBACK_LOG_SOURCE } from '$shared/feedback-log';
import type { SerializableLogEntry } from '$shared/log-wire';

const REPORT = 'a1b2c3d4-0000-0000-0000-000000000000';

function entry(
  details: SerializableLogEntry['details'],
  opts: { notify?: true; source?: string; message?: string } = {},
): SerializableLogEntry {
  return {
    timestamp: Date.now(),
    level: 'info',
    source: opts.source ?? FEEDBACK_LOG_SOURCE,
    message: opts.message ?? 'test entry',
    details,
    ...(opts.notify ? { notify: true } : {}),
  };
}

const CTX = {
  activeThreadId: 't-active',
  navigate: () => {},
};

describe('routeNotifyEntry: the flag is the decision', () => {
  it('routes a flagged status change to the feedback surface', () => {
    const route = routeNotifyEntry(
      entry(
        [
          {
            kind: 'json',
            value: {
              event: 'status_change',
              report_id: REPORT,
              from_status: 'open',
              to_status: 'in_progress',
              note: 'desk picked it up',
              actor: 'desk',
            },
          },
        ],
        { notify: true },
      ),
      CTX,
    );
    expect(route?.surface).toBe('feedback');
    if (route?.surface === 'feedback') {
      expect(route.args.reportId).toBe(REPORT);
      expect(route.args.tag).toBe(`feedback:${REPORT}`);
      expect(route.args.heading).toBe('Feedback report updated');
      expect(route.args.body).toBe('Status: open -> in_progress');
    }
  });

  it('routes a flagged desk reply to the feedback surface', () => {
    const route = routeNotifyEntry(
      entry(
        [
          {
            kind: 'json',
            value: { event: 'reply', report_id: REPORT, author: 'desk', body: 'confirmed fixed' },
          },
        ],
        { notify: true },
      ),
      CTX,
    );
    expect(route?.surface).toBe('feedback');
    if (route?.surface === 'feedback') {
      expect(route.args.heading).toBe('Desk replied on your report');
      expect(route.args.body).toBe('confirmed fixed');
    }
  });

  it('NEVER routes an unflagged entry, whatever the payload says', () => {
    // The self-skip now lives at the emit site (isNotifyWorthy), but
    // this is the load-bearing half of the contract: the handler
    // never re-classifies. An unflagged feedback reply event - the
    // exact shape a self-reply emits - stays silent.
    for (const notify of [undefined, false]) {
      const route = routeNotifyEntry(
        entry(
          [
            {
              kind: 'json',
              value: { event: 'reply', report_id: REPORT, author: 'desk', body: 'x' },
            },
          ],
          { notify: notify as true | undefined },
        ),
        CTX,
      );
      expect(route).toBeNull();
    }
  });

  it('routes a flagged turn_complete to the turn surface with isActive + navigation', () => {
    const navigated: string[] = [];
    const route = routeNotifyEntry(
      entry(
        [{ kind: 'json', value: { event: 'turn_complete', thread_id: 't-2', title: 'Recipe ideas' } }],
        { notify: true, source: 'chat' },
      ),
      { activeThreadId: 't-active', navigate: (id) => navigated.push(id) },
    );
    expect(route?.surface).toBe('turnComplete');
    if (route?.surface === 'turnComplete') {
      expect(route.args.threadId).toBe('t-2');
      expect(route.args.title).toBe('Recipe ideas');
      expect(route.args.isActive).toBe(false);
      route.args.onClick('t-2');
      expect(navigated).toEqual(['t-2']);
    }
    // The active-thread case computes true.
    const active = routeNotifyEntry(
      entry(
        [{ kind: 'json', value: { event: 'turn_complete', thread_id: 't-active', title: '' } }],
        { notify: true, source: 'chat' },
      ),
      CTX,
    );
    expect(active?.surface).toBe('turnComplete');
    if (active?.surface === 'turnComplete') expect(active.args.isActive).toBe(true);
  });

  it('routes a flagged turn_error to the failure surface', () => {
    const route = routeNotifyEntry(
      entry(
        [{ kind: 'json', value: { event: 'turn_error', thread_id: 't-2', title: '' } }],
        { notify: true, source: 'chat' },
      ),
      CTX,
    );
    expect(route?.surface).toBe('turnFailed');
  });

  it('a flagged entry with an unknown payload falls back to generic - never dropped', () => {
    for (const details of [
      [{ kind: 'json' as const, value: { event: 'something_new', report_id: REPORT } }],
      [{ kind: 'json' as const, value: { report_id: REPORT } }],
      [{ kind: 'string' as const, value: 'no event here' }],
      [],
    ]) {
      const route = routeNotifyEntry(entry(details, { notify: true, message: 'mystery event' }), CTX);
      expect(route?.surface).toBe('generic');
      if (route?.surface === 'generic') {
        expect(route.args.body).toBe('mystery event');
      }
    }
  });
});

describe('feedback shaper', () => {
  it('returns null for a payload it cannot render (the generic fallback owns it)', () => {
    expect(
      feedbackNotificationFromEvent({ event: 'created', report_id: REPORT } as never),
    ).toBeNull();
  });

  it('truncates a long reply body to the banner cap', () => {
    const shaped = feedbackNotificationFromEvent({
      event: 'reply',
      report_id: REPORT,
      author: 'desk',
      body: 'x'.repeat(200),
    });
    expect(shaped?.body.length).toBeLessThanOrEqual(120);
    expect(shaped?.body.endsWith('...')).toBe(true);
  });
});
