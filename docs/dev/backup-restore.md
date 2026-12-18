# Backup & restore

The operator tooling for getting data in and out of Supabase projects:
`mise run backup` (dump + optional pCloud push), `mise run restore`
(source picker + wipe + apply). Scripts live in `scripts/`, entry
points are the `backup` / `restore` tasks in `.mise.toml`. This is
operator-facing CLI tooling, not app surface - nothing in `src/`
touches it.

Design decisions and the off-site strategy live in
[the backup-infra plan](./plans/backup-infra-plan.md); this page is
the "how it works now" picture.

## Target resolution and validation

Every target-aware run (`backup`, `backup --push`, `restore`) resolves
its target through `scripts/lib/target.mjs` and prints the result
before any work starts. Precedence, most specific first:

1. an explicit `--local` / `--prod` flag on the task,
2. the `NAK_TARGET` env var (`local` | `linked`),
3. the default, `local`.

The env stays for launchd/scripts/tests; the flag is the operator
shortcut. The flag is named `--prod` but the target VALUE stays
`linked` (`NAK_TARGET=linked` and the `<ts>-linked.tar.gz` archive
suffixes keep their vocabulary); `--linked` as a flag is retired and
rejected with a rename message. A flag beating a contradicting env
is not an error - the echo names the override, so a run against the
"wrong" project explains itself instead of winning silently.

| Invocation | Echo |
| --- | --- |
| `mise run backup --push --prod` | `target: linked (from --prod flag)` |
| `--prod` with `NAK_TARGET=local` also set | `target: linked (from --prod flag; overriding NAK_TARGET=local)` |
| `NAK_TARGET=linked mise run backup` | `target: linked (from NAK_TARGET env; the linked cloud project)` |
| neither flag nor env | `target: local (default; --prod or NAK_TARGET=linked selects the cloud project)` |

It then validates viability of the resolved target before touching
anything:

+ **local** - a TCP probe of 127.0.0.1:54322 answers "is anything
  listening" (the probe never starts the stack). Down = bail naming
  both fixes: start the stack (`mise run dev-start`) or use the cloud
  project instead (`NAK_TARGET=linked mise run backup --push`).
+ **linked** - nak's own linkage record must exist: a project ref
  (`SUPABASE_PROJECT_REF`, else `supabase.projectRef` in
  `.nak/state.json`, which `mise run supabase-init` writes) plus a
  usable access token (`SUPABASE_ACCESS_TOKEN`, else the token
  `supabase login` stored). The error names the missing piece.

Unknown `NAK_TARGET` values are rejected loudly at the top of the run
instead of falling through to the archive-suffix filter, where they
match nothing. A target flag overrides that check by resolving first
(echoing `overriding NAK_TARGET=...`).

The dispatcher (`backup-cli.mjs`) owns arg-shape validation only:
`--help`/`-h` print the full help and exit 0 (help wins over every
other flag, even malformed combinations), and unknown flags or both
`--auth` and `--push` bail with usage. Conflicting target flags are
left to `resolveTarget`, which bails with the accurate "Conflicting
target flags" message before any work. A target flag on `--auth` is
rejected the same way - `--auth` never touches a target, so
accepting-and-ignoring one would silently promise something the
command cannot do. That is also why the dispatcher does not validate
`NAK_TARGET` itself.

