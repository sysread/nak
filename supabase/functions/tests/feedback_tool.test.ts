// Behavioral tests for the function-side `feedback` combination tool
// (venice/tools/feedback.ts) - the rules_tool.test.ts stub shape: a
// fake admin client whose .from('feedback_reports') chains record
// every filter, patch, and payload, plus a .from('app_config') chain
// for the admin-gate read. Asserts the exact query shapes (b-strict
// user_id discipline, thread_id stamping, the two-case admin
// refusal, the gate read happening FIRST, the quoted search
// pattern, status immutability) with no network and no Supabase.

import { assert, assertEquals, assertRejects } from '@std/assert';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ToolContext } from '../venice/performToolCall.ts';
import { feedbackTool } from '../venice/tools/feedback.ts';
import { dispatchFeedbackOp } from '../venice/tools/feedback-ops.ts';
import {
  FEEDBACK_LOG_SOURCE,
  feedbackDeskSeenEvent,
  feedbackLogMessage,
  feedbackReplyEvent,
  feedbackStatusChangeEvent,
  isNotifyWorthy,
} from '../_shared/feedback-log.ts';

interface ChainRecord {
  table: string;
  eqFilters: Array<[string, unknown]>;
  likeFilters: Array<[string, string]>;
  orClause: string | null;
  orderArgs: Array<[string, { ascending: boolean }]>;
  limitArg: number | null;
  selectCols: string | null;
  updatePatch: Record<string, unknown> | null;
  insertPayload: Record<string, unknown> | null;
  deleted: boolean;
}

interface StorageUpload {
  bucket: string;
  path: string;
  contentType: string;
}

interface StorageCalls {
  downloads: string[];
  uploads: StorageUpload[];
}

interface StubConfig {
  // The app_config row the gate read resolves (admin_user_ids).
  gateRow?: Record<string, unknown> | null;
  maybeRow?: Record<string, unknown> | null;
  // The current-status row a close/reopen's guard read resolves.
  guardRow?: Record<string, unknown> | null;
  // What the UPDATE's .select().maybeSingle() resolves - defaults to
  // guardRow (a landed update echoes the row); null drives the
  // zero-row lost-race path.
  updateMaybeRow?: Record<string, unknown> | null;
  listRows?: Record<string, unknown>[];
  searchRows?: Record<string, unknown>[];
  // Replies rows the get op's second query returns.
  repliesRows?: Record<string, unknown>[];
  // Transition rows the get op returns.
  transitionsRows?: Record<string, unknown>[];
  // The threads row the attachment_filename user-pin read resolves.
  threadRow?: Record<string, unknown> | null;
  // The message_attachments row the chat-image resolver resolves.
  // The resolver's SECOND maybeSingle (the non-image miss probe)
  // resolves nonImageRow instead.
  attachmentRow?: Record<string, unknown> | null;
  nonImageRow?: Record<string, unknown> | null;
  // Storage failure injection for the copy path.
  downloadError?: string | null;
  uploadError?: string | null;
  // UPDATE failure injection: an update chain resolving this error
  // drives the best-effort paths (the desk-seen receipt stamp).
  updateError?: string | null;
}

interface Fake {
  ctx: ToolContext;
  chains: ChainRecord[];
  storage: StorageCalls;
}

