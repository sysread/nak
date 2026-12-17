#!/usr/bin/env node
// mise run restore — restore a Supabase project from a backup archive.
//
//   mise run restore --help                full help (source picker, target
//                                          precedence, non-interactive env)
//
// Target selection (same as backup; --local/--prod flag beats
// NAK_TARGET, which beats the local default - see
// scripts/lib/target.mjs):
//   local  (default) - the local Supabase stack. Wipes and
//   restarts the stack before applying the backup.
//   linked - the linked cloud project. DANGEROUS: drops the
//   public schema and truncates auth.users before applying the backup.
//   Requires explicit confirmation.
//
// Restore flow:
//   1. Choose a backup SOURCE (gum: LOCAL or PCLOUD), then a backup
//      archive from that source.
//      LOCAL  — the existing gum picker over backups/ in the repo root
//               (gitignored; the plain <timestamp>-<target>.tar.gz
//               archives that `mise run backup` writes).
//               Non-interactive: NAK_BACKUP=<filename>.
//      PCLOUD — list the remote nak-backups folder (rclone lsjson on
//               pcloud:nak-backups), gum filter over the names,
//               download the .age file, decrypt it into backups/, and
//               continue on the decrypted archive. Needs `mise run
//               backup --auth` to have run once (OAuth + age key).
//               Non-interactive: NAK_BACKUP_SOURCE=pcloud +
//               NAK_BACKUP=<name> (with or without .age).
//      The same target-suffix rule filters BOTH listings, so a linked
//      archive still cannot be restored to local and vice versa.
//   2. Extract to a temp directory.
//   3. (Local) Stop + restart the stack for a clean slate.
//      (Linked) Drop public schema, truncate auth.users.
//   4. Apply schema dump (pg_dump --schema-only output).
//   5. Apply data dump (pg_dump --data-only output).
//   6. Apply storage.sql (repo schema.sql — recreates storage policies
//      and bucket definitions that pg_dump excludes).
//   7. Upload storage objects to each bucket.
//   8. Clean up the temp directory.
//   9. Vault secrets: the pg_cron fleet reads two vault secrets at
//      dispatch time (project_url, service_role_key) that pg_dump does
//      not carry. Walks the operator through re-seeding any that are
//      missing so the fleet works on its first tick. Skippable.
//
// Post-restore: redeploy edge functions with `mise run functions-deploy`.
// Auth config rides in the archive as auth-config.json (linked backups)
// but is not applied automatically - re-apply via the dashboard or the
// Management API if the restored project needs the source project's
// email templates / provider settings.
//
// Vault-seed env vars (non-interactive use; the same pattern as
// NAK_TARGET / NAK_BACKUP):
//   NAK_VAULT_ENABLE=1            enable supabase_vault without asking
//                                 (only relevant when it is not installed)
//   NAK_VAULT_PROJECT_URL         value for the project_url secret
//   NAK_VAULT_SERVICE_ROLE_KEY    value for the service_role_key secret
// Values passed via env are never echoed; interactive entry is muted
// (no echo) as well. Secret values are never printed anywhere.
import { rmSync, existsSync, readFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runInherit, runCapture, which } from './lib/shell.mjs';
import { banner, step, info, ok, warn, bail, confirm, ask, hint, style } from './lib/ui.mjs';
import { gumAvailable, gumChoose, gumFilter } from './lib/gum.mjs';
import { runSql } from './lib/supabase.mjs';
import { loadState } from './lib/state-file.mjs';
import * as rclone from './lib/rclone.mjs';
import {
  filterArchivesForTarget,
  listLocalArchives,
  pickRestoreSource,
  normalizeRemoteArchiveName,
  displayArchiveName,
} from './lib/pcloud-backup.mjs';
import { defaultKeyFilePath, decryptFile } from './lib/age.mjs';
import { resolveTarget, targetStatusLine, checkTargetViability } from './lib/target.mjs';
import {
  VAULT_SECRETS,
  vaultSecretsPresentSql,
  seedVaultSecretsSql,
  parseSecretNames,
  parseVerifiedNames,
  verifySecretsSql,
} from './lib/vault-secrets.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const BACKUPS_DIR = join(REPO_ROOT, 'backups');

