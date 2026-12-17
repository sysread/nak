#!/usr/bin/env node
/*
 * mise run admin-grant -- grant (or list) the feedback tool's
 * administrator allowlist (app_config.admin_user_ids). The allowlist
 * is the only gate the `feedback` combination tool checks at
 * dispatch; it is written ONLY through the service role, which this
 * task is (Management API with your `supabase login` access token).
 *
 *   mise run admin-grant            # interactive: list users, pick one
 *   mise run admin-grant <email>    # non-interactive grant by email
 *   mise run admin-grant --list     # show the current allowlist
 *
 * Works on already-configured projects: the admin_user_ids COLUMN
 * lands via the sync-supabase CI job's schema re-apply on merge to
 * main; the
 * VALUE lands the first time you run this. Never prompts when run
 * without a TTY-capable arg flow - pass the email to stay
 * non-interactive. (There is deliberately NO admin field in
 * `mise run setup`'s config editor; the setup editor's gum inputs
 * cannot carry a uuid list - this task is the only grant path.)
 *
 * SQL via scripts/lib/feedback.mjs (unit-tested): uuid validated by
 * shape before interpolation; the email is matched against the
 * user list read from auth.users, never interpolated raw.
 */
import { banner, bail, ok, info, step, ask, style } from './lib/ui.mjs';
import { readAccessToken, runSql } from './lib/supabase.mjs';
import { loadState } from './lib/state-file.mjs';
import { buildAdminUnionUpsertSql, validateUuid } from './lib/feedback.mjs';

async function linkedRef() {
  if (process.env.SUPABASE_PROJECT_REF?.trim()) {
    return process.env.SUPABASE_PROJECT_REF.trim();
  }
  const state = await loadState();
  const ref = state?.supabase?.projectRef ?? null;
  if (!ref) {
    bail(
      'no Supabase project ref found.',
      'Run `mise run supabase-init` once, or set SUPABASE_PROJECT_REF.'
    );
  }
  return ref;
}

// The Management API query endpoint runs as the postgres role, which
// owns the auth schema - the sync job's trigger DDL on auth.users
// rides the same path. If a hardened project ever revokes that,
// the SELECT below fails loudly and the fallback is the service-role
// recipe in scripts/user-edit.mjs (see the plan's D8).
async function listAuthUsers(ref) {
  const rows = await runSql(
    ref,
    "select id, email from auth.users order by created_at asc limit 100;"
  );
  return Array.isArray(rows) ? rows : [];
}

async function currentAllowlist(ref) {
  const rows = await runSql(
    ref,
    'select admin_user_ids from public.app_config where id = true;'
  );
  const row = Array.isArray(rows) ? rows[0] : null;
  return Array.isArray(row?.admin_user_ids) ? row.admin_user_ids : [];
}

async function main() {
  banner('Nak - feedback admin grant');
  const argv = process.argv.slice(2);

  step(1, 'Resolve project + token');
  const token = await readAccessToken();
  if (!token) {
    bail(
      'No Supabase access token found.',
      'Run `supabase login` (or set SUPABASE_ACCESS_TOKEN), then retry.'
    );
  }
  const ref = await linkedRef();
  ok(`Project ${style.bold(ref)}.`);

  if (argv.includes('--list')) {
    const ids = await currentAllowlist(ref);
    if (ids.length === 0) {
      info('Allowlist is empty - the feedback tool refuses everyone (run this task to grant).');
      return;
    }
    const users = await listAuthUsers(ref);
    for (const id of ids) {
      const u = users.find((x) => x.id === id);
      console.log(`  ${id}  ${u?.email ?? '(email unavailable)'}`);
    }
    return;
  }

  step(2, 'List users');
  const users = await listAuthUsers(ref);
  if (users.length === 0) {
    bail('No users found on this project.');
  }
  for (const u of users) {
    console.log(`  ${u.email ?? '(no email)'}  ${u.id}`);
  }

  step(3, 'Pick the administrator');
  const emailArg = argv.find((a) => !a.startsWith('-'));
  let picked = null;
  if (emailArg) {
    picked = users.find((u) => (u.email ?? '').toLowerCase() === emailArg.toLowerCase());
    if (!picked) bail(`No user with email ${emailArg} on this project.`);
  } else {
    const answer = await ask('Email of the account to grant administrator: ');
    picked = users.find(
      (u) => (u.email ?? '').toLowerCase() === answer.trim().toLowerCase()
    );
    if (!picked) bail(`No user with email ${answer.trim()} on this project.`);
  }
  if (!validateUuid(picked.id)) {
    // Cannot happen for an auth.users row; the guard exists so the
    // builder never sees an unvalidated id.
    bail(`Refusing: user id is not a uuid (${picked.id}).`);
  }

  step(4, 'Upsert the allowlist');
  const sql = buildAdminUnionUpsertSql(picked.id);
  await runSql(ref, sql);
  ok(`Administrator granted: ${picked.email ?? picked.id}`);
  info('The `feedback` tool starts accepting this account on its next dispatch (the gate re-reads per call).');
}

main().catch((err) => {
  bail(err?.message ?? String(err));
});