function fake(config: StubConfig = {}): Fake {
  const chains: ChainRecord[] = [];
  // The chat-image resolver reads message_attachments twice on a
  // miss (resolve, then the non-image probe); count the reads so
  // each maybeSingle resolves the right stub row.
  let attachmentReads = 0;
  const storage: StorageCalls = { downloads: [], uploads: [] };

  const adminClient = {
    // The attachment-copy path reads/writes storage directly; the
    // mocks record the bucket/path/contentType triples for pinning.
    storage: {
      from: (bucket: string) => ({
        download: async (path: string) => {
          storage.downloads.push(`${bucket}/${path}`);
          if (config.downloadError) {
            return { data: null, error: { message: config.downloadError } };
          }
          return {
            data: new Blob(['qa-fake-image-bytes'], { type: 'image/png' }),
            error: null,
          };
        },
        upload: async (
          path: string,
          _body: unknown,
          opts?: { contentType?: string },
        ) => {
          storage.uploads.push({
            bucket,
            path,
            contentType: opts?.contentType ?? '',
          });
          if (config.uploadError) {
            return { data: null, error: { message: config.uploadError } };
          }
          return { data: { path }, error: null };
        },
      }),
    },
    from: (table: string) => {
      if (
        table !== 'feedback_reports' &&
        table !== 'feedback_report_replies' &&
        table !== 'feedback_status_transitions' &&
        table !== 'app_config' &&
        table !== 'threads' &&
        table !== 'message_attachments'
      ) {
        throw new Error(`unexpected table queried: ${table}`);
      }
      const rec: ChainRecord = {
        table,
        eqFilters: [],
        likeFilters: [],
        orClause: null,
        orderArgs: [],
        limitArg: null,
        selectCols: null,
        updatePatch: null,
        insertPayload: null,
        deleted: false,
      };
      chains.push(rec);
      const c: Record<string, unknown> = {};
      c.eq = (col: string, val: unknown) => {
        rec.eqFilters.push([col, val]);
        return c;
      };
      c.ilike = () => c;
      c.like = (col: string, val: string) => {
        rec.likeFilters.push([col, val]);
        return c;
      };
      c.or = (clause: string) => {
        rec.orClause = clause;
        return c;
      };
      c.order = (col: string, opts: { ascending: boolean }) => {
        rec.orderArgs.push([col, opts]);
        return c;
      };
      c.limit = (n: number) => {
        rec.limitArg = n;
        return c;
      };
      c.select = (cols?: string) => {
        rec.selectCols = cols ?? null;
        return c;
      };
      c.insert = (payload: Record<string, unknown>) => {
        rec.insertPayload = payload;
        return c;
      };
      c.delete = () => {
        rec.deleted = true;
        return c;
      };
      // v2 governance: close/reopen legitimately update - the patch
      // is recorded so tests pin WHICH ops reach update and what
      // they write. A delete stays a tripwire (no path may delete).
      c.update = (patch: Record<string, unknown>) => {
        rec.updatePatch = patch;
        return c;
      };
      c.maybeSingle = () => {
        if (table === 'app_config') {
          return Promise.resolve({
            data: config.gateRow !== undefined ? config.gateRow : null,
            error: null,
          });
        }
        if (table === 'message_attachments') {
          attachmentReads += 1;
          const row = attachmentReads === 1
            ? config.attachmentRow ?? null
            : config.nonImageRow ?? null;
          return Promise.resolve({ data: row, error: null });
        }
        if (table === 'threads') {
          return Promise.resolve({
            data: config.threadRow ?? null,
            error: null,
          });
        }
        // An UPDATE chain's read returns its own row (updateMaybeRow,
        // so the zero-row lost-race path is drivable); the guard and
        // get reads return guardRow/maybeRow.
        if (rec.updatePatch !== null) {
          if (config.updateError) {
            return Promise.resolve({
              data: null,
              error: { message: config.updateError },
            });
          }
          const v =
            'updateMaybeRow' in config
              ? config.updateMaybeRow
              : config.guardRow ?? config.maybeRow ?? null;
          return Promise.resolve({ data: v ?? null, error: null });
        }
        return Promise.resolve({
          data: config.guardRow ?? config.maybeRow ?? null,
          error: null,
        });
      };
      c.single = () => {
        if (table === 'feedback_reports' && rec.insertPayload !== null) {
          // Echo the payload as the inserted row, the way the real
          // .insert().select().single() round-trip reads.
          return Promise.resolve({ data: { ...rec.insertPayload }, error: null });
        }
        return Promise.resolve({ data: config.maybeRow ?? null, error: null });
      };
      c.then = (
        res: (v: unknown) => unknown,
        rej?: (e: unknown) => unknown,
      ) => {
        // An awaited update chain (the receipt stamp's terminator-less
        // await) resolves error-first when the test injects a failure.
        if (rec.updatePatch !== null && config.updateError) {
          return Promise.resolve({
            data: null,
            error: { message: config.updateError },
          }).then(res, rej);
        }
        let data: unknown[];
        if (table === 'feedback_report_replies') {
          data = config.repliesRows ?? [];
        } else if (table === 'feedback_status_transitions') {
          data = config.transitionsRows ?? [];
        } else if (rec.orClause !== null) {
          data = config.searchRows ?? [];
        } else {
          data = config.listRows ?? [];
        }
        return Promise.resolve({ data, error: null }).then(res, rej);
      };
      return c;
    },
  } as unknown as SupabaseClient;

  return {
    ctx: {
      adminClient,
      userId: 'u-1',
      threadId: 't-1',
      signal: new AbortController().signal,
      depth: 0,
    } as ToolContext,
    chains,
    storage,
  };
}

const ADMIN_ROW = { id: true, admin_user_ids: ['u-1'] };

// --- the gate -------------------------------------------------------

Deno.test('refuses when the allowlist is empty (no administrators configured)', async () => {
  const f = fake({ gateRow: { id: true, admin_user_ids: [] } });
  const err = await assertRejects(
    () => feedbackTool.execute({ op: 'list' }, f.ctx),
    Error,
  );
  assert(err.message.includes('admin-grant'), err.message);
  // The gate read is the only query: nothing touched feedback_reports.
  assertEquals(f.chains.length, 1);
  assertEquals(f.chains[0].selectCols, 'admin_user_ids');
});

Deno.test('refuses when the caller is not on the allowlist', async () => {
  const f = fake({ gateRow: { id: true, admin_user_ids: ['someone-else'] } });
  const err = await assertRejects(
    () => feedbackTool.execute({ op: 'list' }, f.ctx),
    Error,
  );
  assert(err.message.includes('administrator'), err.message);
  assertEquals(f.chains.length, 1);
});

Deno.test('refuses when the app_config row is unseeded', async () => {
  const f = fake({ gateRow: null });
  await assertRejects(() => feedbackTool.execute({ op: 'list' }, f.ctx), Error);
  assertEquals(f.chains.length, 1);
});

// --- report ---------------------------------------------------------

Deno.test('report stamps user_id and thread_id, never status', async () => {
  const f = fake({ gateRow: ADMIN_ROW });
  await feedbackTool.execute(
    {
      op: 'report',
      kind: 'bug',
      title: 'memory_search cap too tight',
      body: 'The 20-result cap fights multi-topic lookups.',
      tool_name: 'memory_search',
    },
    f.ctx,
  );
  assertEquals(f.chains.length, 2);
  assertEquals(f.chains[0].selectCols, 'admin_user_ids');
  const rec = f.chains[1];
  assertEquals(rec.insertPayload, {
    user_id: 'u-1',
    kind: 'bug',
    title: 'memory_search cap too tight',
    body: 'The 20-result cap fights multi-topic lookups.',
    tool_name: 'memory_search',
    // No attachment in v1's chat path - the pointer is null.
    attachment_path: null,
    thread_id: 't-1',
    filed_by: 'nak',
    // status is NOT in the insert payload: the DB default owns it.
  });
  assert(!('status' in (rec.insertPayload ?? {})));
});

