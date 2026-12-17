#!/usr/bin/env node
// mise run backup --auth - link the pCloud remote over OAuth and
// prove the link works.
//
// What it does:
//   1. Preflight rclone + age (bails with install hints).
//   2. If the remote is not configured yet, runs the browser OAuth
//      flow (`rclone config create` with rclone's bundled client id -
//      no app registration, NO pCloud password anywhere).
//   3. Verifies the link: `rclone about` (quota - free space doubles
//      as the space check) plus a write/delete smoke test inside the
//      nak-backups folder.
//   4. If OAuth verification fails on an existing remote, re-runs the
//      browser flow (`rclone config reconnect`) and verifies again -
//      the usual cause is a token that expired past refresh.
//   5. Creates the age keypair when missing (encrypts every pushed
//      archive; the private key is what a restore needs) and prints
//      the off-laptop custody reminder.
//
// This is the only interactive step of the backup stack; --push is
// unattended and relies on the refresh token this flow stores.
import { existsSync, readFileSync, mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { runCapture, runCaptureStdout, which } from './lib/shell.mjs';
import { banner, step, info, ok, warn, bail, style } from './lib/ui.mjs';
import {
  remoteName,
  remoteBase,
  isRemoteConfigured,
  verifyRemoteAccess,
  redactRcloneSecrets,
  rcloneBin,
} from './lib/rclone.mjs';
import {
  ageBin,
  ageKeygenBin,
  defaultKeyFilePath,
  recipientFromKeyFileText,
  generateKeyPair,
} from './lib/age.mjs';

const GIB = 1024 ** 3;

// Roughly one year of weekly pushes (~8 GB/yr per the plan's size
// math). Below this, warn that the space check found thin headroom;
// never fatal - only Jeff can judge what else shares the drive.
const YEAR_HEADROOM_GIB = 10;

banner('Nak - backup auth (pCloud)');

// Preflight follows the env-overridden binaries, not the literal
// names (the test-support fakes set NAK_RCLONE_BIN etc).
if (!(await which(rcloneBin()))) {
  bail(`rclone not found (${rcloneBin()})`, 'Install it: brew install rclone');
}
if (!(await which(ageBin())) || !(await which(ageKeygenBin()))) {
  bail('age not found', 'Install it: brew install age');
}

const remote = remoteName();

// --- Step 1: configure the remote (browser OAuth) if missing ---
step(1, `Configuring rclone remote "${remote}" (pCloud)`);
const configured = await isRemoteConfigured(remote);
if (!configured.ok) {
  bail('rclone listremotes failed', configured.stderr.trim().slice(0, 300) || 'Is rclone installed correctly?');
}
if (configured.configured) {
  ok(`Remote "${remote}" already configured (OAuth token refreshes silently; re-auth only if verification below fails)`);
} else {
  info('Starting the pCloud OAuth flow - your browser will open');
  info('(rclone bundled client id: no app registration, no password)');
  try {
    // Captured stdout, inherited stderr: rclone dumps the resulting
    // remote config - OAuth token included - to stdout (observed
    // live 2026-12-17; --log-level ERROR does not suppress it), so
    // stdout must never reach the terminal. The OAuth notices,
    // including the "open this URL if the browser did not" fallback
    // link, go to stderr and stay visible; the browser
    // auto-open is not guaranteed under a piped stdout (observed:
    // the tab only opened under inherited stdio), so the fallback
    // link is the operator's safety net.
    const res = await runCaptureStdout(rcloneBin(), ['config', 'create', remote, 'pcloud']);
    if (res.code !== 0) {
      bail(`OAuth flow failed (rclone exit ${res.code})`, 'Re-run: mise run backup --auth');
    }
  } catch (err) {
    bail(`OAuth flow failed: ${String(err.message ?? err).slice(0, 200)}`, 'Re-run: mise run backup --auth');
  }
  ok(`Remote "${remote}" configured (token stored in rclone.conf; never printed)`);
}

// --- Step 2: verify access (quota + write/delete smoke test) ---
step(2, `Verifying access to ${remoteBase()}`);
let verification = await verifyRemoteAccess();

if (!verification.ok && verification.aboutError) {
  // Quota read failed: with an existing remote this is almost always
  // a token that expired past refresh - the browser flow fixes it.
  if (configured.configured) {
    warn(`Verification failed: ${verification.aboutError}`);
    info('Re-running the OAuth flow (token likely expired past refresh)');
    try {
      // config reconnect asks an interactive y/n on stdin - under
      // captured stdio that read hits EOF and dies (observed live
      // 2026-12-17 after Jeff revoked the pCloud token). config
      // create never asks, so re-auth = delete the remote (its
      // token is dead anyway) and re-create through the proven
      // browser flow.
      const del = await runCapture(rcloneBin(), ['config', 'delete', remote]);
      if (del.code !== 0) {
        bail('Re-auth failed: could not delete the stale remote', redactRcloneSecrets(del.stderr).trim().slice(0, 300));
      }
      // Same split-stream runner as the fresh create: stdout is the
      // token dump (never shown), stderr carries the fallback URL.
      const res = await runCaptureStdout(rcloneBin(), ['config', 'create', remote, 'pcloud']);
      if (res.code !== 0) {
        bail(`Re-auth failed (rclone exit ${res.code})`, 'Re-run: mise run backup --auth');
      }
    } catch (err) {
      bail(`Re-auth failed: ${String(err.message ?? err).slice(0, 200)}`);
    }
    verification = await verifyRemoteAccess();
  }
}
if (!verification.ok) {
  bail(
    'pCloud verification failed',
    verification.aboutError ||
      `smoke test failed at ${verification.smoke?.stage}: ${verification.smoke?.detail || 'unknown error'}`,
  );
}
ok('Quota readable (OAuth token works)');
{
  const a = verification.about;
  const fmt = (bytes) => (bytes === null ? 'unknown' : `${(bytes / GIB).toFixed(1)} GiB`);
  info(`Space: ${fmt(a.freeBytes)} free of ${fmt(a.totalBytes)} (used ${fmt(a.usedBytes)})`);
  if (a.freeBytes !== null && a.freeBytes / GIB < YEAR_HEADROOM_GIB) {
    warn(`Less than ${YEAR_HEADROOM_GIB} GiB free: under a year of weekly pushes at ~8 GB/yr`);
  }
}
ok('Write/delete smoke test passed (token can write into nak-backups)');

// --- Step 3: age keypair (creates on first run) ---
step(3, 'age keypair for archive encryption');
const keyFile = process.env.NAK_AGE_KEY_FILE || defaultKeyFilePath();
if (!existsSync(keyFile)) {
  info(`Generating keypair at ${keyFile}`);
  mkdirSync(dirname(keyFile), { recursive: true });
  const gen = await generateKeyPair(keyFile);
  if (!gen.ok) {
    bail('age-keygen failed', gen.stderr.trim().slice(0, 300));
  }
  chmodSync(keyFile, 0o600);
  ok('Keypair generated');
} else {
  ok(`Keypair exists at ${keyFile}`);
}
const recipient = process.env.NAK_AGE_RECIPIENT || recipientFromKeyFileText(readFileSync(keyFile, 'utf8'));
if (!recipient) {
  bail(`Could not read the public key from ${keyFile}`, 'Delete the file and re-run to regenerate it');
}
ok(`Public key (encrypts every push): ${recipient}`);

// --- The custody reminder: the one unrecoverable mistake ---
console.log(`\n${style.bold(style.yellow('Custody reminder - read this once, act on it once'))}`);
console.log(`  The private key at ${keyFile} is the ONLY thing`);
console.log('  that can decrypt your pCloud backups.');
console.log('  Copy it into 1Password or your printed emergency kit NOW.');
console.log('  If the laptop dies and no off-laptop copy exists, every');
console.log('  backup on pCloud is unrecoverable - that is the both-gone');
console.log('  scenario the off-site copy exists to prevent.');

console.log(`\n${style.green('Done.')}${style.dim(' Next push: mise run backup --push (or weekly via launchd)')}`);