const args = process.argv.slice(2);

// The full help. Carries what mise's rendered spec help cannot: the
// source picker, the target precedence and safety rule, the
// non-interactive env forms, and where archives live.
const HELP = `mise run restore - restore a Supabase project from a backup archive

Usage: mise run restore [--local | --prod]

Backup source (picked first):
  LOCAL    The backups/ folder in the repo root (the plain
           <timestamp>-<target>.tar.gz archives that "mise run
           backup" writes)
  PCLOUD   The pcloud:nak-backups remote, listed via rclone; the
           picked archive is downloaded and decrypted into
           backups/ first. Needs "mise run backup --auth" to have
           run once (OAuth + age key).

Backup target (at most one):
  --local    The local dev stack: wiped and restarted, then restored.
  --prod     The linked cloud project: DANGEROUS. Drops the public
             schema and truncates auth.users before applying the
             backup; requires explicit confirmation.
  Precedence: --local/--prod flag beats the NAK_TARGET env var
  (local | linked), which beats the default (local). The same
  target-suffix rule filters both source listings, so a linked
  archive can never be restored to local and vice versa.

Non-interactive (skips the pickers):
  NAK_BACKUP_SOURCE=local|pcloud   pick the source
  NAK_BACKUP=<name>                pick the archive

Archives live in backups/ locally and, once pushed, on the
pcloud:nak-backups remote.`;

// Help wins over everything - even malformed flag combinations - and
// runs before the target is resolved or anything is touched.
if (args.includes('--help') || args.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}

// --linked was retired one day after it shipped: reject it loudly so
// muscle memory (and old notes) get the new name, instead of walking
// into the picker. NAK_TARGET=linked is unchanged.
if (args.includes('--linked')) {
  bail('--linked was renamed to --prod', 'Use --prod (same behavior: targets the linked cloud project). NAK_TARGET=linked is unchanged.');
}

// Flags reach us two ways (same as scripts/backup-cli.mjs): through
// mise, the task's usage spec makes mise consume --local/--prod -
// argv stays empty and each arrives as a usage_* env var; directly,
// argv is the only source. Collect from both and rebuild argv so
// resolveTarget below sees the effective flags either way - and the
// target echo still credits the flag instead of naming a NAK_TARGET
// that was never set.
const flagGiven = (name, envName) =>
  args.includes(name) || process.env[envName] === 'true';
const flags = [
  ['--local', 'usage_local'],
  ['--prod', 'usage_prod'],
]
  .filter(([name, envName]) => flagGiven(name, envName))
  .map(([name]) => name);
process.argv = [process.argv[0], process.argv[1], ...flags];

// Bucket names are not hardcoded — restore reads them from the
// backup's manifest or discovers them from the extracted storage/
// directory. This prevents drift if buckets are added or removed
// between backup and restore time.

const parsedTarget = resolveTarget({ argv: process.argv.slice(2), env: process.env });
if (!parsedTarget.ok) bail(parsedTarget.message, parsedTarget.recovery);
const target = parsedTarget.target;
const targetFlag = `--${target}`;
const targetLabel = target === 'linked' ? 'LINKED CLOUD PROJECT' : 'local stack';

// ---------------------------------------------------------------------------
// Vault secrets for the pg_cron fleet.
//
// The dispatch functions in supabase/schema.sql (every cron-driven sweep)
// read exactly two vault secrets by name at POST time and send them over
// pg_net. The vault schema is extension-owned, so pg_dump never carries
// its rows: every restore starts with an empty vault and a silent fleet
// (the dispatchers no-op until both secrets exist). Names and purposes
// live in scripts/lib/vault-secrets.mjs along with the SQL builders and
// result parsers; values are collected muted (no echo) or read from env
// and are never printed, logged, or written anywhere.
// ---------------------------------------------------------------------------