Deno.test('report without thread context stores a null thread_id', async () => {
  const f = fake({ gateRow: ADMIN_ROW });
  const ctx = { ...f.ctx, threadId: null } as ToolContext;
  await feedbackTool.execute(
    { op: 'report', kind: 'idea', title: 't', body: 'b' },
    ctx,
  );
  const rec = f.chains[1];
  assertEquals(rec.insertPayload?.thread_id, null);
});

Deno.test('report rejects an unknown kind and a missing title', async () => {
  const f = fake({ gateRow: ADMIN_ROW });
  await assertRejects(
    () =>
      feedbackTool.execute(
        { op: 'report', kind: 'vibe', title: 't', body: 'b' },
        f.ctx,
      ),
    Error,
  );
  await assertRejects(
    () => feedbackTool.execute({ op: 'report', kind: 'bug', body: 'b' }, f.ctx),
    Error,
  );
  // Both refusals happened at the gate+validation stage: no inserts.
  assertEquals(
    f.chains.filter((c) => c.insertPayload !== null).length,
    0,
  );
});

// --- report attachments (v1: the admin UI's screenshot upload) -------

Deno.test('report stores an own-prefixed attachment_path (the /feedback route path)', async () => {
  const f = fake({ gateRow: ADMIN_ROW });
  // The route does not run the tool wire-schema validator - the ops
  // module is the only wall, so dispatchFeedbackOp is the surface
  // under test here.
  await dispatchFeedbackOp(
    {
      op: 'report',
      kind: 'bug',
      title: 't',
      body: 'b',
      attachment_path: 'u-1/9f1c2a40-1111-2222-3333-444455556666/shot.png',
    },
    f.ctx,
  );
  const rec = f.chains[1];
  assertEquals(
    rec.insertPayload?.attachment_path,
    'u-1/9f1c2a40-1111-2222-3333-444455556666/shot.png',
  );
});

Deno.test('report rejects a foreign-prefixed or traversing attachment_path', async () => {
  const f = fake({ gateRow: ADMIN_ROW });
  for (const bad of [
    'someone-else/uuid/shot.png',
    'u-1/../u-2/shot.png',
    '/etc/passwd',
    'shot.png',
    42,
  ]) {
    await assertRejects(
      () =>
        dispatchFeedbackOp(
          { op: 'report', kind: 'bug', title: 't', body: 'b', attachment_path: bad },
          f.ctx,
        ),
      Error,
    );
  }
  // Every refusal happened before any insert.
  assertEquals(
    f.chains.filter((c) => c.insertPayload !== null).length,
    0,
  );
});

// --- report attachments (v2: the model attaches a CHAT image) --------

const OWN_IMAGE_ROW = {
  id: 'att-1',
  filename: 'shot.png',
  storage_path: 'u-1/att-uuid/shot.png',
  mime_type: 'image/png',
};

Deno.test('report with attachment_filename user-pins the thread, copies the image into the feedback bucket, and claims the copy', async () => {
  const f = fake({
    gateRow: ADMIN_ROW,
    threadRow: { user_id: 'u-1' },
    attachmentRow: { ...OWN_IMAGE_ROW },
  });
  const out = (await feedbackTool.execute(
    {
      op: 'report',
      kind: 'bug',
      title: 't',
      body: 'b',
      attachment_filename: 'shot.png',
    },
    f.ctx,
  )) as { report: { attachment_path: string } };

  // Chain order: gate -> user pin (threads) -> resolver
  // (message_attachments) -> report insert.
  assertEquals(f.chains.length, 4);
  // The user pin is the b-strict ownership wall: the thread in scope
  // must be the CALLER'S OWN before the resolver runs.
  assertEquals(f.chains[1].table, 'threads');
  assertEquals(f.chains[1].eqFilters, [['id', 't-1']]);
  const resolver = f.chains[2];
  assertEquals(resolver.table, 'message_attachments');
  assertEquals(resolver.eqFilters, [
    ['messages.thread_id', 't-1'],
    ['filename', 'shot.png'],
  ]);
  assertEquals(resolver.likeFilters, [['mime_type', 'image/%']]);

  // The copy: download from the attachments bucket at the resolved
  // path, upload to the feedback bucket with the source mime type.
  assertEquals(f.storage.downloads, ['attachments/u-1/att-uuid/shot.png']);
  assertEquals(f.storage.uploads.length, 1);
  const up = f.storage.uploads[0]!;
  assertEquals(up.bucket, 'feedback');
  assertEquals(up.contentType, 'image/png');
  // The dest key is the caller's own feedback-bucket folder:
  // <user_id>/<uuid>/<filename> (the same shape the filing form mints
  // and the ops module's attachment_path check accepts).
  const segs = up.path.split('/');
  assertEquals(segs[0], 'u-1');
  assertEquals(segs[2], 'shot.png');
  assert(/^[0-9a-f-]{36}$/.test(segs[1] ?? ''), `dest uuid segment: ${up.path}`);

  // The report claims the COPY's path - never the chat attachment's
  // storage_path (that object can be deleted; the copy cannot).
  assertEquals(out.report.attachment_path, up.path);
  assertEquals(f.chains[3].insertPayload?.attachment_path, up.path);
});

