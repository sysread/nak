# Backup & restore: pCloud push/auth + restore source picker

> Written alongside the feature's first implementation. Executed
> against the local stack with the test-support fakes standing in for
> the pCloud remote; the real-OAuth acceptance run is Jeff's (see the
> results log, row 1).

## Covers

The pCloud off-site backup stack (dev: [backup-restore](../../dev/backup-restore.md)):
`mise run backup --auth` (OAuth + verification + age keygen),
`mise run backup --push` (backup -> gzip -t -> encrypt -> upload ->
verify), and the `mise run restore` source picker (LOCAL / PCLOUD,
one target-suffix rule over both listings).

## Preconditions

+ Worktree with the feature branch; age + rclone available to the
  scripts (fakes via NAK_RCLONE_BIN / NAK_AGE_BIN /
  NAK_AGE_KEYGEN_BIN for the remote legs).
+ Local stack up (`mise run dev-start` or `supabase start` with the
  bundle-docs corpus generated).
+ A scratch dir for the fake drive + fake key
  (`scripts/test-support/README.md` has the exact env block).
+ NO real pCloud credentials are involved at any point.

## Steps

1. `mise run backup` (plain). Expect: `backups/<ts>-local.tar.gz`
   created, "Done."
2. `mise run backup --auth` with the fakes. Expect: remote detected,
   quota line, smoke-test pass, keypair generated (or reused),
   custody reminder printed.
3. `mise run backup --push` with the fakes. Expect: full backup
   pipeline output, then gzip check, "Encrypted:", upload, "Remote
   size matches", "Kept:" the plain archive. The fake drive's
   `nak-backups/` now holds exactly one `.tar.gz.age`; `backups/`
   holds no `.age`.
4. `mise run restore` with BOTH sources live and non-interactive and
   no NAK_BACKUP_SOURCE. Expect: clean error naming
   NAK_BACKUP_SOURCE (no silent fallback).
5. `NAK_BACKUP_SOURCE=pcloud NAK_BACKUP=<name>` (bare name, no
   `.age`) restore with the fakes. Expect: "Source: PCLOUD",
   download + decrypt lines, then the normal restore flow to
   "Restore complete." exit 0.
6. `NAK_BACKUP=<local archive>` restore (no source env). Expect:
   restores from backups/ as before (backward compat).
7. Target-suffix rule (unit-covered): `archiveMatchesTarget` refuses
   `-linked` archives for a local restore and vice versa, with and
   without `.age` (tests/backup-pcloud.test.ts).

## Expected

+ Push is fully non-interactive; any failure exits non-zero with a
  plain message.
+ Both restore sources end in the identical restore flow; the pCloud
  path leaves a plain (decrypted) archive in backups/ and no `.age`.
+ No prompt, log line, or file ever contains a password (there are
  none: OAuth + age public key only).

## Cleanup

+ Tear down the stack (SIGTERM `node scripts/dev-local.mjs` directly
  if dev-start was used; `supabase stop` otherwise). Verify by
  observation: 0 supabase containers, ports 5173/54321/54322 clear,
  no dev-local/vite processes.
+ Scratch fake-drive/fake-keys dirs are disposable; delete them.

## Results log

| Date | Environment | Commit | Result |
| --- | --- | --- | --- |
| 2026-12-17 | local stack (docker supabase, no Vite), fake remote | backup-pcloud @ implementation commit | Steps 1-6 PASS (step 7 = 34/34 unit tests); step 5 exercised twice (`.age` and bare `NAK_BACKUP` forms). Real age 1.4.0 additionally verified the exact CLI contract the wrappers assume (keygen file shape, `--encrypt --recipient`, `--decrypt --identity`, byte-identical round trip) outside the stubbed runs. Real-OAuth --auth/--push: NOT RUN (no live pCloud) - Jeff's acceptance test. |