// Run one SQL statement (or batch) against the restored target. Secrets
// reach psql through stdin (never argv, which `ps` exposes) and the
// Management API through its HTTPS body; nothing lands on disk.
async function pgQuery(sql) {
  if (target === 'local') {
    const res = await runCapture('psql', [
      '-h', '127.0.0.1', '-p', '54322', '-U', 'postgres',
      '-X', '-q', '-tA', '-v', 'ON_ERROR_STOP=1', '-f', '-',
    ], { env: { ...process.env, PGPASSWORD: 'postgres' }, input: sql });
    return { ok: res.code === 0, stdout: res.stdout, stderr: res.stderr };
  }
  try {
    const ref =
      process.env.SUPABASE_PROJECT_REF?.trim() ||
      (await loadState())?.supabase?.projectRef;
    if (!ref) {
      return { ok: false, stdout: '', stderr: 'no project ref (SUPABASE_PROJECT_REF or .nak/state.json)' };
    }
    const rows = await runSql(ref, sql);
    return { ok: true, stdout: rows, stderr: '' };
  } catch (err) {
    return { ok: false, stdout: '', stderr: String(err.message ?? err) };
  }
}

const PRESENCE_SQL = vaultSecretsPresentSql();

// Returns true when the step is complete (seeded or nothing to do), false
// when it was skipped (operator choice or missing input). Never fatal:
// the restore itself already succeeded by the time this runs.
async function runVaultSeedStep() {
  let presence = await pgQuery(PRESENCE_SQL);
  if (!presence.ok && /vault/i.test(presence.stderr)) {
    // vault not installed: hosted projects ship with supabase_vault
    // enabled, so this is normally a local-stack state (where the cron
    // shim drives the fleet instead). Enabling it is a real state
    // change, so it defaults to no and needs a TTY or NAK_VAULT_ENABLE.
    info('supabase_vault is not installed on this target');
    info('The pg_cron fleet no-ops until vault exists and the secrets are seeded');
    const enable =
      process.env.NAK_VAULT_ENABLE === '1' ||
      (process.stdin.isTTY && (await confirm('Enable supabase_vault and seed the cron secrets?', { default: false })));
    if (!enable) {
      hint('Skip is fine: seed later via `mise run supabase-init` or the Supabase dashboard');
      return false;
    }
    presence = await pgQuery('create extension if not exists supabase_vault;\nselect vault.create_extension();');
    if (!presence.ok) {
      warn(`Could not enable supabase_vault (non-fatal): ${presence.stderr.trim().slice(0, 200)}`);
      return false;
    }
    ok('supabase_vault enabled');
    presence = await pgQuery(PRESENCE_SQL);
    if (!presence.ok) {
      warn(`Could not inspect vault secrets (non-fatal): ${presence.stderr.trim().slice(0, 200)}`);
      return false;
    }
  } else if (!presence.ok) {
    warn(`Could not inspect vault secrets (non-fatal): ${presence.stderr.trim().slice(0, 200)}`);
    hint('Seed by hand if needed: vault.secrets names "project_url" and "service_role_key" (see mise run supabase-init)');
    return false;
  }

  const existing = parseSecretNames(presence);
  const missing = VAULT_SECRETS.filter((s) => !existing.has(s.name));
  if (missing.length === 0) {
    ok(`Vault secrets present: ${VAULT_SECRETS.map((s) => s.name).join(', ')}`);
    return true;
  }

  // Explain what is missing (names + purposes only) before asking.
  warn(`Vault secrets missing after restore: ${missing.map((s) => s.name).join(', ')}`);
  for (const s of missing) info(`${s.name} - ${s.purpose}`);

  const envUrl = process.env.NAK_VAULT_PROJECT_URL?.trim();
  const envKey = process.env.NAK_VAULT_SERVICE_ROLE_KEY?.trim();
  const needPrompt = missing.some((s) => (s.name === 'project_url' ? !envUrl : !envKey));
  if (needPrompt && !process.stdin.isTTY) {
    info('Non-interactive session: skipping the vault-seed walk');
    hint('Re-run with NAK_VAULT_PROJECT_URL and NAK_VAULT_SERVICE_ROLE_KEY set, or seed via `mise run supabase-init`');
    return false;
  }
  if (needPrompt && !(await confirm('Seed the missing vault secrets now?', { default: true }))) {
    hint('Skip is fine: seed later via `mise run supabase-init` or the Supabase dashboard');
    return false;
  }

  // Collect values. Env-provided values win (never echoed); prompts are
  // muted via ui.mjs askSecret (readline output points at a sink, so
  // even asterisks never reach the terminal).
  const values = {};
  for (const s of missing) {
    const envName =
      s.name === 'project_url' ? 'NAK_VAULT_PROJECT_URL' : 'NAK_VAULT_SERVICE_ROLE_KEY';
    const fromEnv = envName === 'NAK_VAULT_PROJECT_URL' ? envUrl : envKey;
    if (fromEnv) {
      values[s.name] = fromEnv;
      continue;
    }
    if (s.name === 'service_role_key') {
      values[s.name] = (
        await ask(
          `Paste the ${s.name} value (input is hidden)`,
          { secret: true }
        )
      ).trim();
    } else {
      values[s.name] = (
        await ask(`Enter the ${s.name} (${s.purpose})`, {
          default: target === 'local' ? s.localDefault : '',
        })
      ).trim();
    }
  }
  const empties = VAULT_SECRETS.filter((s) => missing.includes(s) && !values[s.name]);
  if (empties.length > 0) {
    warn(`No value entered for: ${empties.map((s) => s.name).join(', ')} - nothing seeded`);
    return false;
  }

  const seeded = await pgQuery(seedVaultSecretsSql(values));
  if (!seeded.ok) {
    warn(`Vault seed failed (non-fatal): ${seeded.stderr.trim().slice(0, 200)}`);
    hint('Seed by hand if needed: vault.secrets names "project_url" and "service_role_key" (see mise run supabase-init)');
    return false;
  }

  // Verify by presence and decryptability, never by value. A positive
  // length from vault.decrypted_secrets means the secret is readable.
  const check = await pgQuery(verifySecretsSql());
  if (check.ok && parseVerifiedNames(check).length === missing.length) {
    ok(`Vault secrets seeded: ${missing.map((s) => s.name).join(', ')}`);
    return true;
  }
  warn('Vault seed ran but verification could not confirm every secret (non-fatal)');
  return false;
}

