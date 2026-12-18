/**
 * Unit coverage for `appendFromEdge` - the browser ingress that feeds
 * edge-function log broadcasts into the shared Logs drawer ring buffer.
 * The edge logger (supabase/functions/_shared/edge-log.ts) publishes a
 * SerializableLogEntry over Realtime; SupabaseService.subscribeToUserLogs
 * hands the payload here. We assert the entry lands in the buffer with
 * its details reconstituted, identically to a relayed worker log.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  appendFromEdge,
  createLogger,
  evictionIndex,
  logs,
  onNotifyIngest,
  type SerializableLogEntry,
} from '../src/lib/logger.svelte';

describe('appendFromEdge', () => {
  beforeEach(() => logs.clear());

  it('pushes an edge entry into the ring buffer with string details intact', () => {
    const entry: SerializableLogEntry = {
      timestamp: 123,
      level: 'info',
      source: 'reflection',
      message: 'finished thread t1',
      details: [{ kind: 'string', value: 'over 4 messages' }],
    };
    appendFromEdge(entry);

    const last = logs.entries.at(-1);
    expect(last?.message).toBe('finished thread t1');
    expect(last?.source).toBe('reflection');
    expect(last?.level).toBe('info');
    expect(last?.details).toEqual(['over 4 messages']);
  });

  it('reconstitutes an error detail into an Error-like object', () => {
    appendFromEdge({
      timestamp: 1,
      level: 'error',
      source: 'reflection',
      message: 'reflection cycle failed',
      details: [{ kind: 'error', name: 'Error', message: 'nope', stack: null }],
    });

    const last = logs.entries.at(-1);
    const detail = last?.details[0] as Error;
    expect(detail.name).toBe('Error');
    expect(detail.message).toBe('nope');
  });
});

describe('notify ingest (the emit-site flag)', () => {
  beforeEach(() => logs.clear());

  const flagged: SerializableLogEntry = {
    timestamp: 1,
    level: 'info',
    source: 'feedback',
    message: 'report a1b2c3d4: open -> in_progress',
    details: [
      {
        kind: 'json',
        value: {
          event: 'status_change',
          report_id: 'a1b2c3d4-0000',
          from_status: 'open',
          to_status: 'in_progress',
          note: '',
          actor: 'desk',
        },
      },
    ],
    notify: true,
  };

  it('fires the ingest handler at INGEST for a flagged entry', () => {
    const seen: string[] = [];
    onNotifyIngest((entry) => seen.push(entry.message));
    try {
      appendFromEdge(flagged);
      expect(seen).toEqual(['report a1b2c3d4: open -> in_progress']);
    } finally {
      onNotifyIngest(null);
    }
  });

  it('never fires for an unflagged entry (the handler honors the flag, not the payload)', () => {
    const seen: string[] = [];
    onNotifyIngest((entry) => seen.push(entry.message));
    try {
      appendFromEdge({ ...flagged, notify: undefined });
      expect(seen).toEqual([]);
    } finally {
      onNotifyIngest(null);
    }
  });

  it('fires for a LOCAL notify() emit too (one ingest, both origins)', () => {
    const seen: string[] = [];
    onNotifyIngest((entry) => seen.push(entry.message));
    try {
      const log = createLogger('chat');
      log.notify('turn complete', { event: 'turn_complete', thread_id: 't-1' });
      expect(seen).toEqual(['turn complete']);
      const last = logs.entries.at(-1);
      expect(last?.notify).toBe(true);
      expect(last?.source).toBe('chat');
    } finally {
      onNotifyIngest(null);
    }
  });

  it('cap rotation never evicts a notify-flagged entry (the lossy-channel rule)', () => {
    onNotifyIngest(null);
    // Fill to cap: 1998 plain + 1 flagged + 1 plain.
    for (let i = 0; i < 1998; i++) {
      appendFromEdge({
        timestamp: i,
        level: 'debug',
        source: 'reflection',
        message: `plain ${i}`,
        details: [],
      });
    }
    appendFromEdge(flagged);
    appendFromEdge({ ...flagged, notify: undefined, message: 'plain tail' });
    expect(logs.entries.length).toBe(2000);

    // Overflow by one: the dropped one is the OLDEST PLAIN entry -
    // the flagged entry survives the rotation.
    appendFromEdge({
      timestamp: 99,
      level: 'debug',
      source: 'reflection',
      message: 'overflow',
      details: [],
    });
    expect(logs.entries.length).toBe(2000);
    expect(logs.entries.some((e) => e.message === 'overflow')).toBe(true);
    expect(
      logs.entries.some((e) => e.message === 'report a1b2c3d4: open -> in_progress'),
    ).toBe(true);
    expect(logs.entries.some((e) => e.message === 'plain 0')).toBe(false);
  });

  it('a buffer of only flagged entries holds over cap rather than dropping one', () => {
    onNotifyIngest(null);
    for (let i = 0; i < 2005; i++) {
      appendFromEdge({ ...flagged, message: `flagged ${i}` });
    }
    expect(logs.entries.length).toBe(2005);
    expect(evictionIndex(logs.entries)).toBeNull();
  });
});
