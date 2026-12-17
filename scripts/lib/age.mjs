// age CLI helpers for archive encryption. The backup side uses only
// the PUBLIC key (no secret exists for unattended pushes to hold);
// the private key is needed only by a human doing an interactive
// restore. Runners are injectable for tests; binary selection reads
// NAK_AGE_BIN / NAK_AGE_KEYGEN_BIN so tests can point at
// scripts/test-support fakes.
import { runCapture } from './shell.mjs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const defaultRun = (cmd, args, opts) => runCapture(cmd, args, opts);

// The private key's default home. Deliberately NOT in the repo: the
// repo gets cloned to arbitrary machines and the key is the
// decryptor. Override with NAK_AGE_KEY_FILE.
export function defaultKeyFilePath() {
  return join(homedir(), '.config', 'nak', 'backup-age-key.txt');
}

export function ageBin() {
  return process.env.NAK_AGE_BIN || 'age';
}

export function ageKeygenBin() {
  return process.env.NAK_AGE_KEYGEN_BIN || 'age-keygen';
}

// age-keygen writes the key pair to the output file and records the
// matching public key in a comment line inside the file:
//   # public key: age1...
// The recipient is derived from that line, so there is no second
// file to keep in sync with the private key.
export function recipientFromKeyFileText(text) {
  const prefix = '# public key:';
  const line = text
    .split('\n')
    .find((l) => l.startsWith(prefix));
  if (!line) return null;
  const recipient = line.slice(prefix.length).trim();
  return recipient.length > 0 ? recipient : null;
}

export async function generateKeyPair(keyFile, run = defaultRun) {
  const res = await run(ageKeygenBin(), ['-o', keyFile]);
  return { code: res.code, stderr: res.stderr, ok: res.code === 0 };
}

// Encrypt src into dst with the recipient's public key. Streaming,
// so archive size is not a constraint. No passphrase anywhere:
// public-key encryption is what makes unattended pushes possible
// without a secret on the laptop.
export async function encryptFile(recipient, src, dst, run = defaultRun) {
  const res = await run(
    ageBin(),
    ['--encrypt', '--recipient', recipient, '--output', dst, src],
  );
  return { code: res.code, stderr: res.stderr, ok: res.code === 0 };
}

// Decrypt src (an archive pushed to pCloud) into dst using the
// private key file. Interactive restore path only.
export async function decryptFile(keyFile, src, dst, run = defaultRun) {
  const res = await run(
    ageBin(),
    ['--decrypt', '--identity', keyFile, '--output', dst, src],
  );
  return { code: res.code, stderr: res.stderr, ok: res.code === 0 };
}