banner(`Nak — restore (${targetLabel})`);

// State the resolved target, then prove it is reachable before any
// work - the same contract backup follows (see scripts/lib/target.mjs).
// Restore's local path needs the stack up too: it stops and restarts
// it for a clean slate, which requires a stack to start.
info(targetStatusLine(parsedTarget));
const viability = await checkTargetViability({ target, command: 'restore' });
if (!viability.ok) bail(viability.message, viability.recovery);

// Preflight.
if (!(await which('supabase'))) {
  bail('supabase CLI not found', 'Run through mise (mise run restore) or install the CLI.');
}

// ---------------------------------------------------------------------------
// Step 1: backup source + archive. LOCAL reads the plain archives in
// backups/; PCLOUD lists the remote nak-backups folder, downloads and
// decrypts the picked archive, then hands back the same plain name.
// Both listings pass through the SAME target-suffix filter
// (filterArchivesForTarget), so a linked archive cannot be restored
// to local and vice versa no matter where it lives.
// ---------------------------------------------------------------------------

// Numbered-list fallback when gum is unavailable or stdin is not a
// TTY (gum opens /dev/tty directly and fails on piped stdin).
async function pickFromList(header, items) {
  console.log(`  ${header}`);
  items.forEach((f, i) => console.log(`    ${i + 1}. ${f}`));
  const answer = await import('node:readline/promises').then((rl) => {
    const r = rl.createInterface({ input: process.stdin, output: process.stdout });
    return r.question('  Pick a number: ').then((a) => { r.close(); return a; });
  });
  const idx = parseInt(answer, 10) - 1;
  if (isNaN(idx) || idx < 0 || idx >= items.length) {
    bail('Invalid selection.');
  }
  return items[idx];
}

