#!/usr/bin/env node
// mise run backup dispatcher.
//
//   mise run backup            plain local pipeline (scripts/backup.mjs)
//   mise run backup --auth     link pCloud over OAuth, verify access,
//                              create the age keypair when missing
//   mise run backup --push     run the plain backup, then encrypt and
//                              upload the archive to pCloud
//
// The task is declared raw in .mise.toml, so task arguments arrive as
// our argv. Unknown flags bail with usage rather than being silently
// ignored (a mistyped flag on an unattended push must not mean "push
// nothing and exit 0").
//
// NAK_TARGET is resolved, echoed, and validated in the target-aware
// sub-scripts (scripts/lib/target.mjs) - not here: --auth never
// touches a target, so an invalid NAK_TARGET must not block it.
import { bail } from './lib/ui.mjs';

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--auth' && args[0] !== '--push')) {
  bail(
    'Unknown arguments',
    'Usage: mise run backup [--auth | --push]  (--auth links and verifies pCloud access, --push backs up and uploads)',
  );
}

if (args[0] === '--auth') {
  await import('./backup-auth.mjs');
} else if (args[0] === '--push') {
  await import('./backup-push.mjs');
} else {
  await import('./backup.mjs');
}
