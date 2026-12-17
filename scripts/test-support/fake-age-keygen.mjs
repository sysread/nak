#!/usr/bin/env node
// FAKE age-keygen for local testing - writes a clearly-marked fake
// key file (NO real key material) in the shape age-keygen produces:
// a `# public key:` comment line above the private key line. The
// recipient parser in scripts/lib/age.mjs reads that comment line,
// so this fixture also feeds the parser's tests.
//
//   age-keygen -o <file>
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

const args = process.argv.slice(2);
const outIdx = args.indexOf('-o');
if (outIdx === -1 || !args[outIdx + 1]) {
  process.stderr.write('fake-age-keygen: need -o <file>\n');
  process.exit(1);
}
const out = args[outIdx + 1];
if (existsSync(out)) {
  process.stderr.write(`fake-age-keygen: file already exists: ${out}\n`);
  process.exit(1);
}
mkdirSync(dirname(out), { recursive: true });
writeFileSync(
  out,
  '# created: 2026-12-17T00:00:00Z\n' +
    '# public key: age1qyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqs3290gq\n' +
    'AGE-SECRET-KEY-FAKE-NOT-REAL-THIS-IS-A-TEST-FIXTURE-000000000000000000\n',
);
process.stderr.write(
  'Public key: age1qyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqs3290gq\n',
);
