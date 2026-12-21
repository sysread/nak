/**
 * Schema pins for the rules autonomous-promotion worker (the judging
 * worker + its four SQL surfaces; plan
 * docs/dev/plans/rules-autonomous-promotion-plan.md, D2).
 *
 * schema.sql has no SQL test harness, so these read the function
 * bodies out of the file the way tests/samskara-backfill-parity.test.ts
 * does: a body extract per function, then content pins on the lines
 * that ARE the behavior. The claim filter (pending + assistant +
 * unpinned + embedded + min-age), the fold's guards and gates, the
 * reaper's collection filters, and the constant parity between the
 * SQL literals and the worker's named constants. The live-SQL behavior
 * itself is exercised by docs/qa/use-cases/rules.md's autonomous-triage
 * section against the running stack.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const schema = readFileSync(join(process.cwd(), 'supabase', 'schema.sql'), 'utf8');
const worker = readFileSync(
  join(process.cwd(), 'supabase', 'functions', 'venice', 'agents', 'rules_judgment.ts'),
  'utf8',
);

/** Extract one function's body: from its signature to the closing `$$;`. */
function fnBody(fn: string): string {
  const start = schema.indexOf(`create or replace function public.${fn}(`);
  expect(start, `function public.${fn} not found in schema.sql`).toBeGreaterThan(0);
  const end = schema.indexOf('$$;', start);
  return schema.slice(start, end);
}

function expectAll(body: string, needles: string[], label: string): void {
  for (const n of needles) {
    expect(body.includes(n), `${label} missing ${JSON.stringify(n)}`).toBe(true);
  }
}

describe('rules judgment columns', () => {
  it('the create body carries the three counters + the claim pair', () => {
    const m = schema.match(/create table if not exists public\.rules \([\s\S]*?\);/);
    expect(m).not.toBeNull();
    const body = m![0];
    expectAll(
      body,
      [
        'judged_attempts int not null default 0',
        'grounded_count int not null default 0',
        'contradicted_count int not null default 0',
        'judgment_claim_holder text',
        'judgment_claim_expires timestamptz',
      ],
      'rules create body',
    );
  });

  it('the alter carries the same five to pre-existing tables', () => {
    const m = schema.match(
      /alter table public\.rules\s*\n\s*add column if not exists[\s\S]*?;/,
    );
    expect(m).not.toBeNull();
    // The FIRST alter after the create is the status backfill; find
    // the judgment one by its first column.
    const idx = schema.indexOf('add column if not exists judged_attempts');
    expect(idx).toBeGreaterThan(0);
    const alter = schema.slice(schema.lastIndexOf('alter table public.rules', idx), idx + 400);
    expectAll(
      alter,
      [
        'add column if not exists judged_attempts int not null default 0',
        'add column if not exists grounded_count int not null default 0',
        'add column if not exists contradicted_count int not null default 0',
        'add column if not exists judgment_claim_holder text',
        'add column if not exists judgment_claim_expires timestamptz',
      ],
      'rules judgment alter',
    );
  });
});

describe('rules_claim_next_pending_judgment (the claim filter)', () => {
  const body = fnBody('rules_claim_next_pending_judgment');

  it('claims only pending, assistant-authored, unpinned, embedded rows', () => {
    expectAll(
      body,
      ["r.status = 'pending'", "r.last_author = 'assistant'", 'r.judged_attempts < p_budget', 'r.embedding is not null'],
      'claim filter',
    );
  });

  it('the min-age gate: a rule younger than 48h is not a judging candidate', () => {
    expect(body.includes("r.created_at < now() - interval '48 hours'")).toBe(true);
  });

  it('oldest-first, lock-safe, claim-stamped, service-role only', () => {
    expectAll(
      body,
      ['order by r.created_at asc', 'for update skip locked', 'judgment_claim_holder = p_holder_id', 'make_interval(secs => p_ttl_seconds)'],
      'claim mechanics',
    );
    expect(body.includes('security definer')).toBe(true);
    expect(schema).toMatch(/revoke all on function public\.rules_claim_next_pending_judgment\(text, int, int\)/);
    expect(schema).toMatch(/grant execute on function public\.rules_claim_next_pending_judgment\(text, int, int\)\s+to service_role/);
  });
});

