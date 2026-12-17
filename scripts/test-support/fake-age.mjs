#!/usr/bin/env node
// FAKE age for local testing - NOT real encryption. It copies input
// to output, standing in for `age` so the push/restore flows are
// runnable without real key material. The real encrypt/decrypt path
// is Jeff's acceptance test (brew-installed age).
//
// Contract pinned: nak uses
//   age --encrypt --recipient <rec> --output <dst> <src>
//   age --decrypt --identity <keyfile> --output <dst> <src>
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

const args = process.argv.slice(2);
const flags = {};
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--recipient' || args[i] === '-r') flags.recipient = args[++i];
  else if (args[i] === '--identity' || args[i] === '-i') flags.identity = args[++i];
  else if (args[i] === '--output' || args[i] === '-o') flags.output = args[++i];
  else if (args[i] === '--encrypt' || args[i] === '-e') flags.mode = 'encrypt';
  else if (args[i] === '--decrypt' || args[i] === '-d') flags.mode = 'decrypt';
}
const input = args[args.length - 1];
if (!flags.mode || !flags.output || !input) {
  process.stderr.write('fake-age: need --encrypt|--decrypt, --output, and an input file\n');
  process.exit(1);
}
if (flags.mode === 'decrypt' && !flags.identity) {
  process.stderr.write('fake-age: decrypt needs --identity\n');
  process.exit(1);
}
if (!existsSync(input)) {
  process.stderr.write(`fake-age: no such file: ${input}\n`);
  process.exit(1);
}
mkdirSync(dirname(flags.output), { recursive: true });
// Copy-through: the fake's "ciphertext" is the plaintext.
writeFileSync(flags.output, readFileSync(input));
