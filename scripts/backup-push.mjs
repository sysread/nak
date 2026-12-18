#!/usr/bin/env node
// mise run backup --push - run the normal backup pipeline, then
// encrypt the archive with age and upload it to pCloud.
//
// Unattended-safe (launchd): no prompts anywhere. OAuth token
// refresh is rclone's stored refresh token; any failure exits
// non-zero with a plain message. The plain local archive is kept.
//
// Flow: preflight (rclone, age, recipient, remote) -> run
// scripts/backup.mjs as a child (same pipeline as `mise run backup`,
// NAK_TARGET passes through, default local) -> gzip -t the new
// archive -> age-encrypt -> rclone copyto pcloud:nak-backups/ ->
// verify the remote file's byte size matches the local file ->
// remove the local .age (it lives on the remote now; re-encrypting
// the kept plain archive is free).
//
// Env (all optional):
//   NAK_TARGET=local|linked      passed to the backup child; a
//                                --local/--prod flag on this run wins
//                                over the env and is forwarded to the child
//   NAK_RCLONE_REMOTE            remote name (default pcloud)
//   NAK_AGE_KEY_FILE             private key file (default
//                                ~/.config/nak/backup-age-key.txt)
//   NAK_AGE_RECIPIENT            public key (overrides the key file)
//   NAK_RCLONE_BIN / NAK_AGE_BIN binary overrides (tests)
import { readdirSync, statSync, existsSync, rmSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { runCapture, which } from './lib/shell.mjs';
import { banner, step, info, ok, warn, bail, style } from './lib/ui.mjs';
import { remoteBase, isRemoteConfigured, parseLsjson, rcloneBin, remoteName } from './lib/rclone.mjs';
import { ageBin, defaultKeyFilePath, recipientFromKeyFileText, encryptFile } from './lib/age.mjs';
import { childTargetFlag, filterArchivesForTarget, pickNewestNewArchive, verifyUploadedSize } from './lib/pcloud-backup.mjs';
import { resolveTarget, targetStatusLine, checkTargetViability } from './lib/target.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const BACKUPS_DIR = join(REPO_ROOT, 'backups');
const GIB = 1024 ** 3;

banner('Nak - backup push (pCloud)');

// Target first: state what this run resolves to, then prove it is
// reachable before ANY work (preflight included). The dump runs as a
// child later; a dead local stack must be caught here with the fix
// named, not as a raw pg_dump error mid-child.
const parsedTarget = resolveTarget({ argv: process.argv.slice(2), env: process.env });
if (!parsedTarget.ok) bail(parsedTarget.message, parsedTarget.recovery);
const target = parsedTarget.target;
info(targetStatusLine(parsedTarget));
const viability = await checkTargetViability({ target, command: 'backup --push' });
if (!viability.ok) bail(viability.message, viability.recovery);

// --- Preflight: every failure here is cheaper before a 300 MB dump ---
// (binary names follow the env overrides; test-support fakes rely on
// this)
if (!(await which(rcloneBin()))) {
  bail(`rclone not found (${rcloneBin()})`, 'Install it: brew install rclone (then run `mise run backup --auth` once)');
}
if (!(await which(ageBin()))) {
  bail(`age not found (${ageBin()})`, 'Install it: brew install age');
}

const recipient = process.env.NAK_AGE_RECIPIENT?.trim() || (() => {
  const keyFile = process.env.NAK_AGE_KEY_FILE || defaultKeyFilePath();
  if (!existsSync(keyFile)) return null;
  return recipientFromKeyFileText(readFileSync(keyFile, 'utf8'));
})();
if (!recipient) {
  bail(
    'No age recipient available',
    `Run \`mise run backup --auth\` once to create the keypair (or set NAK_AGE_RECIPIENT). Looked at ${process.env.NAK_AGE_KEY_FILE || defaultKeyFilePath()}`,
  );
}
ok(`age recipient ready (${recipient.slice(0, 12)}...)`);

const configured = await isRemoteConfigured(remoteName());
if (!configured.ok || !configured.configured) {
  bail(
    `rclone remote "${remoteName()}" is not configured`,
    'Run `mise run backup --auth` once (browser OAuth, unattended pushes use its refresh token)',
  );
}
ok(`Remote ready: ${remoteBase()}`);

// --- Step 1: the normal backup pipeline, as a child process ---
step(1, `Running the backup pipeline (target: ${target})`);
const namesBefore = (() => {
  try {
    return readdirSync(BACKUPS_DIR);
  } catch {
    return [];
  }
})();
{
  // stdio inherited so the dump/storage progress streams to the TTY
  // (or the launchd log) exactly like a plain `mise run backup`.
  const code = await new Promise((res, rej) => {
    const child = spawn(process.execPath, [
      join(REPO_ROOT, 'scripts', 'backup.mjs'),
      // Forward the target FLAG so the child re-resolves to the
      // same target and echoes the same source (flag), instead of
      // degrading to the env route this run may have overridden.
      // childTargetFlag derives the CURRENT flag spelling from the
      // value ('linked' -> --prod); the naive `--${target}`
      // reconstruction produced the retired --linked, which the
      // child's resolver ignores (the 2026-12-17 --push --prod bug).
      ...(parsedTarget.source === 'flag' ? [childTargetFlag(target)] : []),
    ], {
      stdio: 'inherit',
      env: process.env,
    });
    child.on('error', rej);
    child.on('close', (c) => res(c));
  }).catch((err) => {
    bail(`Backup pipeline failed to start: ${String(err.message ?? err).slice(0, 200)}`);
  });
  if (code !== 0) {
    bail(`Backup pipeline exited ${code}`, 'Fix the backup first; nothing was uploaded.');
  }
}
const archiveName = pickNewestNewArchive(
  namesBefore.filter((n) => n.endsWith('.tar.gz')),
  filterArchivesForTarget(readdirSync(BACKUPS_DIR), target),
);
if (!archiveName) {
  bail('Backup pipeline produced no new archive', 'Run `mise run backup` directly to see the error.');
}
const archivePath = join(BACKUPS_DIR, archiveName);
ok(`New archive: ${archiveName} (${(statSync(archivePath).size / GIB).toFixed(2)} GiB)`);

// --- Step 2: integrity gate before spending the upload ---
step(2, 'Verifying archive integrity (gzip -t)');
{
  const { code, stderr } = await runCapture('gzip', ['-t', archivePath]);
  if (code !== 0) {
    bail(`Archive failed the gzip integrity check (exit ${code})`, stderr.trim().slice(0, 300));
  }
  ok('Archive is a complete gzip stream');
}

// --- Step 3: encrypt with the age public key ---
step(3, 'Encrypting');
const agePath = `${archivePath}.age`;
{
  const enc = await encryptFile(recipient, archivePath, agePath);
  if (!enc.ok) {
    bail('age encryption failed', enc.stderr.trim().slice(0, 300));
  }
  ok(`Encrypted: ${archiveName}.age`);
}

// --- Step 4: upload to pcloud:nak-backups ---
step(4, `Uploading to ${remoteBase()}`);
{
  const { code, stderr } = await runCapture(rcloneBin(), [
    'copyto', agePath, `${remoteBase()}/${archiveName}.age`,
  ]);
  if (code !== 0) {
    rmSync(agePath, { force: true });
    bail(
      `Upload failed (exit ${code})`,
      `${stderr.trim().slice(0, 300)} - if this looks like an OAuth failure, run \`mise run backup --auth\` once`,
    );
  }
}

// --- Step 5: verify the remote copy ---
step(5, 'Verifying the remote copy');
{
  const { code, stdout, stderr } = await runCapture(rcloneBin(), [
    'lsjson', `${remoteBase()}/${archiveName}.age`,
  ]);
  if (code !== 0) {
    // The upload itself reported success; a failed re-check is a
    // warning, not a mismatch. The weekly monitor (plan D5) is what
    // catches an archive that truly never landed.
    warn(`Post-upload listing failed; upload unverified (exit ${code}): ${stderr.trim().slice(0, 200)}`);
  } else {
    const entries = parseLsjson(stdout);
    const verdict = verifyUploadedSize(statSync(agePath).size, entries, `${archiveName}.age`);
    if (!verdict.ok) {
      bail('Remote copy verification failed', `${verdict.detail} - the remote file should be treated as suspect; re-run the push.`);
    }
    ok('Remote size matches the encrypted file byte-for-byte');
  }
}

// --- Step 6: keep backups/ holding only restorable plain archives ---
rmSync(agePath, { force: true });

console.log(`\n${style.green('Pushed.')}`);
console.log(`  Remote:  ${remoteBase()}/${archiveName}.age`);
console.log(`  Kept:    ${archivePath} (plain archive, restorable via mise run restore)`);
console.log(style.dim('  Restore from pCloud: mise run restore -> source PCLOUD'));