The task's usage spec in `.mise.toml` makes `mise run backup --help`
render flag help at the mise level. It also changes how flags arrive:
mise consumes the declared flags (the dispatcher's argv stays empty)
and exposes them as `usage_*` env vars, which the dispatcher reads
before rebuilding its argv for the sub-scripts. Direct invocation
(`node scripts/backup-cli.mjs ...`) still passes flags as argv; the
dispatcher reads both sources.

## The archive

`scripts/backup.mjs` writes `backups/<timestamp>-<target>.tar.gz`
(target = `local` by default, `linked` for the cloud project; the
suffix also carries the restore safety rule - see below). Members:

| Member | What |
| --- | --- |
| `schema.sql` | pg_dump --schema-only of the target |
| `data.sql` | pg_dump --data-only, all schemas (auth users + hashes included) |
| `storage.sql` | byte-copy of the repo `supabase/schema.sql` (pg_dump skips the storage schema) |
| `storage/` | every bucket's objects, discovered at run time |
| `auth-config.json` | Management API auth config, secrets redacted; linked only (local auth settings live in `supabase/config.toml`) |
| `manifest.json` | timestamp, target, buckets, file names |

Not in the archive: edge functions (redeploy from git) and vault
secrets (re-seeded by restore's step 9).

## Off-site push (pCloud)

`mise run backup --push` = the plain pipeline, then: gzip integrity
check -> age-encrypt (`<archive>.tar.gz.age`) -> upload to
`pcloud:nak-backups/` via rclone -> verify the remote byte size. The
plain archive stays in `backups/`; the local `.age` is removed after a
verified upload (re-encrypting is free; the remote owns the copy).

`mise run backup --auth` links the remote once: browser OAuth through
rclone's bundled client id (no app registration, no pCloud password
anywhere), then verifies with `rclone about` (quota = the space check)
and a write/delete smoke test, then creates the age keypair when
missing and prints the off-laptop custody reminder.

Non-interactive by design: `--push` never prompts; failures exit
non-zero with a plain message. The weekly launchd schedule runs
exactly this command (`--push --prod`) unattended - see
[Scheduling](#scheduling-launchd) below.

### Conventions and env

+ Remote: rclone remote `pcloud`, folder `nak-backups/` at the drive
  root - `pcloud:nak-backups`. Remote names mirror local archive
  names plus `.age`.
+ `NAK_RCLONE_REMOTE` - override the remote name (tests, fallback
  backends).
+ `NAK_AGE_KEY_FILE` - private key file
  (default `~/.config/nak/backup-age-key.txt`, mode 0600, created by
  `--auth`). The recipient (public key) is parsed from the file's
  `# public key:` comment; `NAK_AGE_RECIPIENT` overrides.
+ `NAK_RCLONE_BIN` / `NAK_AGE_BIN` / `NAK_AGE_KEYGEN_BIN` - binary
  overrides; the test-support fakes use these (below).

### Key custody (the one unrecoverable mistake)

The age private key is the only decryptor for everything on pCloud.
It lives on the laptop AND in an off-laptop emergency location
(1Password or the printed kit). Both-gone without an off-laptop copy
= the off-site copy is decorative. `--auth` prints this reminder on
every run; don't skip it.

## Scheduling (launchd)

`scripts/com.nak.backup.plist` (checked into git) runs the push
weekly, unattended. Installing it means copying it into
`~/Library/LaunchAgents` and loading it with the modern bootstrap:

```sh
cp scripts/com.nak.backup.plist ~/Library/LaunchAgents/com.nak.backup.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.nak.backup.plist
```

+ **Schedule:** Sundays 10:00 local (`StartCalendarInterval`,
  Weekday 0). Unlike cron, launchd coalesces a fire missed while the
  laptop was asleep: the job runs once on wake.
+ **The command:** `cd` to the main checkout, `set -a && source
  .envrc && set +a` (launchd has no direnv; the sourced env carries
  the Supabase access token the dump needs - no project ref is set,
  the script reads `.nak/state.json`), then `caffeinate -i mise run
  backup --push --prod`, so the laptop cannot idle-sleep mid-run.
+ **PATH:** the plist sets its own `PATH` (`/opt/homebrew/bin` first)
  because launchd's default misses mise, rclone, and age; `mise run`
  injects the tool shims (node, supabase) itself.
+ **Log:** stdout and stderr both append to
  `~/Library/Logs/nak-backup.log`. A run ends with `Pushed.` on
  success; a failure exits non-zero with a plain message in the same
  log.
+ **Verify:** `launchctl print gui/$(id -u)/com.nak.backup` shows the
  schedule, the run count, and the last exit code. To prove the
  pipeline on demand:
  `launchctl kickstart -k gui/$(id -u)/com.nak.backup`.

Uninstalling is fully reversed by two commands:

```sh
launchctl bootout gui/$(id -u)/com.nak.backup
rm ~/Library/LaunchAgents/com.nak.backup.plist
```

**Failure alerting** is the weekly freshness monitor's job, not the
plist's: a separate opencode automation (owned by Jeff's coordinator
session) checks that the newest `backups/*-linked.tar.gz` and the
newest remote archive in `pcloud:nak-backups` are both < 8 days old
and alerts via `thatch_notify_user` with the source label "nak
backup" when either goes stale - quiet when healthy. A failed,
crashed, or skipped Sunday run surfaces as that alert.

The key-custody reminder above applies double to the unattended run:
a scheduled push cannot re-auth interactively, so when the rclone
OAuth token ever needs a manual reconnect, the run fails and waits
for one interactive `mise run backup --auth`.

## Restore

`mise run restore` picks a SOURCE first (gum choose: LOCAL / PCLOUD),
then an archive from that source. `--help`/`-h` print the full help
(source meanings, target precedence, non-interactive env forms) and
exit 0, winning over every other flag:

+ **LOCAL** - the existing gum picker over `backups/` in the repo
  root.
+ **PCLOUD** - lists `pcloud:nak-backups/` (`rclone lsjson`), gum
  filter over the plain archive names, downloads + decrypts the picked
  file into `backups/` (dropping the `.age`), then continues on the
  decrypted archive exactly like a local pick.

Both listings pass through the same target-suffix filter
(`archiveMatchesTarget` in `scripts/lib/pcloud-backup.mjs`): a
`-linked` archive cannot be restored to `local` and vice versa,
regardless of source. Old-named archives without a suffix are offered
for any target (pre-suffix compatibility).

Non-interactive: `NAK_BACKUP_SOURCE=local|pcloud` (a bare
`NAK_BACKUP` keeps its old meaning: filename in `backups/`), with
`NAK_BACKUP=<name>` picking the archive (`pcloud` accepts the name
with or without the `.tar.gz`/`.age` suffixes).

The rest of the flow is unchanged from the pre-pCloud restore: wipe
the target (local restart, or the double-confirmed drop/truncate for
linked), apply schema + data + storage.sql, re-upload objects, then
the vault-seed walk.

## Testing

+ `tests/backup-pcloud.test.ts` - the parsers and picker logic with
  mocked runners (no rclone/age/pCloud needed).
+ `tests/backup-target.test.ts` - NAK_TARGET parsing, the
  flag/env/default precedence matrix (`resolveTarget`), the target
  status line per source, the local-stack probe (real TCP), viability
  validation with injected fakes (no stack or network needed), plus
  spawned-CLI pins that bail before any work (restore's conflicting
  target flags; the dispatcher rejecting a target flag on `--auth`;
  the `--help`/`-h` full-help pins for both the backup dispatcher and
  restore; restore resolving its target from the `usage_*` env vars
  the mise usage spec hands over).
+ `scripts/test-support/` - fake `rclone` (a local directory posing
  as the cloud drive), fake `age`/`age-keygen`. See its README: they
  let `--auth`, `--push`, and the pCloud restore path run end to end
  on the local stack with zero accounts. The fakes pin the CLI
  contract; they are not crypto.

## Gotchas

+ **The storage CLI caveat in `.mise.toml` applies here**: the
  supabase storage subcommands need `--experimental` on the pinned
  CLI; a CLI bump can break backup/restore output parsing.
+ **OAuth expiry past refresh** surfaces as a failed `rclone about`
  or copy in `--push`; the message points at re-running
  `mise run backup --auth` (browser flow) once.
+ **pCloud trash**: automated flows never delete on the remote
  (keep-forever retention), so trash only grows when Jeff deletes
  manually from the web UI.
+ **The push keeps the newest archive matching the target** by
  diffing `backups/` before and after the child run - don't run two
  pushes concurrently on the same tree.
+ **Linked validation checks nak's own linkage record**
  (`.nak/state.json` / `SUPABASE_PROJECT_REF` + access token), not
  the supabase CLI's project link. A CLI-linked checkout without
  state.json bails by design; `mise run supabase-init` (re)writes
  the record.
+ **Restoring a pCloud archive needs the private key**; a machine
  without `~/.config/nak/backup-age-key.txt` (or `NAK_AGE_KEY_FILE`)
  cannot decrypt, by design.
