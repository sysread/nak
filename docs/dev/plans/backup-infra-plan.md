# Backup infrastructure plan

Status: IMPLEMENTED on branch `backup-pcloud` (2026-12-17), revised
same day for Jeff's approved CLI interface. Phase C's scheduled
runner is built, installed, and proven (same day, `backup-phase-c`
branch) - see SEQUENCING. The first revision (same
doc, 2026-12-17) pivoted the destination from a new Backblaze B2
account to Jeff's existing pCloud plan and proposed restic-over-rclone.
The approved implementation pivoted the encryption/transport shape
again: plain files + `age` instead of restic (D2-R2 below). Companion
to
[backup-portability-investigation.md](./backup-portability-investigation.md),
which answered "can the DATA survive Supabase disappearing"; this doc
answers "where do backups live, how do they get pushed off-laptop, and
how do they come back."

## SYNOPSIS

Today nak has exactly one backup: a 110 MB tar.gz produced by hand on
2026-08-21, sitting on the laptop it was made on. Jeff will not accept
laptop-only. The implemented shape: one full archive of the linked
project (the existing `mise run backup` pipeline), encrypted with an
`age` public key on the laptop, pushed by rclone to Jeff's EXISTING
pCloud plan as a plain file in a `nak-backups/` folder, restored
through the same `mise run restore` picker as local archives (plus a
pCloud source). No passwords anywhere: pCloud access is OAuth only,
and `age` public-key encryption needs no secret at backup time. Every
snapshot is kept forever; deletion is manual, by Jeff, someday.

## THE APPROVED INTERFACE (Jeff's spec, binding)

Three commands, all subcommands of the existing `backup` task:

1. `mise run backup --auth` - triggers the pCloud OAuth flow and
   VERIFIES it worked. rclone's bundled client id, browser flow, no
   app registration, NO password anywhere. Verification: `rclone about
   <remote>:` (quota - prints free space, doubling as the space check)
   plus a write/delete smoke test inside the nak backup folder.
2. `mise run backup --push` - runs the normal local backup (existing
   pipeline: pg_dump + storage + auth-config.json) and then uploads
   the archive to a nak-defined path on pCloud via rclone. Must work
   NON-INTERACTIVELY (launchd-ready): OAuth token refresh is silent
   (rclone refresh token), failures exit non-zero with a plain
   message. Local archive is kept as well.
3. `mise run restore` - FIRST a source picker: LOCAL or PCLOUD. Local
   = the existing gum picker over `backups/` (repo root, gitignored).
   PCLOUD = list the remote nak backup path (`rclone lsjson`), gum
   filter over the listing, download, then restore. The existing
   `NAK_TARGET=local|linked` archive-suffix safety check applies to
   both sources - a linked archive still cannot be restored to local
   and vice versa.

## BACKGROUND: the tooling as it stands

### What `mise run backup` produces

scripts/backup.mjs dumps the linked (or local) project into
`backups/<timestamp>-<target>.tar.gz`:

| Member | Produced by | Cite |
| --- | --- | --- |
| schema.sql | `supabase db dump --schema-only` | backup.mjs:97-109 |
| data.sql | `supabase db dump --data-only` (all schemas: public rows, auth users incl. password hashes, storage metadata, cron registrations absent) | backup.mjs:111-123 |
| storage.sql | byte-copy of the repo's supabase/schema.sql, compensating for pg_dump excluding the storage schema | backup.mjs:125-134 |
| storage/ | every object in every bucket, discovered at run time via `supabase storage ls`, downloaded with `supabase storage cp -r ... --experimental` | backup.mjs:41-60, 136-187 |
| auth-config.json | Management API getAuthConfig, secret fields redacted (backup-gaps branch) | backup.mjs:206-228 |
| manifest.json | timestamp, target, bucket list, file names | backup.mjs:189-205 |

Explicitly NOT in the archive: edge functions (redeploy from git) and
vault secrets (re-seeded on restore; see restore.mjs step 9).

### What `mise run restore` does

scripts/restore.mjs picks an archive (filtered by target suffix),
wipes the target (local stack restart, or the two-confirmed
`drop schema public cascade` then `truncate auth.users` for linked),
applies schema.sql, data.sql, storage.sql, truncates storage.objects
and re-uploads the files. The manifest is read and displayed but
nothing in it is verified.

### Size reality (read-only probes, 2026-12-17, linked project)

+ Database: **587 MB** (`pg_database_size`). Largest relations:
  thread_chunks 110 MB (11,364 vector(2048) rows), samskara_substrate
  86 MB, messages 75 MB (20,001 rows), memories 10 MB, threads 9.2 MB.
