/**
 * Guardrail: every drawer-tab panel renders through the ScreenShell
 * component, and ScreenShell still carries the house shape.
 *
 * The drawer's content panels used to hand-roll their own padded
 * scroll bodies, and every new nav section shipped without the
 * padding - Feedback landed with none and needed a post-hoc fix
 * (c33a8d39) after three Android bug reports; Rules repeated the
 * miss (fixed by ad2d32d6). The fix is structural: the padding
 * lives once, in src/components/ScreenShell.svelte, and this test
 * fails CI when a panel (new or existing) bypasses the shell. See
 * docs/dev/plans/nav-wrapper-guard-plan.md for the audit and the
 * rulings behind it.
 *
 * chats/artifacts are a LOUD opt-out, not a silent allowlist: the
 * OPT_OUT map below carries a mandatory reason per tab, and a stale
 * entry (a tab that no longer exists) fails the coverage assertion.
 *
 * Like tests/schema-grants.test.ts, this is a conservative scanner,
 * not a Svelte parser; floor and canary assertions keep a refactor
 * that blinds the scanner failing loudly instead of passing
 * vacuously.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DRAWER_VALUES } from '../src/lib/routing.svelte';

const ROOT = join(__dirname, '..');

/**
 * The tab -> panel-file mapping. A tab missing here (and not opted
 * out) means a new nav section can ship unpadded again - the test
 * fails with the fix in the message instead.
 */
const PANEL_SOURCES: Record<string, string> = {
  groceries: 'src/screens/Groceries.svelte',
  recipes: 'src/screens/Cookbook.svelte',
  memories: 'src/screens/Memories.svelte',
  wiki: 'src/screens/Wiki.svelte',
  skills: 'src/screens/Skills.svelte',
  library: 'src/screens/Library.svelte',
  samskara: 'src/screens/Samskaras.svelte',
  rules: 'src/screens/Rules.svelte',
  feedback: 'src/screens/Feedback.svelte',
};

/**
 * LOUD opt-outs: every entry needs a reason, and the reason is
 * reviewed in every diff that touches this map. chats/artifacts
 * render the transcript + pinned composer, which is not
 * ScreenShell's scroll-body shape.
 */
const OPT_OUT: Record<string, string> = {
  chats: 'transcript + pinned composer, not a scroll body',
  artifacts: 'shares the chats transcript (Chat.svelte:8781)',
};

const SHELL = 'src/components/ScreenShell.svelte';
const CHAT = 'src/screens/Chat.svelte';

/** House inset - the one padding value-set, canaried on the shell. */
const HOUSE_PADDING = 'padding: 1rem 1.25rem 2rem';

describe('panel shell guard: tab coverage', () => {
  it('every drawer tab is mapped to a panel file or opted out with a reason', () => {
    const unmapped = DRAWER_VALUES.filter(
      (tab) => !(tab in PANEL_SOURCES) && !(tab in OPT_OUT)
    );
    expect(
      unmapped,
      `add ${unmapped.join(', ')} to PANEL_SOURCES or OPT_OUT (with a reason) in tests/panel-shell.test.ts`
    ).toEqual([]);
  });

  it('every mapped panel and opt-out refers to a live drawer tab', () => {
    const stale = [
      ...Object.keys(PANEL_SOURCES),
      ...Object.keys(OPT_OUT),
    ].filter((tab) => !DRAWER_VALUES.includes(tab as never));
    expect(
      stale,
      `PANEL_SOURCES/OPT_OUT reference tabs that no longer exist: ${stale.join(', ')} - update tests/panel-shell.test.ts`
    ).toEqual([]);
  });

  it('DRAWER_VALUES keeps at least the current tab count', () => {
    expect(DRAWER_VALUES.length).toBeGreaterThanOrEqual(11);
  });

  it('DRAWER_VALUES still names the tabs this failure mode shipped with', () => {
    for (const canary of ['rules', 'feedback']) {
      expect(DRAWER_VALUES).toContain(canary);
    }
  });
});

describe('panel shell guard: panels render through ScreenShell', () => {
  const chat = readFileSync(join(ROOT, CHAT), 'utf8');

  for (const [tab, relPath] of Object.entries(PANEL_SOURCES)) {
    it(`${tab} (${relPath}) renders <ScreenShell`, () => {
      const abs = join(ROOT, relPath);
      expect(existsSync(abs), `${relPath} is gone - update PANEL_SOURCES`).toBe(
        true
      );
      const source = readFileSync(abs, 'utf8');
      expect(
        source.includes('<ScreenShell'),
        `${relPath} no longer renders <ScreenShell - the drawer panel lost the house padding shape. Render it through ScreenShell (see docs/dev/components.md) or, if it genuinely is not a padded scroll body, move the tab to OPT_OUT with a reason.`
      ).toBe(true);
    });

    it(`${tab} panel is still mounted by Chat.svelte`, () => {
      const fileName = relPath.split('/').pop();
      expect(
        chat.includes(`./${fileName}`),
        `${CHAT} no longer references './${fileName}' - the panel was renamed or unmounted; update PANEL_SOURCES`
      ).toBe(true);
    });
  }
});

describe('panel shell guard: the shell itself', () => {
  const source = readFileSync(join(ROOT, SHELL), 'utf8');

  it('ScreenShell.svelte exists', () => {
    expect(existsSync(join(ROOT, SHELL))).toBe(true);
  });

  it('the scroll body still carries the house inset', () => {
    expect(
      source.includes(HOUSE_PADDING),
      `${SHELL} lost "${HOUSE_PADDING}" - the house padding is the invariant this whole guard exists for; restore it or re-standardize deliberately (update HOUSE_PADDING here to match).`
    ).toBe(true);
  });

  it('the scroll body is still the scroll container', () => {
    expect(
      source.includes('overflow-y: auto'),
      `${SHELL} lost "overflow-y: auto" - panels without their own scrollport clip long content (the pre-shell Library bug).`
    ).toBe(true);
  });
});

describe('panel shell guard: opt-outs stay loud', () => {
  it('every opt-out carries a non-empty reason', () => {
    const empty = Object.entries(OPT_OUT)
      .filter(([_, reason]) => typeof reason !== 'string' || reason.trim() === '')
      .map(([tab]) => tab);
    expect(
      empty,
      `OPT_OUT entries with empty reasons: ${empty.join(', ')} - state why the tab is not a padded scroll body`
    ).toEqual([]);
  });
});