async function chooseLocalArchive() {
  if (!existsSync(BACKUPS_DIR)) {
    bail('No backups/ directory found', 'Run `mise run backup` first.');
  }
  // Newest first (timestamp prefix sorts chronologically). The
  // target-suffix filter keeps a local backup from ever being offered
  // to a linked restore (or vice versa).
  const archives = listLocalArchives(BACKUPS_DIR, target);
  if (archives.length === 0) {
    bail(`No ${target} backup archives found in backups/`, 'Run `mise run backup` first.');
  }

  // NAK_BACKUP env var allows non-interactive archive selection
  // (useful for scripts and testing). Set it to the filename in
  // backups/.
  if (process.env.NAK_BACKUP) {
    const chosen = process.env.NAK_BACKUP;
    if (!archives.includes(chosen)) {
      bail(`NAK_BACKUP="${chosen}" not found in backups/`);
    }
    ok(`Selected (via NAK_BACKUP): ${chosen}`);
    return chosen;
  }
  const canGum = await gumAvailable();
  if (canGum && process.stdin.isTTY) {
    // gum choose: header text, then the archive list. gum prints the
    // chosen value to stdout.
    const picked = await gumChoose('Select a backup (newest first):', archives);
    if (!picked) bail('No backup selected.');
    return picked;
  }
  return pickFromList('Available backups (newest first):', archives);
}

async function choosePcloudArchive() {
  const remoteBase = rclone.remoteBase();
  const listed = await rclone.listRemoteDir(remoteBase);
  if (listed.code !== 0 || listed.entries === null) {
    bail(
      `Could not list ${remoteBase} (exit ${listed.code})`,
      `${listed.stderr.trim().slice(0, 300) || 'unknown rclone error'} - if this is an OAuth failure, run \`mise run backup --auth\` once`,
    );
  }
  // Remote files carry .age; the picker shows plain archive names
  // (what the operator knows from backups/).
  const remoteArchives = filterArchivesForTarget(
    listed.entries.filter((e) => !e.isDir).map((e) => e.path),
    target,
  );
  if (remoteArchives.length === 0) {
    bail(`No ${target} archives found on ${remoteBase}`, 'Run `mise run backup --push` first.');
  }

  let remoteFile;
  if (process.env.NAK_BACKUP) {
    remoteFile = normalizeRemoteArchiveName(process.env.NAK_BACKUP);
    if (!remoteArchives.includes(remoteFile)) {
      bail(`NAK_BACKUP="${process.env.NAK_BACKUP}" not found on ${remoteBase}`);
    }
  } else {
    const canGum = await gumAvailable();
    if (canGum && process.stdin.isTTY) {
      const shown = await gumFilter(
        `Select a backup from ${remoteBase} (newest first):`,
        remoteArchives.map(displayArchiveName),
      );
      if (!shown) bail('No backup selected.');
      remoteFile = normalizeRemoteArchiveName(shown);
    } else {
      const shown = await pickFromList(
        `Available backups on ${remoteBase} (newest first):`,
        remoteArchives.map(displayArchiveName),
      );
      remoteFile = normalizeRemoteArchiveName(shown);
    }
  }

  // Download, decrypt, drop the .age. After this the flow continues
  // on the plain archive exactly as if it were local.
  info(`Downloading ${displayArchiveName(remoteFile)} from ${remoteBase}`);
  mkdirSync(BACKUPS_DIR, { recursive: true });
  const agePath = join(BACKUPS_DIR, remoteFile);
  const plainName = displayArchiveName(remoteFile);
  const plainPath = join(BACKUPS_DIR, plainName);
  {
    const { code, stderr } = await runCapture(rclone.rcloneBin(), [
      'copyto', `${remoteBase}/${remoteFile}`, agePath,
    ]);
    if (code !== 0) {
      bail(`Download failed (exit ${code})`, stderr.trim().slice(0, 300));
    }
  }
  const keyFile = process.env.NAK_AGE_KEY_FILE || defaultKeyFilePath();
  if (!existsSync(keyFile)) {
    bail(
      `age private key not found: ${keyFile}`,
      'The pCloud archive is encrypted; restore the private key from 1Password (or run `mise run backup --auth` where the key exists).',
    );
  }
  info('Decrypting (age)');
  {
    const dec = await decryptFile(keyFile, agePath, plainPath);
    if (!dec.ok) {
      unlinkSync(agePath);
      bail('Decryption failed', `${dec.stderr.trim().slice(0, 300)} - a wrong or corrupt key file is the usual cause`);
    }
  }
  unlinkSync(agePath);
  ok(`Archive ready: ${plainName}`);
  return plainName;
}

