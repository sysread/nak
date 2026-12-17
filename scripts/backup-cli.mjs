#!/usr/bin/env node
// mise run backup dispatcher.
//
//   mise run backup                       plain pipeline (scripts/backup.mjs)
//   mise run backup --auth                link pCloud over OAuth, verify access,
//                                         create the age keypair when missing
//   mise run backup --push                run the plain backup, then encrypt and
//                                         upload the archive to pCloud
//   mise run backup [--push] --local|--prod
//                                         pick the target instead of NAK_TARGET
//   mise run backup --help                full help (this file), exit 0
//
// The task is declared raw in .mise.toml, so supabase CLI progress
// output streams to the TTY. Its usage spec makes mise render flag
// help for `--help`/`-h` before we ever run; this file's own help
// check covers direct invocation (`node scripts/backup-cli.mjs
// --help`). Help wins over every other flag, including malformed
// combinations: print and exit 0 before any validation or dispatch.
// Unknown flags still bail rather than being silently ignored (a
// mistyped flag on an unattended push must not mean "push nothing
// and exit 0"). A target flag on --auth is rejected the same way:
// --auth never touches a target, so accepting-and-ignoring one would
// silently promise something the command cannot do.
//
// Flags reach us two ways. Run through mise, the task's usage spec
// makes mise consume the declared flags: argv stays empty and each
// flag arrives as a usage_* env var ("usage_push=true"). Run
// directly, argv is the only source. We collect from both and then
// rebuild argv with the effective flags, so the target-aware
// sub-scripts (scripts/lib/target.mjs resolveTarget) see them either
// way - and the target echo still credits "--prod flag" instead of
// naming a NAK_TARGET that was never set.
//
// NAK_TARGET still works (env beats the local default; an explicit
// --local/--prod flag beats the env). The target is resolved,
// echoed, and validated in the target-aware sub-scripts
// (scripts/lib/target.mjs) - not here: --auth never touches a target,
// so an invalid NAK_TARGET must not block it.
import { bail } from './lib/ui.mjs';

const args = process.argv.slice(2);

// The full help. Carries what mise's rendered spec help cannot: the
// command meanings, the target precedence, restore behavior, and
// where archives live.
const HELP = `mise run backup - back up the Supabase database and storage objects

Usage: mise run backup [--auth | --push] [--local | --prod]

Commands (at most one):
  (none)     Back up now: schema, data, and storage objects into an
             archive under backups/
  --auth     Link pCloud over browser OAuth and verify access;
             creates the age keypair when missing
  --push     Back up, then age-encrypt and upload the archive to
             pCloud (non-interactive, launchd-ready)

Backup target (at most one):
  --local    The local dev stack
  --prod     The linked cloud project
  Precedence: --local/--prod flag beats the NAK_TARGET env var
  (local | linked), which beats the default (local).

Archives live in backups/ locally and, once pushed, on the
pcloud:nak-backups remote.

Restore (mise run restore) first asks where to restore from:
LOCAL (the backups/ folder) or PCLOUD (the pcloud:nak-backups
remote, listed via rclone). Restoring to the linked project is
destructive: it wipes the cloud project before applying the
archive.`;

// Help wins over everything - even malformed flag combinations.
if (args.includes('--help') || args.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}

// --linked was retired one day after it shipped: reject it loudly so
// muscle memory (and old notes) get the new name, instead of the
// generic "unknown arguments" bail. NAK_TARGET=linked is unchanged.
if (args.includes('--linked')) {
  bail('--linked was renamed to --prod', 'Use --prod (same behavior: targets the linked cloud project). NAK_TARGET=linked is unchanged.');
}

// Collect the effective flags from both sources (see header).
const flagGiven = (name, envName) =>
  args.includes(name) || process.env[envName] === 'true';
const flags = [
  ['--auth', 'usage_auth'],
  ['--push', 'usage_push'],
  ['--local', 'usage_local'],
  ['--prod', 'usage_prod'],
]
  .filter(([name, envName]) => flagGiven(name, envName))
  .map(([name]) => name);
// The sub-scripts resolve the target from argv; name the effective
// flags no matter which source supplied them.
process.argv = [process.argv[0], process.argv[1], ...flags];

const subcommands = flags.filter((f) => f === '--auth' || f === '--push');
const targetFlags = flags.filter((f) => f === '--local' || f === '--prod');
const usage =
  'Usage: mise run backup [--auth | --push] [--local | --prod]  ' +
  '(--auth links and verifies pCloud access, --push backs up and uploads, ' +
  '--local/--prod pick the backup target)';

// Conflicting target flags are left to the sub-script's resolveTarget,
// which bails with the accurate "Conflicting target flags" message and
// never starts work. Here we only reject what nothing downstream checks.
const unknown = args.filter((a) => !subcommands.includes(a) && !targetFlags.includes(a));
if (unknown.length > 0 || subcommands.length > 1) {
  bail('Unknown arguments', usage);
}
if (subcommands[0] === '--auth' && targetFlags.length > 0) {
  bail(
    `Target flags do not apply to --auth (${targetFlags.join(' ')})`,
    `--auth never touches a target; drop ${targetFlags.join(' ')}. ${usage}`,
  );
}

if (subcommands[0] === '--auth') {
  await import('./backup-auth.mjs');
} else if (subcommands[0] === '--push') {
  await import('./backup-push.mjs');
} else {
  await import('./backup.mjs');
}
