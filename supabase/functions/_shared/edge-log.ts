// Edge-side structured logger that mirrors browser background work into
// the in-app Logs drawer.
//
// Background agents that run in the browser (the supervised worker
// fleet) reach the drawer by postMessage'ing serialized log entries up
// to the main thread (src/lib/logger.svelte.ts appendFromWorker). Once
// an agent moves into this edge function it loses that pipe - its
// console.log lands only in Supabase's function logs. createEdgeLogger
// restores the drawer as the single observability surface: every entry
// is BOTH console-logged (function logs stay complete) AND published to
// the user's private 'logs:<user-uuid>' Realtime Broadcast topic, which
// the browser subscribes to and feeds into the same ring buffer
// (appendFromEdge). Auth is the realtime.messages "log channel: owner
// subscribe" policy in supabase/schema.sql; the topic name carries the
// owner id so a user only ever sees their own logs.
//
// Delivery: each emit fires a fire-and-forget POST to the Realtime
// broadcast HTTP endpoint and records the in-flight promise. Callers
// running under EdgeRuntime.waitUntil MUST `await logger.flush()` before
// the function settles - otherwise the runtime can tear down the last
// few un-awaited POSTs (typically the outcome line, the one most worth
// seeing). The console mirror means a dropped broadcast still survives
// in the function logs, so flush() is about drawer fidelity, not data
// safety.

// Wire shape shared with the browser via _shared/log-wire.ts.
// Both sides import the same types so a drift surfaces as a
// type-check error, not a silently mis-rendered drawer entry.
import type {
  LogLevel,
  SerializableDetail,
  SerializableLogEntry,
} from './log-wire.ts';

export type { LogLevel, SerializableDetail, SerializableLogEntry };

export interface EdgeLogger {
  trace(message: string, ...details: unknown[]): void;
  debug(message: string, ...details: unknown[]): void;
  info(message: string, ...details: unknown[]): void;
  warn(message: string, ...details: unknown[]): void;
  error(message: string, ...details: unknown[]): void;
  /**
   * Emit at info WITH the notify marker: the browser's ingest fires
   * the OS-notification surface for this entry and exempts it from
   * the drawer buffer's cap rotation. The notify decision belongs to
   * the emit site - call this only when the event is worth the
   * user's attention (e.g. a non-self feedback reply).
   */
  notify(message: string, ...details: unknown[]): void;
  /**
   * Await every broadcast POST started so far. Call once at the end of a
   * waitUntil tail so the runtime doesn't drop in-flight sends. Safe to
   * call repeatedly; resolves immediately when nothing is pending.
   */
  flush(): Promise<void>;
}

export interface CreateEdgeLoggerOpts {
  /** Override the broadcast transport. Tests inject a fake fetch. */
  fetchImpl?: typeof fetch;
  /** Override the project URL (defaults to SUPABASE_URL). */
  supabaseUrl?: string;
  /** Override the service key (defaults to SUPABASE_SERVICE_ROLE_KEY). */
  serviceKey?: string;
  /** Wall clock; overridable so tests get deterministic timestamps. */
  now?: () => number;
}

function toSerializableDetail(v: unknown): SerializableDetail {
  if (v instanceof Error) {
    return { kind: 'error', name: v.name, message: v.message, stack: v.stack ?? null };
  }
  if (typeof v === 'string') return { kind: 'string', value: v };
  try {
    // Round-trip through JSON to drop anything not clone-safe (functions,
    // cycles); fall back to a string repr so the entry still carries
    // something readable rather than failing the whole send.
    return { kind: 'json', value: JSON.parse(JSON.stringify(v)) };
  } catch {
    return { kind: 'string', value: safeString(v) };
  }
}

function safeString(v: unknown): string {
  try {
    return String(v);
  } catch {
    return '[unserializable]';
  }
}

function writeConsole(entry: SerializableLogEntry): void {
  const prefix = entry.source ? `[${entry.source}]` : '';
  const args = prefix ? [prefix, entry.message] : [entry.message];
  switch (entry.level) {
    case 'trace':
    case 'debug':
      console.debug(...args);
      return;
    case 'info':
      console.log(...args);
      return;
    case 'warn':
      console.warn(...args);
      return;
    case 'error':
      console.error(...args);
      return;
  }
}

// Deno.env.get THROWS NotCapable when the process was started without
// env permission - `deno test` runs sandboxed by default, so every
// agent test that reaches createEdgeLogger would die on the read
// rather than degrade to console-only logging. For this logger a
// denied read and an unset variable mean the same thing: no broadcast
// endpoint, console mirror only.
function envOrUndefined(name: string): string | undefined {
  try {
    return Deno.env.get(name);
  } catch {
    return undefined;
  }
}

/**
 * Build a logger bound to one user + subsystem. `source` is the drawer's
 * grouping tag (e.g. 'reflection'), matching the browser createLogger
 * convention. Reads SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY from the
 * environment unless overridden; when either is absent (e.g. unit tests
 * with no Supabase env) the broadcast is skipped and only the console
 * mirror runs.
 */
export function createEdgeLogger(
  userId: string,
  source: string,
  opts: CreateEdgeLoggerOpts = {},
): EdgeLogger {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const url = opts.supabaseUrl ?? envOrUndefined('SUPABASE_URL') ?? '';
  const serviceKey =
    opts.serviceKey ?? envOrUndefined('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const now = opts.now ?? (() => Date.now());
  const endpoint = url ? `${url}/realtime/v1/api/broadcast` : '';
  const topic = `logs:${userId}`;

  const pending: Promise<void>[] = [];

  function broadcast(entry: SerializableLogEntry): void {
    // No env -> drawer publish is a no-op (console mirror already ran).
    if (!endpoint || !serviceKey) return;
    const p = fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
      },
      body: JSON.stringify({
        messages: [
          { topic, event: 'nak-log', payload: entry, private: true },
        ],
      }),
    })
      // Log a failed broadcast but never propagate it - the entry
      // already survives in this function's own console mirror, and a
      // logging hiccup must not perturb the agent's control flow. The
      // failure IS logged (not silently swallowed) so a future "edge
      // logs aren't reaching the drawer" report has a server-side
      // breadcrumb instead of a dead end.
      .then((r) => {
        if (!r.ok) console.error(`[edge-log] broadcast HTTP ${r.status} topic=${topic} endpoint=${endpoint}`);
      })
      .catch((e) => console.error(`[edge-log] broadcast fetch failed endpoint=${endpoint}:`, e instanceof Error ? e.message : String(e)));
    pending.push(p);
  }

  function emit(
    level: LogLevel,
    message: string,
    details: unknown[],
    notify?: true,
  ): void {
    const entry: SerializableLogEntry = {
      timestamp: now(),
      level,
      source,
      message,
      details: details.map(toSerializableDetail),
      ...(notify ? { notify: true } : {}),
    };
    writeConsole(entry);
    broadcast(entry);
  }

  return {
    trace: (msg, ...rest) => emit('trace', msg, rest),
    debug: (msg, ...rest) => emit('debug', msg, rest),
    info: (msg, ...rest) => emit('info', msg, rest),
    warn: (msg, ...rest) => emit('warn', msg, rest),
    error: (msg, ...rest) => emit('error', msg, rest),
    notify: (msg, ...rest) => emit('info', msg, rest, true),
    async flush() {
      // Snapshot + clear so a flush during active logging doesn't spin.
      const inflight = pending.splice(0, pending.length);
      await Promise.allSettled(inflight);
    },
  };
}
