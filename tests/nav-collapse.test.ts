/**
 * The nav-collapse helper (src/lib/ui/nav-collapse.ts): which drawer
 * tabs render in the collapsed head, and the per-device persistence
 * of the collapsed state.
 *
 * The hidden-override regression pin at the bottom guards the caught
 * bug: the `hidden` attribute alone does nothing on the nav rows,
 * because `.row`'s author `display: flex` outranks the UA stylesheet's
 * `[hidden] { display: none }`. The fix is an explicit display:none
 * rule in styles.css; this test fails if that rule is ever removed.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  NAV_COLLAPSE_HEAD,
  collapsedHead,
  visibleTabIds,
  readNavCollapsed,
  writeNavCollapsed,
} from '../src/lib/ui/nav-collapse';
import { DRAWER_VALUES } from '../src/lib/routing.svelte';

const ALL = [...DRAWER_VALUES];

describe('collapsedHead', () => {
  it('shows the first three display-order tabs', () => {
    expect(collapsedHead(ALL, 'chats')).toEqual([
      'chats',
      'groceries',
      'recipes',
    ]);
  });

  it('appends the active tab once when it sits outside the head', () => {
    expect(collapsedHead(ALL, 'samskara')).toEqual([
      'chats',
      'groceries',
      'recipes',
      'samskara',
    ]);
  });

  it('does not duplicate the active tab when it is already in the head', () => {
    const head = collapsedHead(ALL, 'groceries');
    expect(head).toEqual(['chats', 'groceries', 'recipes']);
    expect(head.filter((id) => id === 'groceries')).toHaveLength(1);
  });

  it('never shows a head tab the caller filtered out (non-admin feedback)', () => {
    const nonAdmin = ALL.filter((id) => id !== 'feedback');
    // A non-admin cannot land on feedback (the route refuses), but the
    // head must also not resurrect it from a stale active id.
    const head = collapsedHead(nonAdmin, 'feedback');
    expect(head).not.toContain('feedback');
  });

  it('keeps the head count at NAV_COLLAPSE_HEAD for non-active inputs', () => {
    const head = collapsedHead(ALL, 'library');
    expect(head).toHaveLength(NAV_COLLAPSE_HEAD + 1); // head + active
  });

  it('handles an empty id list', () => {
    expect(collapsedHead([], 'chats')).toEqual([]);
  });
});

describe('visibleTabIds', () => {
  it('returns every id when expanded', () => {
    expect(visibleTabIds(ALL, false, 'wiki')).toEqual(ALL);
  });

  it('returns the collapsed head when collapsed', () => {
    expect(visibleTabIds(ALL, true, 'wiki')).toEqual(
      collapsedHead(ALL, 'wiki')
    );
  });
});

describe('persistence (nak:nav-collapse:v1)', () => {
  /** Minimal localStorage stub; each test gets a fresh bag. */
  function withStorage(run: (store: Record<string, string>) => void): void {
    const store: Record<string, string> = {};
    const fake = {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => {
        store[k] = String(v);
      },
      removeItem: (k: string) => {
        delete store[k];
      },
    };
    const existing = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: fake,
    });
    try {
      run(store);
    } finally {
      if (existing) {
        Object.defineProperty(globalThis, 'localStorage', existing);
      } else {
        // @ts-expect-error test-only teardown of the stubbed global
        delete globalThis.localStorage;
      }
    }
  }

  it('defaults to expanded (false) with no stored value', () => {
    withStorage((store) => {
      expect(readNavCollapsed()).toBe(false);
      expect(store).toEqual({});
    });
  });

  it('round-trips a collapsed write', () => {
    withStorage((store) => {
      writeNavCollapsed(true);
      expect(store['nak:nav-collapse:v1']).toBe('1');
      expect(readNavCollapsed()).toBe(true);
    });
  });

  it('clears the key on an expanded write instead of storing "0"', () => {
    withStorage((store) => {
      writeNavCollapsed(true);
      writeNavCollapsed(false);
      expect(store['nak:nav-collapse:v1']).toBeUndefined();
      expect(readNavCollapsed()).toBe(false);
    });
  });

  it('reads garbage as expanded rather than crashing', () => {
    withStorage(() => {
      localStorage.setItem('nak:nav-collapse:v1', 'collapsed!!');
      expect(readNavCollapsed()).toBe(false);
    });
  });

  it('treats a thrown write (quota) as a no-op', () => {
    const throwing = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {},
    };
    const existing = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: throwing,
    });
    try {
      expect(() => writeNavCollapsed(true)).not.toThrow();
    } finally {
      if (existing) {
        Object.defineProperty(globalThis, 'localStorage', existing);
      } else {
        // @ts-expect-error test-only teardown of the stubbed global
        delete globalThis.localStorage;
      }
    }
  });

  it('returns expanded when storage is unavailable (node/SSR)', () => {
    const existing = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    // @ts-expect-error test-only removal of the global
    delete globalThis.localStorage;
    try {
      expect(readNavCollapsed()).toBe(false);
      expect(() => writeNavCollapsed(true)).not.toThrow();
    } finally {
      if (existing) {
        Object.defineProperty(globalThis, 'localStorage', existing);
      }
    }
  });
});

describe('hidden-override regression pin (the caught bug)', () => {
  const css = readFileSync(
    join(__dirname, '..', 'src', 'styles.css'),
    'utf8'
  );

  it('styles.css carries the explicit display:none for hidden nav rows', () => {
    expect(
      css.match(/\.sidebar-nav \.thread-row\[hidden\]\s*\{\s*display:\s*none;/),
      'the .sidebar-nav .thread-row[hidden] display:none rule is gone - ' +
        'without it the collapsed nav shows every tab, because .row ' +
        "display:flex outranks the UA's [hidden] rule"
    ).not.toBeNull();
  });

  it('styles.css still sets .row display:flex (the hazard is real)', () => {
    expect(
      css.match(/\.row\s*\{\s*display:\s*flex;/),
      '.row lost its display:flex - either the hazard is gone (drop the ' +
        'override rule and this pin) or the scanner is blind'
    ).not.toBeNull();
  });
});

describe('DRAWER_VALUES is display-ordered (collapse-head contract)', () => {
  it('the collapse head canary: first three ids are the sketch tabs', () => {
    expect(
      ALL.slice(0, NAV_COLLAPSE_HEAD),
      'DRAWER_VALUES order is the sidebar display order - reordering it ' +
        'changes which tabs survive the collapsed nav. If the display ' +
        'order changed intentionally, update Chat.svelte DOM order to ' +
        'match and re-canary this test.'
    ).toEqual(['chats', 'groceries', 'recipes']);
  });

  it('DRAWER_VALUES length matches the DOM nav strip (conservative scan)', () => {
    const chat = readFileSync(
      join(__dirname, '..', 'src', 'screens', 'Chat.svelte'),
      'utf8'
    );
    const nav = chat.slice(
      chat.indexOf('class="sidebar-nav"'),
      chat.indexOf('</header>', chat.indexOf('class="sidebar-nav"'))
    );
    const domTabs = nav.match(/drawerTab === '([a-z]+)'/g) ?? [];
    const ids = [...new Set(domTabs.map((s) => s.match(/'([a-z]+)'/)![1]))];
    expect(
      ids,
      'the sidebar-nav DOM and DRAWER_VALUES disagree - update both together'
    ).toEqual(ALL);
  });
});