// --- Step 1: Choose a backup source and archive ---
step(1, 'Choose a backup source and archive');

const hasLocal = listLocalArchives(BACKUPS_DIR, target).length > 0;
let hasRemote = false;
if (await which(rclone.rcloneBin())) {
  const listed = await rclone.listRemoteDir(rclone.remoteBase());
  hasRemote =
    listed.code === 0 &&
    Array.isArray(listed.entries) &&
    filterArchivesForTarget(listed.entries.filter((e) => !e.isDir).map((e) => e.path), target).length > 0;
}

const pick = pickRestoreSource({
  // NAK_BACKUP without an explicit source keeps its documented
  // meaning: the filename in backups/ (local).
  envSource: process.env.NAK_BACKUP_SOURCE ?? (process.env.NAK_BACKUP ? 'local' : undefined),
  hasLocal,
  hasRemote,
  isTTY: process.stdin.isTTY === true,
});
if (pick.error) {
  bail(
    pick.error,
    'Set NAK_BACKUP_SOURCE=local|pcloud (plus NAK_BACKUP=<name> for non-interactive picks), or run `mise run backup --push` to fill the remote.',
  );
}
let source = pick.source;
if (source === 'ask') {
  const canGum = await gumAvailable();
  if (canGum) {
    const picked = await gumChoose('Restore backups from:', ['LOCAL', 'PCLOUD']);
    if (!picked) bail('No source selected.');
    source = picked === 'PCLOUD' ? 'pcloud' : 'local';
  } else {
    source = (await pickFromList('Restore backups from:', ['LOCAL', 'PCLOUD'])).toLowerCase();
  }
}
info(`Source: ${source === 'pcloud' ? `PCLOUD (${rclone.remoteBase()})` : 'LOCAL (backups/)'}`);

const chosenArchive = source === 'pcloud' ? await choosePcloudArchive() : await chooseLocalArchive();
const archivePath = join(BACKUPS_DIR, chosenArchive);
ok(`Selected: ${chosenArchive}`);

// --- Step 2: Extract ---
step(2, 'Extracting archive');
const extractedName = chosenArchive.replace(/\.tar\.gz$/, '');
const workDir = join(BACKUPS_DIR, extractedName);
{
  const { code, stderr } = await runCapture('tar', [
    '-xzf', archivePath, '-C', BACKUPS_DIR,
  ]);
  if (code !== 0) bail(`Extraction failed (exit ${code})`, stderr.slice(0, 500));
  if (!existsSync(workDir)) {
    bail(`Expected extracted directory not found: ${workDir}`);
  }
  ok('Extracted');
}

// Read manifest if present.
let manifest = null;
{
  const manifestPath = join(workDir, 'manifest.json');
  if (existsSync(manifestPath)) {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    info(`Backup created: ${manifest.created || 'unknown'}`);
    info(`Backup target:  ${manifest.target || 'unknown'}`);
  }
}