Deno.test('attachment_filename without a thread context is refused before any query', async () => {
  const f = fake({ gateRow: ADMIN_ROW });
  const ctx = { ...f.ctx, threadId: null } as ToolContext;
  const err = await assertRejects(
    () =>
      feedbackTool.execute(
        {
          op: 'report',
          kind: 'bug',
          title: 't',
          body: 'b',
          attachment_filename: 'shot.png',
        },
        ctx,
      ),
    Error,
  );
  // The gate only: the refusal is feedback's own (it points at the
  // conversation context), not requireThreadId's generic message.
  assertEquals(f.chains.length, 1);
  assert(err.message.includes('conversation'), err.message);
});

Deno.test('attachment_filename refuses a foreign thread before resolving', async () => {
  // The user pin failing means the resolver never runs: a foreign
  // thread id gets no bucket reads and no report.
  const f = fake({
    gateRow: ADMIN_ROW,
    threadRow: { user_id: 'someone-else' },
    attachmentRow: { ...OWN_IMAGE_ROW },
  });
  const err = await assertRejects(
    () =>
      feedbackTool.execute(
        {
          op: 'report',
          kind: 'bug',
          title: 't',
          body: 'b',
          attachment_filename: 'shot.png',
        },
        f.ctx,
      ),
    Error,
  );
  assert(err.message.includes('not yours'), err.message);
  assertEquals(f.chains.length, 2);
  assertEquals(f.storage.downloads.length, 0);
  assertEquals(
    f.chains.filter((c) => c.insertPayload !== null).length,
    0,
  );
});

Deno.test('attachment_filename miss refuses honestly with no insert and no storage traffic', async () => {
  const f = fake({
    gateRow: ADMIN_ROW,
    threadRow: { user_id: 'u-1' },
    attachmentRow: null,
  });
  const err = await assertRejects(
    () =>
      feedbackTool.execute(
        {
          op: 'report',
          kind: 'bug',
          title: 't',
          body: 'b',
          attachment_filename: 'ghost.png',
        },
        f.ctx,
      ),
    Error,
  );
  // The shared resolver's miss diagnostic (the one the image tools
  // pin) - no parallel wording for feedback.
  assert(err.message.includes('No image attachment named'), err.message);
  assertEquals(
    f.chains.filter((c) => c.insertPayload !== null).length,
    0,
  );
  assertEquals(f.storage.downloads.length, 0);
  assertEquals(f.storage.uploads.length, 0);
});

Deno.test('attachment_filename redirects on a non-image match instead of reporting it absent', async () => {
  const f = fake({
    gateRow: ADMIN_ROW,
    threadRow: { user_id: 'u-1' },
    attachmentRow: null,
    nonImageRow: { mime_type: 'application/pdf', page_count: 3 },
  });
  const err = await assertRejects(
    () =>
      feedbackTool.execute(
        {
          op: 'report',
          kind: 'bug',
          title: 't',
          body: 'b',
          attachment_filename: 'contract.pdf',
        },
        f.ctx,
      ),
    Error,
  );
  // The false-miss guard: the file IS there, it just is not an image.
  assert(err.message.includes('not an image'), err.message);
  assertEquals(
    f.chains.filter((c) => c.insertPayload !== null).length,
    0,
  );
});

Deno.test('attachment_filename refuses an expired image', async () => {
  const f = fake({
    gateRow: ADMIN_ROW,
    threadRow: { user_id: 'u-1' },
    attachmentRow: { ...OWN_IMAGE_ROW, storage_path: null },
  });
  const err = await assertRejects(
    () =>
      feedbackTool.execute(
        {
          op: 'report',
          kind: 'bug',
          title: 't',
          body: 'b',
          attachment_filename: 'shot.png',
        },
        f.ctx,
      ),
    Error,
  );
  assert(err.message.includes('expired'), err.message);
  assertEquals(f.storage.downloads.length, 0);
  assertEquals(
    f.chains.filter((c) => c.insertPayload !== null).length,
    0,
  );
});

Deno.test('a failed copy files nothing: the report must not claim a path that does not exist', async () => {
  const f = fake({
    gateRow: ADMIN_ROW,
    threadRow: { user_id: 'u-1' },
    attachmentRow: { ...OWN_IMAGE_ROW },
    uploadError: 'storage full',
  });
  const err = await assertRejects(
    () =>
      feedbackTool.execute(
        {
          op: 'report',
          kind: 'bug',
          title: 't',
          body: 'b',
          attachment_filename: 'shot.png',
        },
        f.ctx,
      ),
    Error,
  );
  assert(err.message.includes('NOT filed'), err.message);
  assertEquals(
    f.chains.filter((c) => c.insertPayload !== null).length,
    0,
  );
});

Deno.test('refuses attachment_path and attachment_filename together (one column, two sources)', async () => {
  const f = fake({ gateRow: ADMIN_ROW });
  await assertRejects(
    () =>
      dispatchFeedbackOp(
        {
          op: 'report',
          kind: 'bug',
          title: 't',
          body: 'b',
          attachment_path: 'u-1/9f1c2a40-1111-2222-3333-444455556666/shot.png',
          attachment_filename: 'shot.png',
        },
        f.ctx,
      ),
    Error,
  );
  assertEquals(
    f.chains.filter((c) => c.insertPayload !== null).length,
    0,
  );
});

Deno.test('attachment_filename must be a non-empty string when present', async () => {
  const f = fake({ gateRow: ADMIN_ROW });
  for (const bad of [42, '', '   ']) {
    await assertRejects(
      () =>
        dispatchFeedbackOp(
          {
            op: 'report',
            kind: 'bug',
            title: 't',
            body: 'b',
            attachment_filename: bad,
          },
          f.ctx,
        ),
      Error,
    );
  }
  assertEquals(
    f.chains.filter((c) => c.insertPayload !== null).length,
    0,
  );
});

