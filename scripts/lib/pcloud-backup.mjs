// Shared logic for the pCloud backup push and the restore source
// picker. Everything here is pure or fs-with-injected-deps so the
// vitest suite can drive it without rclone, age, or a pCloud account.
import { readdirSync } from 'node:fs';

// The archive-suffix safety rule, shared by the LOCAL picker and the
// PCLOUD listing filter (extracted from restore.mjs so both sources
// can never drift): archives named <ts>-<target>.tar.gz (optionally
// .age) restore only to the matching target. Old-named archives
// without a target suffix are shown for any target, matching the
// pre-suffix-naming behavior.
export function archiveMatchesTarget(name, target) {
  if (name.endsWith(`-${target}.tar.gz`) || name.endsWith(`-${target}.tar.gz.age`)) {
    return true;
  }
  if (
    name.endsWith('-local.tar.gz') ||
    name.endsWith('-linked.tar.gz') ||
    name.endsWith('-local.tar.gz.age') ||
    name.endsWith('-linked.tar.gz.age')
  ) {
    return false;
  }
  return true;
}

// Archives from a plain list of file names, newest first (the
// timestamp prefix sorts chronologically). Accepts both the plain
// (.tar.gz) and the encrypted (.tar.gz.age) name so the same filter
// serves the local folder and the remote listing.
export function filterArchivesForTarget(names, target) {
  return names
    .filter((n) => n.endsWith('.tar.gz') || n.endsWith('.tar.gz.age'))
    .filter((n) => archiveMatchesTarget(n, target))
    .sort()
    .reverse();
}

// The backups/ directory listing (plain .tar.gz archives only - a
// stray .age here would be a crashed restore's leftover, never a
// restorable pick), filtered by target, newest first. readdir is
// injectable for tests.
export function listLocalArchives(backupsDir, target, readdir = readdirSync) {
  try {
    const names = readdir(backupsDir).filter((n) => !n.endsWith('.age'));
    return filterArchivesForTarget(names, target);
  } catch {
    return [];
  }
}

// Which restore source to use. Decision order: NAK_BACKUP_SOURCE env
// wins (validated against what is actually reachable); a source with
// nothing to offer is skipped; a single live source is used without
// asking; otherwise the caller gets 'ask' and shows the picker.
// Returns { source } or { error } (non-interactive sessions must not
// silently fall back to a source the operator did not choose).
export function pickRestoreSource({ envSource, hasLocal, hasRemote, isTTY }) {
  if (envSource !== undefined && envSource !== '') {
    const source = String(envSource).trim().toLowerCase();
    if (source !== 'local' && source !== 'pcloud') {
      return { error: `NAK_BACKUP_SOURCE must be "local" or "pcloud", got "${envSource}"` };
    }
    if (source === 'pcloud' && !hasRemote) {
      return { error: 'NAK_BACKUP_SOURCE=pcloud but no pCloud archives are reachable (run `mise run backup --auth`, or the remote is empty)' };
    }
    if (source === 'local' && !hasLocal) {
      return { error: 'NAK_BACKUP_SOURCE=local but no local archives found in backups/' };
    }
    return { source };
  }
  if (!hasLocal && !hasRemote) {
    return { error: 'No archives anywhere: backups/ is empty and pCloud listing is unreachable or empty' };
  }
  if (hasLocal !== hasRemote) {
    return { source: hasLocal ? 'local' : 'pcloud' };
  }
  if (!isTTY) {
    return { error: 'Non-interactive session with two sources available: set NAK_BACKUP_SOURCE=local|pcloud' };
  }
  return { source: 'ask' };
}

// NAK_BACKUP against the pCloud source: accept the bare archive name,
// the .tar.gz name, or the full .tar.gz.age name; tolerate a leading
// remote spec or path. Returns the file name to look for in the
// remote listing.
export function normalizeRemoteArchiveName(name) {
  let n = String(name).trim();
  if (n.startsWith('pcloud:')) n = n.slice('pcloud:'.length);
  n = n.split('/').pop();
  if (n.endsWith('.age')) return n;
  if (n.endsWith('.tar.gz')) return `${n}.age`;
  return `${n}.tar.gz.age`;
}

// The strip-`.age`-for-display mapping used by the remote picker: the
// listing shows archive names (what the operator knows from backups/)
// and selection maps back to the encrypted file.
export function displayArchiveName(remoteFileName) {
  return remoteFileName.endsWith('.age') ? remoteFileName.slice(0, -4) : remoteFileName;
}

// Post-upload verification: find the uploaded file in the remote
// listing and compare byte sizes. rclone + pCloud already check a
// server-side hash during copy; this is the belt to that suspender
// and catches backends that report success without persisting bytes.
export function verifyUploadedSize(localSize, remoteEntries, remoteFileName) {
  const entry = remoteEntries.find((e) => !e.isDir && e.path === remoteFileName);
  if (!entry) {
    return { ok: false, detail: `uploaded file "${remoteFileName}" not found in remote listing` };
  }
  if (entry.size !== localSize) {
    return {
      ok: false,
      detail: `size mismatch for "${remoteFileName}": local ${localSize} bytes vs remote ${entry.size} bytes`,
    };
  }
  return { ok: true };
}

// Which archive did the just-finished backup run produce? Diff the
// archive names from before and after the child run; newest wins.
export function pickNewestNewArchive(namesBefore, namesAfter) {
  const before = new Set(namesBefore);
  return (
    namesAfter
      .filter((n) => !before.has(n))
      .sort()
      .reverse()[0] ?? null
  );
}

// The target FLAG to hand a child backup.mjs run, derived from the
// resolved target VALUE. The value is 'linked' but the flag was
// renamed to --prod - reconstructing it as `--${target}` produces the
// retired spelling, which the child's resolver ignores, silently
// falling the child back to local (the 2026-12-17 --push --prod bug).
export function childTargetFlag(target) {
  return target === 'linked' ? '--prod' : '--local';
}