describe('rules_judgment_candidates (retrieval)', () => {
  const body = fnBody('rules_judgment_candidates');

  it('matches the situation embedding against substrate, centered by the rules mean', () => {
    expectAll(
      body,
      ['public.samskara_substrate', 'public._rules_centering_mean', '(sub.query_embedding - m.v) <=> (ru.embedding - m.v)'],
      'retrieval register',
    );
  });

  it('low noise floor by default, top-k by rank', () => {
    expect(body.includes('p_floor real default 0.05')).toBe(true);
    expect(body.includes('>= p_floor')).toBe(true);
    expect(body.includes('order by cosine desc')).toBe(true);
  });

  it('carries the donor exclusions (48h, >=2 user rounds, live user message) and skips the birthplace one', () => {
    expectAll(
      body,
      ["sub.created_at < now() - interval '48 hours'", "m2.role = 'user'", 'length(btrim(msg.content)) > 0'],
      'retrieval exclusions',
    );
    // Deliberate divergence from samskara_backfill_candidates: no
    // birthplace exclusion (rules carry no thread provenance).
    expect(body.includes('birthplace')).toBe(false);
  });

  it('is service-role only', () => {
    expect(schema).toMatch(/revoke all on function public\.rules_judgment_candidates\(uuid, int, uuid, real\)/);
    expect(schema).toMatch(/grant execute on function public\.rules_judgment_candidates\(uuid, int, uuid, real\)\s+to service_role/);
  });
});

describe('rules_judgment_pool_state (the empty-fetch discriminator)', () => {
  const body = fnBody('rules_judgment_pool_state');

  it('rounds_total keeps the 48h age gate; rounds_embedded adds the embedding filter', () => {
    // Two age-gated counts; the embedding filter appears once (the
    // embedded count only).
    const ageGates = body.match(/sub\.created_at < now\(\) - interval '48 hours'/g) ?? [];
    expect(ageGates.length).toBe(2);
    expect((body.match(/query_embedding is not null/g) ?? []).length).toBe(1);
  });

  it('is service-role only', () => {
    expect(schema).toMatch(/revoke all on function public\.rules_judgment_pool_state\(uuid\)/);
    expect(schema).toMatch(/grant execute on function public\.rules_judgment_pool_state\(uuid\)\s+to service_role/);
  });
});

describe('rules_apply_judgment (the fold + gate)', () => {
  const body = fnBody('rules_apply_judgment');

  it('the fold is claim-guarded AND status/author-guarded', () => {
    expectAll(
      body,
      [
        "r.status = 'pending'",
        "r.last_author = 'assistant'",
        'r.judgment_claim_holder = p_holder_id',
        'r.judgment_claim_expires > now()',
      ],
      'fold guards',
    );
    // A voided fold reports 'void' - the worker counts it, the row
    // sits in human-review exile.
    expect(body.includes("return 'void'")).toBe(true);
  });

  it('advances attempts by every judged exchange and releases the claim', () => {
    expectAll(
      body,
      [
        'grounded_count = r.grounded_count + p_grounded',
        'contradicted_count = r.contradicted_count + p_contradicted',
        'judged_attempts = r.judged_attempts + p_grounded + p_contradicted + p_not_engaged',
        'judgment_claim_holder = null',
      ],
      'fold bookkeeping',
    );
  });

  it('the gate fires on pool exhaustion or a spent budget', () => {
    expect(body.includes('v_exhausted := p_pool_exhausted or v_attempts >= 8')).toBe(true);
  });

  it('ACTIVATE: grounded >= 2, contradicted = 0 -> status active + changelog inside the RPC', () => {
    expectAll(
      body,
      ['v_grounded >= 2', 'v_contradicted = 0', "set status = 'active'", 'Auto-promoted: grounded in ', "kind, statement_at_change"],
      'activate branch',
    );
    // The promotion stamps the statement length on BOTH sides (the
    // promotion-stamp contract).
    expect(body.includes('length(statement), length(statement)')).toBe(true);
  });

  it('KILL: contradicted >= 2, grounded = 0 -> hard DELETE + snapshot changelog, not declined', () => {
    expectAll(
      body,
      ['v_contradicted >= 2', 'v_grounded = 0', 'delete from public.rules where id = p_rule_id', 'Auto-deleted: contradicted in '],
      'delete branch',
    );
    // rule_id null (the deleteOp shape): the changelog insert selects
    // a null rule_id so the audit row survives the delete.
    expect(body.includes("select user_id, null::uuid, 'delete'")).toBe(true);
    expect(body.includes('length(statement), 0')).toBe(true);
  });

  it('PIN: mixed or thin evidence forces the attempts to the budget, no verdict', () => {
    expectAll(body, ['set judged_attempts = 8', 'else'], 'pin branch');
  });

  it('returns the gate outcome as text; service-role only', () => {
    expect(body.includes("return 'folded'")).toBe(true);
    expect(body.includes("return 'activated'")).toBe(true);
    expect(body.includes("return 'deleted'")).toBe(true);
    expect(body.includes("return 'pinned'")).toBe(true);
    expect(schema).toMatch(/revoke all on function public\.rules_apply_judgment\(uuid, text, int, int, int, boolean\)/);
    expect(schema).toMatch(/grant execute on function public\.rules_apply_judgment\(uuid, text, int, int, int, boolean\)\s+to service_role/);
  });
});