// --- list -----------------------------------------------------------

Deno.test('list is unfiltered newest-first with the cap', async () => {
  const f = fake({ gateRow: ADMIN_ROW, listRows: [{ id: 'r-1' }] });
  await feedbackTool.execute({ op: 'list' }, f.ctx);
  const rec = f.chains[1];
  assertEquals(rec.eqFilters, [['user_id', 'u-1']]);
  assertEquals(rec.orderArgs, [['created_at', { ascending: false }]]);
  assertEquals(rec.limitArg, 50);
  assertEquals(rec.orClause, null);
});

Deno.test('list with the optional status filter adds exactly one eq', async () => {
  const f = fake({ gateRow: ADMIN_ROW, listRows: [] });
  await feedbackTool.execute({ op: 'list', status: 'open' }, f.ctx);
  const rec = f.chains[1];
  assertEquals(rec.eqFilters, [
    ['user_id', 'u-1'],
    ['status', 'open'],
  ]);
});

// --- get ------------------------------------------------------------

Deno.test('get scopes by user and reports an honest miss', async () => {
  const f = fake({ gateRow: ADMIN_ROW, maybeRow: null });
  const out = (await feedbackTool.execute(
    { op: 'get', id: 'r-9' },
    f.ctx,
  )) as { found: boolean };
  const rec = f.chains[1];
  assertEquals(rec.eqFilters, [
    ['user_id', 'u-1'],
    ['id', 'r-9'],
  ]);
  assertEquals(out.found, false);
  // A miss reads nothing, so nothing is stamped: no receipt chain.
  assertEquals(f.chains.filter((c) => c.updatePatch !== null).length, 0);
});

Deno.test('get stamps the desk-seen receipt after the full read lands', async () => {
  const f = fake({
    gateRow: ADMIN_ROW,
    maybeRow: { id: 'r-1', user_id: 'u-1' },
    repliesRows: [],
    transitionsRows: [],
  });
  await dispatchFeedbackOp({ op: 'get', id: 'r-1' }, f.ctx);
  // The stamp is the LAST chain (the watermark may only advance once
  // the report, replies, and transitions have all read back), scoped
  // b-strict, carrying only desk_seen_at.
  const rec = f.chains[f.chains.length - 1];
  assertEquals(rec.table, 'feedback_reports');
  assertEquals(Object.keys(rec.updatePatch ?? {}), ['desk_seen_at']);
  assert(
    typeof rec.updatePatch?.desk_seen_at === 'string' &&
      !Number.isNaN(Date.parse(rec.updatePatch.desk_seen_at as string)),
    'desk_seen_at must be a parseable timestamp',
  );
  assertEquals(rec.eqFilters, [
    ['user_id', 'u-1'],
    ['id', 'r-1'],
  ]);
});

Deno.test('re-get re-stamps: the watermark advances on every read', async () => {
  // "A read is a read": each get moves the receipt forward so a
  // message filed between two reads is covered by the later one.
  const f = fake({
    gateRow: ADMIN_ROW,
    maybeRow: { id: 'r-1', user_id: 'u-1' },
    repliesRows: [],
    transitionsRows: [],
  });
  await dispatchFeedbackOp({ op: 'get', id: 'r-1' }, f.ctx);
  await dispatchFeedbackOp({ op: 'get', id: 'r-1' }, f.ctx);
  const stamps = f.chains.filter(
    (c) => c.updatePatch !== null && c.updatePatch.desk_seen_at !== undefined,
  );
  assertEquals(stamps.length, 2);
});

Deno.test("the UI route's get does not stamp (the reporter reads their own thread)", async () => {
  // The browser's detail loads and quiet refetches run this same op;
  // stamping them would forge "Seen by desk" receipts the moment
  // Jeff opens the panel. Only desk-side reads advance the receipt.
  const f = fake({
    gateRow: ADMIN_ROW,
    maybeRow: { id: 'r-1', user_id: 'u-1' },
    repliesRows: [],
    transitionsRows: [],
  });
  await dispatchFeedbackOp({ op: 'get', id: 'r-1' }, f.ctx, {
    author: 'human',
    postReply: true,
    stampDeskSeen: false,
  });
  assertEquals(f.chains.filter((c) => c.updatePatch !== null).length, 0);
});

Deno.test('a failed receipt stamp does not fail the read', async () => {
  // Best-effort by contract: the read already landed; the next read
  // re-stamps. The chat tool passes no options - it stamps.
  const f = fake({
    gateRow: ADMIN_ROW,
    maybeRow: { id: 'r-1', user_id: 'u-1' },
    repliesRows: [],
    transitionsRows: [],
    updateError: 'receipt write refused',
  });
  const out = (await dispatchFeedbackOp({ op: 'get', id: 'r-1' }, f.ctx)) as {
    found: boolean;
  };
  assertEquals(out.found, true);
});

// --- search ---------------------------------------------------------