+ Storage buckets: **398 objects, 134.5 MB total** (attachments 270,
  wiki-record-files 71, recipe-images 50, documents 7).
+ Growth trend: ~250-600 messages/week, ~30 samskara mints/week. A
  current archive should land around **200-300 MB compressed**.
+ Off-site growth: each push is a full archive (no dedup), so call it
  **~8 GB/year** of weekly pushes. Jeff's pCloud is flat 2 TB: over a
  century of headroom at this rate. Space is a non-constraint.

## DECISIONS

### D1 - Destination: Jeff's existing pCloud plan, reached via rclone

Unchanged from the first revision (research evidence preserved at the
bottom of this section): pCloud is a Tier 1 rclone backend, no app
registration needed (rclone's bundled OAuth client id), no per-file
size limit, $0/month marginal. Fallbacks, in order: Mega (Tier 2,
login-blocking under heavy use), then Backblaze B2 (new account, the
reliability benchmark).

**D2-R2 (IMPLEMENTED) - Encryption + transport: a plain folder of
age-encrypted files, NOT restic.**

The first revision proposed `restic -r rclone:pcloud:nak-restic`. The
approved interface pivots this to plain files + age, and the reasoning
is specific to THIS interface:

1. **The approved restore UX is a file listing.** Jeff's spec has
   restore list the remote (`rclone lsjson`) and gum-filter the names.
   That reads a folder of FILES. A restic repository is a directory of
   pack blobs with opaque names plus config/index files; the only
   human-sensible listing is `restic snapshots`, and restore is
   `restic restore <id>` - a second mental model, a second tool, and a
   departure from the interface as approved.
2. **Keep-forever removes restic's main differentiator.** Restic's
   core value over files is dedup + the forget/prune machinery. Jeff
   explicitly chose NO prune: keep every snapshot forever, deletion is
   manual-by-Jeff someday. The GFS retention design (D4-R1: 4 weekly
   + 12 monthly) is retired along with the prune; without it restic
   would be an encryption wrapper that carries its own repo-password
   secret.
3. **Secret count at rest.** Restic needs its repo password available
   NON-INTERACTIVELY for unattended launchd runs - a new at-rest
   secret that must be readable by the job. Age needs only the PUBLIC
   key at push time (not a secret at all); the private key is needed
   only by a human doing an interactive restore. For unattended runs,
   fewer live secrets is better.
4. **Independent archives.** Each `.tar.gz.age` is decryptable on its
   own; one corrupt file cannot poison a repo, and the restore picker
   handles a broken file by skipping that entry. Restic's integrity
   story is better inside a repo, but our archives are written once
   and never re-read by the backup tool, so per-file gzip -t + sha256
   (already the post-run gate) covers the realistic failure modes.
5. **What restic would still be doing goes away cleanly.** Dedup
   across tar.gz archives did little anyway (the first revision said
   so itself: "restic dedup doing little across tar.gz archives").

Age shape: `age -r <recipient>` encrypts the tar.gz (streaming, fine
at 300 MB) into `<archive>.tar.gz.age`; decrypt is `age -d -i <key>`.
The pCloud trash wrinkle from the first revision (pruned packs
accumulating in trash, trash API needs a password) disappears with the
prune: automated runs never delete anything on the remote.

**Custody rule (unchanged in kind from the restic design):** the age
PRIVATE key must exist OFF-laptop (1Password or the printed emergency
kit) or the both-gone scenario decrypts nothing and the off-site copy
is decorative. `--auth` prints this reminder on every run. Written on
the runbook in capital letters: LOSING THE KEY LOSES EVERY BACKUP.

**D2-B (NEW) - Remote name and path convention.**

+ rclone remote name: `pcloud` (matches the first revision's
  convention; overridable with `NAK_RCLONE_REMOTE` for tests and
  alternative backends).
+ Path: `nak-backups/` at the pCloud drive root (rclone's pcloud
  backend addresses the drive root with no root-folder config).
+ Full remote spec used everywhere in code: `pcloud:nak-backups`
  (i.e. `<remote>:nak-backups`).
+ Remote file names are IDENTICAL to local archive names plus the
  `.age` suffix: `<ts>-<target>.tar.gz.age`.

**D2-C (NEW) - Where the age keypair lives.**

+ Private key: `~/.config/nak/backup-age-key.txt`, mode 0600,
  generated by `age-keygen` during `mise run backup --auth` when
  missing. NOT in the repo: the repo is cloned to arbitrary machines
  and the key is the decryptor.
+ Overrides: `NAK_AGE_KEY_FILE` (key file location), `NAK_AGE_RECIPIENT`
  (public key, for a machine that holds the recipient some other way -
  CI, tests). The recipient is derived from the key file's
  `# public key:` comment line, so there is no second file to keep in
  sync.
+ `--auth` generates the keypair, prints the PUBLIC key, and prints
  the off-laptop custody reminder (D2-R2). It does not print or echo
  the private key.

### D3 - Cadence: weekly full archive of the LINKED project

Unchanged: `NAK_TARGET=linked mise run backup --push` run weekly is
the production shape (the launcher decides the target via env; the
default stays `local`). Weekly gives a 7-day RPO; a CLI-format
breakage surfaces within a week. Keep-forever makes daily pushes a
disk-space decision, not a tooling one: ~8 GB/year weekly vs ~56
GB/year daily, both trivial on the 2 TB plan. If Jeff wants daily
later it is one calendar-interval edit in the launchd plist.

### D4 - Retention: keep every snapshot forever, no prune

The first revision proposed restic forget GFS (4 weekly + 12 monthly).
RETIRED: with plain files, retention policy = do nothing. Every push
adds one file; nothing is ever deleted automatically. Jeff's pCloud is
flat 2 TB and growth is ~8 GB/year - the folder outlives the laptop,
the service, and probably the format. Deletion is manual, by Jeff,
from the pCloud web UI, someday; old archives self-identify by their
timestamp names. This is the deliberate trade for never having a
prune bug eat an archive: storage is free, trust is not.

Local side: backups/ keeps every archive too (it is where restore
picks from); the folder is gitignored and the operator prunes it by
hand when it bothers them.

### D5 - Monitoring: a weekly freshness check that alerts, plus a post-run integrity gate

Adapted to the files model (restic-specific checks retired):

**Post-run gate (in the push, after each backup):**

1. `gzip -t` the new archive (truncated/corrupt tarball check, from
   the first revision's gap 4 - backup.mjs already trusts tar's exit
   code; the push verifies before encrypting).
2. `age` encrypt, `rclone copy` to `pcloud:nak-backups/`, then
   verify: `rclone lsjson` the uploaded file and compare its Size to
   the local byte count. Mismatch = loud failure (exit non-zero).
   pCloud supplies hashes that rclone checks during copy; the size
   check is the belt to those suspenders.
3. Any non-zero step: exit non-zero with a plain message. The launchd
   runner alerts Jeff the day a run fails (Phase C wiring).

**Weekly monitor (opencode automation, Phase C):**

1. Newest `backups/*-linked.tar.gz` is < 8 days old.
2. Newest remote entry in `rclone lsjson pcloud:nak-backups/` matching
   `-linked.tar.gz.age` is < 8 days old.
3. Alert via `thatch_notify_user` with a source label "nak backup",
   quiet when healthy.

The restic `check --read-data-subset` sweep is retired; its underlying
concern (pCloud's API claiming a write landed when it did not) is
covered for new archives by the size-verify step and, historically, by
the fact that every archive is independently restorable - a bad one
fails the picker's decrypt loudly at restore time, not silently.

### D6 - Restore paths and the rehearsal (spec now, execute later)

Recovery scenarios, in increasing severity (restic steps replaced by
the picker flow):

+ **R1 - Laptop gone, Supabase fine.** Any machine: install rclone
  + age (brew), recreate the `pcloud` remote (browser OAuth from the
  bundled client id), `mise run restore` -> source PCLOUD -> pick the
  newest archive (the picker downloads + decrypts into backups/),
  `NAK_TARGET=linked` restore. Needs: the age private key from the
  off-laptop emergency location. Done - the SaaS project never died.
+ **R2 - Supabase SaaS gone (or project dead), laptop fine.**
  Create a new project (`mise run supabase-init`) or stand up
  self-hosted Supabase, relink, restore from the local backups/ copy,
  then the post-restore steps: vault-seed, auth-config apply,
  `mise run functions-deploy`, re-enter the project URL + key in the
  app's Setup screen.
+ **R3 - Both gone.** R1 onto any machine, then R2's project-rebuild
  steps. Restores the full history from the off-site copy.

**The rehearsal (deferred follow-on work, specified now):** validates
R2/R3 end to end against a THROWAWAY project. Same steps as the first
revision (create throwaway ref, restore into it from the pCloud
source, assert sign-in / thread list / send / cron log row / signed
attachment), then delete the throwaway. Never touches the linked ref.

### D1 evidence (preserved from the first revision)

+ **rclone backend:** pCloud is Tier 1 ("Core: Production-grade"),
  supported since v1.39. https://rclone.org/pcloud/
+ **Setup path:** no self-registered app needed - rclone's bundled
  OAuth client id works and `rclone config create pcloud pcloud`
  walks through a browser OAuth flow. The hostname
  (api.pcloud.com US / eapi.pcloud.com EU) is set automatically by
  the web flow. No username/password stored.
  https://rclone.org/pcloud/
+ **File size limits:** none; uploads are capped only by the plan's
  quota (API error 2008). https://docs.pcloud.com/methods/file/uploadfile.html
+ **API rate limits:** no published numeric limit; the 4xxx error
  class is deliberate rate limiting and rclone's pcloud backend
  auto-retries 4xxx/5xxx plus HTTP 429/5xx.
+ **Known issues:** rclone#8236 (large multi-thread uploads looping on
  "Internal upload error 5001") fixed upstream 2024-12-16. Remaining
  open pCloud issues are enhancements.
+ **Honest caveat - API flakiness on sustained huge workloads:**
  restic forum reports (2019-2026) of damaged packs all involve
  multi-hundred-GB/TB workloads; ours is a ~300 MB weekly single-file
  upload, verified by size on arrival.
+ **pCloud Crypto add-on: NOT needed, and must NOT wrap the backup
  folder.** rclone cannot access pCloud Crypto-encrypted folders at
  all (rclone#4053). Age already encrypts client-side; keep the backup
  folder outside any Crypto Folder.

## IMPLEMENTATION (what the branch built)

+ `scripts/backup-cli.mjs` - dispatcher: `--auth` | `--push` | plain
  backup (default). The mise task runs this.
+ `scripts/backup-auth.mjs` - OAuth + verification + age keygen +
  custody reminder.
+ `scripts/backup-push.mjs` - preflight (rclone, age, recipient) ->
  run the existing backup.mjs as a child -> gzip -t -> encrypt ->
  upload -> size-verify -> drop the local `.age` (the plain archive is
  kept; the `.age` lives on the remote).
+ `scripts/restore.mjs` - source picker (LOCAL / PCLOUD) ahead of the
  archive picker; pCloud path lists `pcloud:nak-backups/` (lsjson),
  filters by target suffix, gum-filters the names, downloads,
  decrypts, then rejoins the existing restore flow. Non-interactive:
  `NAK_BACKUP_SOURCE=pcloud|local` + `NAK_BACKUP=<name>`.
+ `scripts/lib/rclone.mjs` - rclone wrappers + parsers (about JSON,
  lsjson, listremotes, smoke test), runner injectable for tests.
+ `scripts/lib/age.mjs` - age wrappers (keygen, encrypt, decrypt,
  recipient parsing), runner injectable for tests.
+ `scripts/lib/pcloud-backup.mjs` - shared pure logic: the
  archive-vs-target suffix filter (extracted from restore.mjs so local
  and remote listings use one implementation), local archive listing,
  restore-source selection, uploaded-size verification.
+ `scripts/test-support/` - fake `rclone` (a real local directory
  posing as `pcloud:nak-backups`), fake `age`/`age-keygen` (copy-
  through). These pin the rclone/age CLI contract and make the remote
  paths runnable locally with no pCloud account; see their README.
+ `tests/backup-pcloud.test.ts` - unit tests over the parsers and
  orchestration logic with mocked runners.

## SEQUENCING

1. **Phase A (done):** `backup-gaps` branch - auth-config.json in the
   archive, post-restore vault-seed.
2. **Phase B (this branch, done):** off-site destination - `--auth`,
   `--push`, the restore source picker, age encryption, tests + QA
   use case.
3. **Phase C (in progress, `backup-phase-c` branch):** the launchd
   LaunchAgent is built, installed, and proven end to end
   (`scripts/com.nak.backup.plist`: Sundays 10:00 local, `caffeinate
   -i` wrapper, the `--push --prod` flag form, log at
   `~/Library/Logs/nak-backup.log`; Scheduling section in
   backup-restore.md). Failure alerting rides the weekly freshness
   monitor (an 8-day staleness watch - the coordinator's opencode
   automation, alerting via `thatch_notify_user`) rather than the
   plist itself. Remaining in Phase C: the D6 restore rehearsal
   against a throwaway project.

## Open questions for review

+ RESOLVED: space (2 TB flat plan, ~8 GB/year - non-constraint).
+ RESOLVED: retention (keep-forever, manual deletion someday).
+ RESOLVED: encryption (age files, not restic) and key custody
  (private key on laptop + 1Password/printed kit off-laptop).
+ OPEN: 1Password vs printed kit for the off-laptop key copy - Jeff's
  call; only its EXISTENCE off-laptop is non-negotiable.
+ RESOLVED (Phase C): the launchd schedule is Sundays 10:00 local
  (`StartCalendarInterval`, Weekday 0). The weekly monitor is the
  coordinator's opencode automation: an 8-day staleness watch on the
  newest local and remote archives, alerting via
  `thatch_notify_user`.