describe('rules_reap_never_evidenced (the reaper)', () => {
  const body = fnBody('rules_reap_never_evidenced');

  it('collects ALL pinned pending assistant-authored rows past the 30-day grace with a free claim', () => {
    expectAll(
      body,
      [
        "status = 'pending'",
        // The reaper never disposes a row the human last wrote (the
        // fold guard's exile is permanent until the drawer acts).
        "last_author = 'assistant'",
        'judged_attempts >= 8',
        'judgment_claim_expires is null',
        'v_grace_days constant int := 30',
        'make_interval(days => v_grace_days)',
      ],
      'reaper filters',
    );
  });

  it('each delete lands a snapshot changelog row inside the same pass', () => {
    expectAll(
      body,
      ["'Never evidenced: reaped after 30 days pending'", "null::uuid, 'delete'", 'delete from public.rules where id = r.id'],
      'reaper changelog',
    );
  });

  it('is service-role only', () => {
    expect(schema).toMatch(/revoke all on function public\.rules_reap_never_evidenced\(\)/);
    expect(schema).toMatch(/grant execute on function public\.rules_reap_never_evidenced\(\)\s+to service_role/);
  });
});

describe('worker/schema constant parity', () => {
  it('ATTEMPT_BUDGET is identical across the worker, the claim default, and the fold gate', () => {
    const m = worker.match(/export const ATTEMPT_BUDGET = (\d+);/);
    expect(m).not.toBeNull();
    const budget = Number(m![1]);
    expect(budget).toBe(8);
    expect(fnBody('rules_claim_next_pending_judgment')).toMatch(/p_budget int default 8/);
    const fold = fnBody('rules_apply_judgment');
    expect(fold).toMatch(/v_attempts >= 8/);
    expect(fold).toMatch(/set judged_attempts = 8/);
  });

  it('MIN_AGE_HOURS matches the schema 48-hour intervals (claim, retrieval, pool state)', () => {
    const m = worker.match(/export const MIN_AGE_HOURS = (\d+);/);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBe(48);
    expect(fnBody('rules_claim_next_pending_judgment')).toMatch(/interval '48 hours'/);
    expect(fnBody('rules_judgment_candidates')).toMatch(/interval '48 hours'/);
    expect(fnBody('rules_judgment_pool_state')).toMatch(/interval '48 hours'/);
  });

  it('MIN_GROUNDED matches the fold activation floor', () => {
    const m = worker.match(/export const MIN_GROUNDED = (\d+);/);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBe(2);
    expect(fnBody('rules_apply_judgment')).toMatch(/v_grounded >= 2/);
  });

  it('CLAIMS_PER_TICK is 4 (the confirmed drain pace)', () => {
    expect(worker).toMatch(/export const CLAIMS_PER_TICK = 4;/);
  });
});