Deno.test('search uses the quoted logic tree and no status filter', async () => {
  const f = fake({ gateRow: ADMIN_ROW, searchRows: [{ id: 'r-2' }] });
  await feedbackTool.execute(
    { op: 'search', query: 'memory_search, cap' },
    f.ctx,
  );
  const rec = f.chains[1];
  // The FULL `field.ilike."<pattern>"` tree - a bare quoted pattern
  // is not a logic tree and PostgREST rejects the request (caught
  // live: the model's duplicate-check search failed before this pin
  // existed, which is the exact failure class this assertion is for).
  assert(
    rec.orClause !== null &&
      rec.orClause ===
        'title.ilike."%memory_search, cap%",body.ilike."%memory_search, cap%"',
    `or clause is not a valid quoted logic tree: ${rec.orClause}`,
  );
  assertEquals(rec.eqFilters, [['user_id', 'u-1']]);
  assertEquals(rec.limitArg, 20);
  // No status eq: search spans all statuses (the dedup guard must
  // see closed reports).
  assertEquals(
    rec.eqFilters.some(([col]) => col === 'status'),
    false,
  );
});

// The v1 "status immutability / no op reaches update" test retired
// here (r5): close/reopen legitimately update now. The WHO-tripwire
// test below is its replacement.

// --- status governance (the r5 authority) ---------------------------

Deno.test('only close/reopen reach a status update; nothing reaches delete', async () => {
  // The v1 "no op updates" tripwire became a WHO tripwire: report/
  // list/search/reply never touch update; close/reopen do; get's ONE
  // update is the desk-seen receipt (never a status write).
  const f = fake({
    gateRow: ADMIN_ROW,
    guardRow: { id: 'r-1', status: 'open' },
    maybeRow: { id: 'r-1', user_id: 'u-1' },
    listRows: [],
  });
  await feedbackTool.execute({ op: 'report', kind: 'bug', title: 't', body: 'b' }, f.ctx);
  await feedbackTool.execute({ op: 'list' }, f.ctx);
  await feedbackTool.execute({ op: 'search', query: 'q' }, f.ctx);
  await feedbackTool.execute({ op: 'reply', report_id: 'r-1', body: 'x' }, f.ctx);
  assertEquals(f.chains.filter((c) => c.updatePatch !== null).length, 0);
  await feedbackTool.execute({ op: 'get', id: 'r-1' }, f.ctx);
  const receiptChains = f.chains.filter(
    (c) => c.updatePatch !== null && c.updatePatch.desk_seen_at !== undefined,
  );
  assertEquals(receiptChains.length, 1);
  // The receipt patch carries ONLY the watermark - never status.
  assertEquals(Object.keys(receiptChains[0].updatePatch ?? {}), [
    'desk_seen_at',
  ]);
  await feedbackTool.execute(
    { op: 'close', report_id: 'r-1', resolution: 'done', note: 'shipped' },
    f.ctx,
  );
  await feedbackTool.execute(
    { op: 'close', report_id: 'r-1', resolution: 'wontfix', note: 'moot' },
    f.ctx,
  );
  assertEquals(
    f.chains.filter((c) => c.updatePatch !== null).length,
    receiptChains.length + 2,
  );
  for (const rec of f.chains) {
    assertEquals(rec.deleted, false);
  }
});

Deno.test('close guards on the current status, stamps status + note', async () => {
  const f = fake({ gateRow: ADMIN_ROW, guardRow: { id: 'r-1', status: 'open' } });
  const out = (await feedbackTool.execute(
    { op: 'close', report_id: 'r-1', resolution: 'done', note: 'shipped in 50b5d18' },
    f.ctx,
  )) as { closed: boolean; status: string };
  // Chain order: gate -> guard read -> update -> transition insert.
  assertEquals(f.chains.length, 4);
  const guard = f.chains[1];
  assertEquals(guard.eqFilters, [
    ['user_id', 'u-1'],
    ['id', 'r-1'],
  ]);
  const upd = f.chains[2];
  assertEquals(upd.updatePatch, {
    status: 'done',
    status_note: 'shipped in 50b5d18',
  });
  // The conditional-UPDATE guard: the WHERE carries the read status.
  assert(upd.eqFilters.some(([c, v]) => c === 'status' && v === 'open'));
  const audit = f.chains[3];
  assertEquals(audit.insertPayload, {
    report_id: 'r-1',
    actor: 'account',
    from_status: 'open',
    to_status: 'done',
    note: 'shipped in 50b5d18',
  });
  assertEquals(out.closed, true);
  assertEquals(out.status, 'done');
});

Deno.test('close rejects a non-terminal resolution and a missing note', async () => {
  const f = fake({ gateRow: ADMIN_ROW, guardRow: { id: 'r-1', status: 'open' } });
  await assertRejects(
    () =>
      feedbackTool.execute(
        { op: 'close', report_id: 'r-1', resolution: 'in_progress', note: 'n' },
        f.ctx,
      ),
    Error,
  );
  await assertRejects(
    () => feedbackTool.execute({ op: 'close', report_id: 'r-1', resolution: 'done' }, f.ctx),
    Error,
  );
  // Both refusals happened before any write.
  assertEquals(f.chains.filter((c) => c.updatePatch !== null).length, 0);
});

Deno.test('close reports a lost race honestly when the guard write misses', async () => {
  // The guard read sees 'open' but the UPDATE matches zero rows - a
  // concurrent desk move between read and write.
  const f = fake({
    gateRow: ADMIN_ROW,
    guardRow: { id: 'r-1', status: 'open' },
    updateMaybeRow: null,
  });
  const err = await assertRejects(
    () =>
      feedbackTool.execute(
        { op: 'close', report_id: 'r-1', resolution: 'done', note: 'n' },
        f.ctx,
      ),
    Error,
  );
  assert(err.message.includes('moved off'), err.message);
  // The audit row must NOT land for a write that never happened.
  assertEquals(f.chains.filter((c) => c.insertPayload !== null).length, 0);
});