// --- Step 3: Prepare target database ---
if (target === 'linked') {
  step(3, 'WARNING: preparing linked cloud project');
  warn('This will DROP the public schema and TRUNCATE auth.users on the');
  warn('linked cloud project. All production data will be replaced.');
  warn('');
  const sure = await confirm('Are you absolutely sure?');
  if (!sure) bail('Restore cancelled.');
  const really = await confirm('Last chance — confirm production wipe?');
  if (!really) bail('Restore cancelled.');

  info('Dropping public schema...');
  const { code, stderr } = await runCapture('supabase', [
    'db', 'query', targetFlag,
    '-c', 'drop schema public cascade; create schema public;',
  ]);
  if (code !== 0) {
    bail('Failed to drop public schema', stderr.slice(0, 500));
  }
  ok('Public schema dropped and recreated');

  info('Truncating auth.users...');
  const { code: tCode, stderr: tErr } = await runCapture('supabase', [
    'db', 'query', targetFlag,
    '-c', 'truncate table auth.users cascade;',
  ]);
  if (tCode !== 0) {
    // Non-fatal: the data dump uses session_replication_role = replica
    // and may handle duplicates. But truncating avoids conflicts.
    warn(`auth.users truncate failed (non-fatal): ${tErr.trim().slice(0, 200)}`);
  } else {
    ok('auth.users truncated');
  }
} else {
  step(3, 'Resetting local stack');
  info('Stopping local stack (wiping all data)...');
  await runInherit('supabase', ['stop', '--no-backup']);

  info('Starting fresh local stack...');
  // supabase start can take a while (image pulls on first run). Inherit
  // stdio so the developer sees progress.
  await runInherit('supabase', ['start']);
  ok('Fresh local stack ready');
}

// --- Step 4: Apply schema dump ---
step(4, 'Applying schema dump');
{
  const schemaPath = join(workDir, 'schema.sql');
  if (!existsSync(schemaPath)) bail('schema.sql not found in backup.');

  if (target === 'local') {
    // Direct psql to the local Postgres (faster than the Management API).
    info('psql -h 127.0.0.1 -p 54322 -U postgres < schema.sql');
    const { code, stderr } = await runCapture('psql', [
      '-h', '127.0.0.1', '-p', '54322', '-U', 'postgres',
      '-f', schemaPath,
    ], { env: { ...process.env, PGPASSWORD: 'postgres' } });
    if (code !== 0) {
      bail('Schema apply failed', stderr.slice(0, 500));
    }
  } else {
    info('supabase db query --linked -f schema.sql');
    const { code, stderr } = await runCapture('supabase', [
      'db', 'query', targetFlag, '-f', schemaPath,
    ]);
    if (code !== 0) bail('Schema apply failed', stderr.slice(0, 500));
  }
  ok('Schema applied');
}

// --- Step 5: Apply data dump ---
step(5, 'Applying data dump');
{
  const dataPath = join(workDir, 'data.sql');
  if (!existsSync(dataPath)) bail('data.sql not found in backup.');

  if (target === 'local') {
    info('psql -h 127.0.0.1 -p 54322 -U postgres < data.sql');
    const { code, stderr } = await runCapture('psql', [
      '-h', '127.0.0.1', '-p', '54322', '-U', 'postgres',
      '-f', dataPath,
    ], { env: { ...process.env, PGPASSWORD: 'postgres' } });
    if (code !== 0) {
      bail('Data apply failed', stderr.slice(0, 500));
    }
  } else {
    info('supabase db query --linked -f data.sql');
    const { code, stderr } = await runCapture('supabase', [
      'db', 'query', targetFlag, '-f', dataPath,
    ]);
    if (code !== 0) bail('Data apply failed', stderr.slice(0, 500));
  }
  ok('Data applied');
}

// --- Step 6: Apply storage.sql (repo schema.sql — storage policies) ---
step(6, 'Applying storage policies (storage.sql)');
{
  const storageSchemaPath = join(workDir, 'storage.sql');
  if (!existsSync(storageSchemaPath)) {
    warn('storage.sql not found in backup — storage policies will be missing.');
    warn('Run `mise run sync` to apply them from the repo.');
  } else {
    if (target === 'local') {
      info('psql < storage.sql');
      const { code, stderr } = await runCapture('psql', [
        '-h', '127.0.0.1', '-p', '54322', '-U', 'postgres',
        '-f', storageSchemaPath,
      ], { env: { ...process.env, PGPASSWORD: 'postgres' } });
      if (code !== 0) {
        // Non-fatal: the main schema and data are already applied.
        // Storage policies are important but not data-loss-critical.
        warn(`storage.sql apply had errors (non-fatal): ${stderr.trim().slice(0, 200)}`);
        warn('Run `mise run sync` to apply storage policies from the repo.');
      } else {
        ok('Storage policies applied');
      }
    } else {
      info('supabase db query --linked -f storage.sql');
      const { code, stderr } = await runCapture('supabase', [
        'db', 'query', targetFlag, '-f', storageSchemaPath,
      ]);
      if (code !== 0) {
        warn(`storage.sql apply had errors (non-fatal): ${stderr.trim().slice(0, 200)}`);
        warn('Run `mise run sync` to apply storage policies from the repo.');
      } else {
        ok('Storage policies applied');
      }
    }
  }
}

