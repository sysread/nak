#!/usr/bin/env node
// FAKE rclone for local testing - NOT a real rclone, and never
// touching the network. It serves a local directory as if it were a
// cloud remote, implementing exactly the rclone commands nak's backup
// scripts use. This pins the rclone CLI contract (argv shapes, lsjson
// entry fields, exit codes) so the push/restore flows are runnable
// end to end with no pCloud account; the real OAuth + upload path is
// Jeff's acceptance test.
//
// Usage (see README.md in this directory):
//   FAKE_RCLONE_ROOT=/tmp/fake-drive NAK_RCLONE_BIN=$PWD/scripts/test-support/fake-rclone.mjs \
//     mise run backup --push
//
// The "remote drive" is FAKE_RCLONE_ROOT (default: a temp dir). Every
// remote spec REMOTE:PATH maps to ROOT/PATH; all commands are real
// file operations on that mapping.
import { mkdirSync, readdirSync, statSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';

const ROOT = process.env.FAKE_RCLONE_ROOT || join('/private/tmp', 'fake-rclone-drive');
mkdirSync(ROOT, { recursive: true });

// REMOTE:PATH -> ROOT/PATH (the remote name is accepted but ignored;
// nak's default remote is `pcloud`).
function localPathFor(remoteSpec) {
  const idx = remoteSpec.indexOf(':');
  const path = idx === -1 ? remoteSpec : remoteSpec.slice(idx + 1);
  return resolve(ROOT, path.replace(/^\/+/, ''));
}

// A local path that must stay inside ROOT (the fake only ever claims
// the drive, never your real files).
function assertInsideRoot(p) {
  if (!resolve(p).startsWith(resolve(ROOT))) {
    fail(`fake-rclone: refusing path outside FAKE_RCLONE_ROOT: ${p}`);
  }
}

function fail(msg) {
  process.stderr.write(`${msg}\n`);
  process.exit(1);
}

const args = process.argv.slice(2);
const cmd = args[0];
// Positional args only; flag-style args (--json) are tolerated and
// ignored (real rclone's about/lsjson are JSON by default).
const rest = args.slice(1).filter((a) => !a.startsWith('--'));

const commands = {
  // listremotes -> "pcloud:" line (nak checks the remote exists)
  listremotes() {
    process.stdout.write('pcloud:\n');
  },

  // about REMOTE: --json -> quota JSON (sizes derived from the root dir)
  about() {
    const target = localPathFor(rest[0] ?? '');
    let used = 0;
    walk(target, (p, s) => { used += s.size; });
    const total = 2 * 1024 ** 4; // pretend 2 TB flat, like Jeff's plan
    process.stdout.write(
      JSON.stringify({ Total: total, Used: used, Free: total - used, Trashed: 0 }),
    );
  },

  // lsjson REMOTE:PATH -> JSON array of {Path, Name, Size, isDir, ...}
  lsjson() {
    const target = localPathFor(rest[0] ?? '');
    if (!existsSync(target)) fail(`fake-rclone: no such file or directory: ${rest[0]}`);
    const st = statSync(target);
    if (st.isFile()) {
      // rclone lists a file argument as a single entry whose Path is
      // the file name (the push script's post-upload verify depends
      // on this shape).
      emit([{ Path: target.split('/').pop(), Name: target.split('/').pop(), Size: st.size, isDir: false }]);
      return;
    }
    const entries = [];
    for (const name of readdirSync(target)) {
      const full = join(target, name);
      const s = statSync(full);
      if (s.isDirectory()) {
        entries.push({ Path: name, Name: name, Size: 0, isDir: true });
      } else {
        entries.push({ Path: name, Name: name, Size: s.size, isDir: false });
      }
    }
    emit(entries);
  },

  // copyto SRC DST (either direction: local<->remote single file)
  copyto() {
    copyFileArg(rest[0], rest[1]);
  },

  // copy SRC DIR/ (either direction, dir target)
  copy() {
    const [src, dst] = rest;
    const isRemoteDst = dst.includes(':');
    const fileName = src.split('/').pop();
    if (isRemoteDst) {
      const target = localPathFor(dst.replace(/\/$/, ''));
      mkdirSync(target, { recursive: true });
      const dest = join(target, fileName);
      assertInsideRoot(dest);
      writeFileSync(dest, readFileSync(src));
    } else {
      mkdirSync(dirname(dst), { recursive: true });
      writeFileSync(dst, readFileSync(localPathFor(src)));
    }
  },

  // mkdir REMOTE:PATH
  mkdir() {
    mkdirSync(localPathFor(rest[0] ?? ''), { recursive: true });
  },

  // rcat REMOTE:PATH (stdin -> remote file)
  rcat() {
    const target = localPathFor(rest[0] ?? '');
    mkdirSync(dirname(target), { recursive: true });
    assertInsideRoot(target);
    writeFileSync(target, readFileSync(0));
  },

  // deletefile REMOTE:PATH (exit 1 when missing, like real rclone)
  deletefile() {
    const target = localPathFor(rest[0] ?? '');
    assertInsideRoot(target);
    if (!existsSync(target)) fail(`fake-rclone: file not found: ${rest[0]}`);
    rmSync(target);
  },
};

function emit(entries) {
  process.stdout.write(JSON.stringify(entries));
}

function copyFileArg(src, dst) {
  const srcLocal = src.includes(':') ? localPathFor(src) : resolve(src);
  const dstLocal = dst.includes(':') ? localPathFor(dst) : resolve(dst);
  if (dst.includes(':')) assertInsideRoot(dstLocal);
  mkdirSync(dirname(dstLocal), { recursive: true });
  writeFileSync(dstLocal, readFileSync(srcLocal));
}

function walk(dir, fn) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) walk(full, fn);
    else fn(full, statSync(full));
  }
}

const run = commands[cmd];
if (!run) fail(`fake-rclone: unsupported command: ${cmd} (nak's scripts use: listremotes, about, lsjson, copyto, copy, mkdir, rcat, deletefile)`);
run();