Deno.test('reopen moves a closed report back to open with an audit row', async () => {
  const f = fake({ gateRow: ADMIN_ROW, guardRow: { id: 'r-1', status: 'done' } });
  await feedbackTool.execute(
    { op: 'reopen', report_id: 'r-1', note: 'user says still broken' },
    f.ctx,
  );
  assertEquals(f.chains.length, 4);
  const upd = f.chains[2];
  assertEquals(upd.updatePatch, {
    status: 'open',
    status_note: 'user says still broken',
  });
  assert(upd.eqFilters.some(([c, v]) => c === 'status' && v === 'done'));
  assertEquals(f.chains[3].insertPayload, {
    report_id: 'r-1',
    actor: 'account',
    from_status: 'done',
    to_status: 'open',
    note: 'user says still broken',
  });
});

Deno.test('close with postReply (the UI path) posts the note as a human reply; the chat tool does not', async () => {
  // The thread is the reporter's status channel: a UI-side
  // close/reopen posts its note as a visible reply; the CHAT tool's
  // close never self-replies (the conversation was the channel).
  const base = { gateRow: ADMIN_ROW, guardRow: { id: 'r-1', status: 'open' } };
  const viaUi = fake({ ...base });
  await dispatchFeedbackOp(
    { op: 'close', report_id: 'r-1', resolution: 'done', note: 'shipped' },
    viaUi.ctx,
    { author: 'human', postReply: true },
  );
  // Audit row + the visible status reply (author='human').
  const uiInserts = viaUi.chains
    .filter((c) => c.insertPayload !== null)
    .map((c) => c.insertPayload as Record<string, unknown>);
  assertEquals(uiInserts.length, 2);
  assertEquals(uiInserts[0]!.actor, 'account');
  assertEquals(uiInserts[1], {
    report_id: 'r-1',
    user_id: 'u-1',
    author: 'human',
    body: 'shipped',
  });

  const viaChat = fake({ ...base });
  await dispatchFeedbackOp(
    { op: 'close', report_id: 'r-1', resolution: 'done', note: 'shipped' },
    viaChat.ctx,
    { author: 'nak' },
  );
  // The chat tool's close: the audit row only - the conversation was
  // the channel.
  assertEquals(
    viaChat.chains.filter((c) => c.insertPayload !== null).length,
    1,
  );
});

Deno.test('reopen refuses a report that is not closed', async () => {
  const f = fake({ gateRow: ADMIN_ROW, guardRow: { id: 'r-1', status: 'open' } });
  await assertRejects(
    () =>
      feedbackTool.execute(
        { op: 'reopen', report_id: 'r-1', note: 'n' },
        f.ctx,
      ),
    Error,
  );
  assertEquals(f.chains.filter((c) => c.updatePatch !== null).length, 0);
});

// --- reply (the r4 reply-thread scope add) ----------------------------

Deno.test('reply checks the report exists under the caller, then inserts author=assistant', async () => {
  const f = fake({
    gateRow: ADMIN_ROW,
    maybeRow: { id: 'r-1', user_id: 'u-1' },
  });
  await feedbackTool.execute(
    { op: 'reply', report_id: 'r-1', body: "still broken after the cap raise" },
    f.ctx,
  );
  // Chain order: gate -> existence check -> reply insert.
  assertEquals(f.chains.length, 3);
  const existence = f.chains[1];
  assertEquals(existence.eqFilters, [
    ['user_id', 'u-1'],
    ['id', 'r-1'],
  ]);
  const insert = f.chains[2];
  assertEquals(insert.insertPayload, {
    report_id: 'r-1',
    user_id: 'u-1',
    author: 'nak',
    body: 'still broken after the cap raise',
  });
});

Deno.test('event builders: desk_seen shape and drawer message (the quiet receipt)', () => {
  const event = feedbackDeskSeenEvent(
    'a1b2c3d4-1111-2222-3333-444444444444',
  );
  assertEquals(event, {
    event: 'desk_seen',
    report_id: 'a1b2c3d4-1111-2222-3333-444444444444',
  });
  assertEquals(feedbackLogMessage(event), 'desk read report a1b2c3d4');
  // A read is never notify-worthy: the Seen markers are the signal.
  assertEquals(isNotifyWorthy(event), false);
});

Deno.test('reply refuses a foreign or missing report with no insert', async () => {
  const f = fake({ gateRow: ADMIN_ROW, maybeRow: null });
  await assertRejects(
    () =>
      feedbackTool.execute(
        { op: 'reply', report_id: 'r-404', body: 'x' },
        f.ctx,
      ),
    Error,
  );
  assertEquals(
    f.chains.filter((c) => c.insertPayload !== null).length,
    0,
  );
});

Deno.test('reply enforces the 2000-char body cap', async () => {
  const f = fake({ gateRow: ADMIN_ROW, maybeRow: { id: 'r-1' } });
  await assertRejects(
    () =>
      feedbackTool.execute(
        { op: 'reply', report_id: 'r-1', body: 'x'.repeat(2001) },
        f.ctx,
      ),
    Error,
  );
  await assertRejects(
    () => feedbackTool.execute({ op: 'reply', report_id: 'r-1' }, f.ctx),
    Error,
  );
});

