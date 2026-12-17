#!/usr/bin/env node
// mise run backup dispatcher.
//
//   mise run backup                       plain pipeline (scripts/backup.mjs)
//   mise run backup --auth                link pCloud over OAuth, verify access,
//                                         create the age keypair when missing
//   mise run backup --push                run the plain backup, then encrypt and
//                                         upload the archive to pCloud
//   mise run backup [--push] --local|--linked
//                                         pick the target instead of NAK_TARGET
//
// The task is declared raw in .mise.toml, so task arguments arrive as
// our argv. Unknown flags bail with usage rather than being silently
// ignored (a mistyped flag on an unattended push must not mean "push
// nothing and exit 0"). A target flag on --auth is rejected the same
// way: --auth never touches a target, so accepting-and-ignoring one
// would silently promise something the command cannot do.
//
// NAK_TARGET still works (env beats the local default; an explicit
// --local/--linked flag beats the env). The target is resolved,
// echoed, and validated in the target-aware sub-scripts
// (scripts/lib/target.mjs) - not here: --auth never touches a target,
// so an invalid NAK_TARGET must not block it.
import { bail } from './lib/ui.mjs';

const args = process.argv.slice(2);
const subcommands = args.filter((a) => a === '--auth' || a === '--push');
const targetFlags = args.filter((a) => a === '--local' || a === '--linked');
const unknown = args.filter((a) => !subcommands.includes(a) && !targetFlags.includes(a));
const usage =
  'Usage: mise run backup [--auth | --push] [--local | --linked]  ' +
  '(--auth links and verifies pCloud access, --push backs up and uploads, ' +
  '--local/--linked pick the backup target)';

if (unknown.length > 0 || subcommands.length > 1 || targetFlags.length > 1) {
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
