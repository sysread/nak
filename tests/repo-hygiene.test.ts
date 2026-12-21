/**
 * Guardrail: repo hygiene - QA debris must never sit unnoticed in
 * git again.
 *
 * Context (2026-12-21): 21 playwright accessibility-tree snapshot
 * yamls and 10 QA screenshots rode `git add -A` commits into main
 * and sat unnoticed for weeks before the cleanup (df18c4b4,
 * 5c503962, ee35de6b). The ruling: the machine catches this class
 * of debris on Jeff's behalf, not a human scanning `git status`.
 *
 * Three assertions:
 * 1. Tracked files at the repo root are a subset of an explicit
 *    allowlist, with a floor so the allowlist cannot be gutted into
 *    vacuity (the schema-grants precedent).
 * 2. No tracked file matches QA-debris patterns: raster images
 *    outside docs/assets/, yaml outside .github/ (pnpm-lock.yaml
 *    excepted), debris-basename prefixes at the root, and the
 *    .playwright-mcp/ or dist/ trees tracked at all.
 * 3. Untracked files do not sit at the repo root - local runs only,
 *    skipped on CI (a fresh checkout has no untracked files; the
 *    assertion is meaningful only on a working tree).
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');

function git(args: string[]): string {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
}

// -z separates entries with NUL, so git's quoting of unusual paths
// never reaches the parser.
const tracked = git(['ls-files', '-z']).split('\0').filter(Boolean);
const rootTracked = tracked.filter((f) => !f.includes('/'));

/**
 * Every file git tracks at the repo root, as of the repo-hygiene
 * guard's introduction. A new root file must be a deliberate
 * decision: add it here (with a word on what it is) or delete the
 * file. This list is what makes the subset check meaningful - a
 * file that quietly appears at the root (composer screenshots,
 * snapshot yamls, stray logs) fails the gate until it is either
 * allowed on purpose or removed.
 */
const ROOT_ALLOWLIST = new Set([
  '.gitignore',
  '.markdownlint.json',
  '.markdownlintignore',
  '.mise.toml',
  'AGENTS.md',
  'CLAUDE.md',
  'LICENSE',
  'README.md',
  'deno.lock',
  'eslint.config.js',
  'index.html',
  'knip.json',
  'package.json',
  'playwright.config.ts',
  'pnpm-lock.yaml',
  'svelte.config.js',
  'tsconfig.json',
  'vite.config.ts',
]);

// The allowlist held 18 entries at introduction. The floor catches a
// gutted list - bulk removals leave the subset check green while the
// guard quietly stops covering the root - and sits below the real
// count so ordinary renames and removals do not trip it.
const ROOT_ALLOWLIST_FLOOR = 15;

/**
 * Untracked files allowed to sit at the repo root during local work.
 * Deliberately empty: the parking spots (scratch/, tool-output/) are
 * directories, which the assertion skips. Add an exception only for
 * a file that is legitimate AND transient; gitignoring it is usually
 * the better move.
 */
const ROOT_UNTRACKED_EXCEPTIONS = new Set<string>([]);

/** QA-debris basename prefixes seen in the 2026-12-21 cleanup. */
const DEBRIS_BASENAME = /^(step|qa-|zzqa|recheck|cur|snap-)/;

/** Raster images anywhere in the repo; legit only under docs/assets/. */
const DEBRIS_IMAGE = /\.(png|jpe?g|webp|gif)$/i;

describe('repo hygiene guardrail', () => {
  it('tracked root files are a subset of the explicit allowlist', () => {
    // Anti-vacuity floor first: a gutted allowlist is a scanner
    // regression even when the subset check would stay green.
    expect(
      ROOT_ALLOWLIST.size,
      'the root allowlist in tests/repo-hygiene.test.ts fell below ' +
        `${ROOT_ALLOWLIST_FLOOR} entries. Bulk removals gut the guard - ` +
        'restore the legitimate root files, or lower the floor with a ' +
        'note if the repo really shed that many',
    ).toBeGreaterThanOrEqual(ROOT_ALLOWLIST_FLOOR);

    const unlisted = rootTracked.filter((f) => !ROOT_ALLOWLIST.has(f));
    expect(
      unlisted,
      `tracked file(s) at the repo root are not on the allowlist: ` +
        `${unlisted.join(', ')}. Add it to the allowlist in ` +
        'tests/repo-hygiene.test.ts or delete it - QA debris ' +
        '(screenshots, playwright snapshots) is parked in scratch/qa-artifacts ' +
        'or tool-output, both gitignored, never committed',
    ).toEqual([]);
  });

  it('no tracked file matches QA-debris patterns', () => {
    const violations: string[] = [];
    for (const f of tracked) {
      const atRoot = !f.includes('/');
      const basename = f.split('/').pop() ?? f;
      if (DEBRIS_IMAGE.test(f) && !f.startsWith('docs/assets/')) {
        violations.push(`${f}  (raster image outside docs/assets/)`);
      }
      // The one legit root yaml is the lockfile; every other yaml
      // belongs in .github/ (workflows) or is debris.
      if (/\.ya?ml$/i.test(f) && !f.startsWith('.github/') && f !== 'pnpm-lock.yaml') {
        violations.push(`${f}  (yaml outside .github/)`);
      }
      if (atRoot && DEBRIS_BASENAME.test(basename)) {
        violations.push(`${f}  (QA-debris basename at the root)`);
      }
      if (f.startsWith('.playwright-mcp/') || f.startsWith('dist/')) {
        violations.push(`${f}  (playwright/browser-output tree tracked in git)`);
      }
    }
    expect(
      violations,
      `QA debris patterns found in tracked files:\n` +
        `${violations.join('\n')}\n` +
        'Park QA screenshots and playwright snapshots in scratch/qa-artifacts ' +
        'or tool-output, then gitignore or delete them from the repo. A file ' +
        'that legitimately belongs (a doc image, a workflow yaml) moves to ' +
        'its legit location, or the pattern list in tests/repo-hygiene.test.ts is updated',
    ).toEqual([]);
  });

  // Skipped on CI: a fresh checkout has no untracked files, so this
  // assertion is meaningful only on a working tree.
  it.runIf(process.env.GITHUB_ACTIONS !== 'true')('untracked files do not sit at the repo root', () => {
    const raw = git(['status', '--porcelain=v1', '-z']);
    // Untracked entries read `?? <path>`; NUL separators keep git's
    // quoting out of the parser. A trailing `/` marks an untracked
    // directory - a parking spot, not debris.
    const untrackedRootFiles = raw
      .split('\0')
      .filter((entry) => entry.startsWith('?? '))
      .map((entry) => entry.slice(3))
      .filter((path) => !path.endsWith('/') && !path.includes('/'));
    const suspects = untrackedRootFiles.filter((f) => !ROOT_UNTRACKED_EXCEPTIONS.has(f));
    expect(
      suspects,
      `untracked file(s) sitting at the repo root: ${suspects.join(', ')}. ` +
        'Park it in scratch/qa-artifacts or tool-output, then gitignore or delete it',
    ).toEqual([]);
  });
});