Deno.test('get returns the report with its replies and transitions, newest first', async () => {
  const f = fake({
    gateRow: ADMIN_ROW,
    maybeRow: { id: 'r-1', status: 'open' },
    repliesRows: [{ id: 'p-1' }],
    transitionsRows: [{ id: 't-1' }],
  });
  const out = (await feedbackTool.execute(
    { op: 'get', id: 'r-1' },
    f.ctx,
  )) as { found: boolean; replies: unknown[] };
  assertEquals(out.found, true);
  assertEquals(out.replies, [{ id: 'p-1' }]);
  const repliesChain = f.chains[2];
  assertEquals(repliesChain.eqFilters, [['report_id', 'r-1']]);
  assertEquals(repliesChain.orderArgs, [['created_at', { ascending: false }]]);
  const transitionsChain = f.chains[3];
  assertEquals(transitionsChain.table, 'feedback_status_transitions');
  assertEquals(transitionsChain.eqFilters, [['report_id', 'r-1']]);
  assertEquals(
    transitionsChain.orderArgs,
    [['created_at', { ascending: false }]],
  );
});
// --- the wire budget -------------------------------------------------

// The budget pin lives in the VITEST island (tests/feedback-ui.test.ts),
// not here: the wire schema serializes browser-side (buildToolList), and
// the browser schema's extensionless `../feedback` import is not
// Deno-resolvable - the math schema's Deno budget test only works
// because that schema is deliberately dual-runtime.

// --- the log-event contract (report bc314e8f) ------------------------
// State-changing ops publish a structured event onto the user's
// logs:<userId> channel (createEdgeLogger, source 'feedback'); the
// browser classifier turns it into an OS notification. Creation is
// deliberately NOT an event (the reporter is right there).

Deno.test('event builders: status_change shape and drawer message', () => {
  const event = feedbackStatusChangeEvent(
    'a1b2c3d4-1111-2222-3333-444444444444',
    'open',
    'wontfix',
    'moot',
    'account',
  );
  assertEquals(event, {
    event: 'status_change',
    report_id: 'a1b2c3d4-1111-2222-3333-444444444444',
    from_status: 'open',
    to_status: 'wontfix',
    note: 'moot',
    actor: 'account',
  });
  assertEquals(feedbackLogMessage(event), 'report a1b2c3d4: open -> wontfix');
  assertEquals(FEEDBACK_LOG_SOURCE, 'feedback');
});

Deno.test('event builders: reply shape and drawer message', () => {
  const event = feedbackReplyEvent(
    'a1b2c3d4-1111-2222-3333-444444444444',
    'desk',
    'confirmed fixed',
  );
  assertEquals(event, {
    event: 'reply',
    report_id: 'a1b2c3d4-1111-2222-3333-444444444444',
    author: 'desk',
    body: 'confirmed fixed',
  });
  assertEquals(feedbackLogMessage(event), 'desk replied on report a1b2c3d4');
});

Deno.test('isNotifyWorthy (the emit-site decision): status changes always; replies only non-self', () => {
  // Any actor's status change is notify-worthy: the desk picking a
  // report up is news even though Jeff could have typed it himself.
  assert(
    isNotifyWorthy(
      feedbackStatusChangeEvent('r-1', 'open', 'in_progress', '', 'desk'),
    ),
  );
  assert(
    isNotifyWorthy(
      feedbackStatusChangeEvent('r-1', 'open', 'done', '', 'account'),
    ),
  );
  // Replies: 'desk' is out-of-band (notifies); 'nak' happens in
  // Jeff's own conversation and 'human' is typed by him in the UI -
  // both self, both drawer-only.
  assert(isNotifyWorthy(feedbackReplyEvent('r-1', 'desk', 'x')));
  assert(!isNotifyWorthy(feedbackReplyEvent('r-1', 'nak', 'x')));
  assert(!isNotifyWorthy(feedbackReplyEvent('r-1', 'human', 'x')));
});

Deno.test('close emits the feedback log line on the user log channel', async () => {
  const f = fake({
    gateRow: ADMIN_ROW,
    guardRow: { status: 'open' },
    updateMaybeRow: { id: 'r-1', status: 'wontfix' },
  });
  const lines: unknown[][] = [];
  const orig = console.log;
  console.log = (...args: unknown[]) => lines.push(args);
  try {
    await feedbackTool.execute(
      { op: 'close', report_id: 'r-1', resolution: 'wontfix', note: 'moot' },
      f.ctx,
    );
  } finally {
    console.log = orig;
  }
  assert(
    lines.some((args) =>
      args[0] === '[feedback]' &&
      args[1] === 'report r-1: open -> wontfix'
    ),
    `expected a [feedback] emit, got ${JSON.stringify(lines)}`,
  );
});

Deno.test('reply emits the feedback log line naming the author', async () => {
  const f = fake({ gateRow: ADMIN_ROW, maybeRow: { id: 'r-1' } });
  const lines: unknown[][] = [];
  const orig = console.log;
  console.log = (...args: unknown[]) => lines.push(args);
  try {
    await feedbackTool.execute(
      { op: 'reply', report_id: 'r-1', body: 'still broken' },
      f.ctx,
    );
  } finally {
    console.log = orig;
  }
  assert(
    lines.some((args) =>
      args[0] === '[feedback]' && args[1] === 'nak replied on report r-1'
    ),
    `expected a [feedback] emit, got ${JSON.stringify(lines)}`,
  );
});

Deno.test('read ops (list) emit nothing', async () => {
  const f = fake({ gateRow: ADMIN_ROW, listRows: [] });
  const lines: unknown[][] = [];
  const orig = console.log;
  console.log = (...args: unknown[]) => lines.push(args);
  try {
    await feedbackTool.execute({ op: 'list' }, f.ctx);
  } finally {
    console.log = orig;
  }
  assertEquals(lines.length, 0);
});