// --- Step 7: Upload storage objects ---
step(7, 'Uploading storage objects');
// Discover buckets from the extracted backup: prefer the manifest's
// list, fall back to subdirectories of storage/. This handles
// backups made before/after bucket changes without a hardcoded list.
const storageRoot = join(workDir, 'storage');
let restoreBuckets = [];
if (manifest?.buckets && Array.isArray(manifest.buckets)) {
  restoreBuckets = manifest.buckets;
} else if (existsSync(storageRoot)) {
  const { readdirSync } = await import('node:fs');
  restoreBuckets = readdirSync(storageRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
}
if (restoreBuckets.length === 0) {
  info('No storage buckets in backup, skipping upload');
} else {
  // The data dump already restored storage.objects metadata rows.
  // The file upload will recreate them, so truncate first to avoid
  // duplicates. The bucket definitions (storage.buckets) are NOT
  // affected - they survive the truncate because they are separate.
  info('Clearing storage.objects metadata (file upload recreates it)...');
  if (target === 'local') {
    const { code, stderr } = await runCapture('psql', [
      '-h', '127.0.0.1', '-p', '54322', '-U', 'postgres',
      '-c', 'truncate table storage.objects cascade;',
    ], { env: { ...process.env, PGPASSWORD: 'postgres' } });
    if (code !== 0) warn(`storage.objects truncate failed (non-fatal): ${stderr.trim().slice(0, 200)}`);
  } else {
    const { code, stderr } = await runCapture('supabase', [
      'db', 'query', targetFlag,
      '-c', 'truncate table storage.objects cascade;',
    ]);
    if (code !== 0) warn(`storage.objects truncate failed (non-fatal): ${stderr.trim().slice(0, 200)}`);
  }
}
{
  for (const bucket of restoreBuckets) {
    const bucketDir = join(workDir, 'storage', bucket);
    if (!existsSync(bucketDir)) {
      info(`Bucket "${bucket}": no data in backup, skipping`);
      continue;
    }

    // Check if the directory has any contents (files or subdirectories).
    let hasObjects = false;
    try {
      const { readdirSync } = await import('node:fs');
      hasObjects = readdirSync(bucketDir).length > 0;
    } catch {
      hasObjects = false;
    }

    if (!hasObjects) {
      info(`Bucket "${bucket}": empty in backup, skipping`);
      continue;
    }

    info(`Uploading to bucket: ${bucket}`);
    // The destination URL needs a trailing slash for recursive upload,
    // same as the download direction in backup.mjs.
    const { code, stderr } = await runCapture('supabase', [
      'storage', 'cp', '-r', bucketDir, `ss:///${bucket}/`,
      targetFlag, '--experimental', '-j', '4',
    ]);

    if (code !== 0) {
      warn(`Bucket "${bucket}" upload had issues: ${stderr.trim().slice(0, 200)}`);
    } else {
      ok(`Bucket "${bucket}" uploaded`);
    }
  }
}

// --- Step 8: Cleanup ---
step(8, 'Cleaning up');
{
  rmSync(workDir, { recursive: true, force: true });
  ok('Temp files removed');
}

// --- Step 9: Vault secrets (pg_cron fleet) ---
step(9, 'Vault secrets (pg_cron fleet)');
await runVaultSeedStep();

console.log(`\n${style.green('Restore complete.')}`);
console.log(style.dim('  Next steps:'));
console.log(style.dim('  - Redeploy edge functions:  mise run functions-deploy'));
console.log(style.dim('  - For local dev:             mise run dev-start'));
if (target === 'linked') {
  console.log(style.dim('  - Auth config is in the backup archive (auth-config.json), not auto-applied;'));
  console.log(style.dim('    re-apply via the dashboard or Management API if the project needs it'));
}
