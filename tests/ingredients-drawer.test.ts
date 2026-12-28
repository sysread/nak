/**
 * Component test for IngredientsDrawer's cooking-mode checkboxes: the
 * drawer gains a used-checkbox per row ONLY while a cooking session is
 * active (normal mode stays the display-only legend, zero checkboxes),
 * the box mirrors the passed used-state, and its change event routes
 * the toggle to the host WITHOUT touching the drawer rune's selection
 * (the long-press highlight is a separate interaction; a checkbox tap
 * must never move or wipe it).
 *
 * The drawer reads the `cookingDrawer` rune singleton, so each test
 * opens the drawer first and closes it after to stay order-independent.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, fireEvent } from '@testing-library/svelte';
import IngredientsDrawer from '../src/components/IngredientsDrawer.svelte';
import { cookingDrawer } from '../src/lib/cooking-drawer.svelte';
import type { IngredientDrawerRow } from '../src/lib/ui/cooking-drawer';

function row(overrides: Partial<IngredientDrawerRow>): IngredientDrawerRow {
  return {
    name: 'salt',
    qty: '1 tsp',
    approx: null,
    optional: false,
    note: null,
    selected: false,
    used: null,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  cookingDrawer.close();
});

describe('IngredientsDrawer — cooking gating', () => {
  it('renders zero checkboxes in normal mode (display-only legend)', () => {
    cookingDrawer.open();
    const { container } = render(IngredientsDrawer, {
      rows: [row({}), row({ name: 'pepper', qty: null })],
    });
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    expect(container.querySelectorAll('.ing-check')).toHaveLength(0);
  });

  it('renders one checkbox per row in cooking mode, mirroring the used-state', () => {
    cookingDrawer.open();
    const { container } = render(IngredientsDrawer, {
      rows: [row({ used: true }), row({ name: 'pepper', qty: null, used: false })],
      cooking: true,
    });
    const boxes = container.querySelectorAll('input[type="checkbox"]');
    expect(boxes).toHaveLength(2);
    expect((boxes[0] as HTMLInputElement).checked).toBe(true);
    expect((boxes[1] as HTMLInputElement).checked).toBe(false);
    expect(boxes[0].getAttribute('aria-label')).toBe('Mark salt as used');
  });

  it('marks used rows with the used class (strikethrough treatment hook)', () => {
    cookingDrawer.open();
    const { container } = render(IngredientsDrawer, {
      rows: [row({ used: true }), row({ name: 'pepper', qty: null, used: false })],
      cooking: true,
    });
    const used = container.querySelectorAll('.ing-row.used');
    expect(used).toHaveLength(1);
    expect(used[0].textContent).toContain('salt');
  });

  it('swaps the footer copy in cooking mode (no stale "nothing tappable")', () => {
    cookingDrawer.open();
    const normal = render(IngredientsDrawer, { rows: [row({})] });
    expect(normal.container.textContent).toContain('nothing tappable');
    normal.unmount();
    const cooking = render(IngredientsDrawer, { rows: [row({})], cooking: true });
    expect(cooking.container.textContent).not.toContain('nothing tappable');
  });
});

describe('IngredientsDrawer — checkbox tap separation', () => {
  it('routes the toggle to the host callback with (name, checked)', () => {
    cookingDrawer.open();
    const onToggleUsed = vi.fn();
    const { container } = render(IngredientsDrawer, {
      rows: [row({ name: 'butter', used: false })],
      cooking: true,
      onToggleUsed,
    });
    const box = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    fireEvent.click(box);
    expect(onToggleUsed).toHaveBeenCalledWith('butter', true);
  });

  it('a checkbox tap never moves or wipes the long-press highlight', () => {
    cookingDrawer.open('salt');
    const { container } = render(IngredientsDrawer, {
      rows: [row({ name: 'butter', used: false })],
      cooking: true,
      onToggleUsed: () => {},
    });
    const box = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    fireEvent.click(box);
    expect(cookingDrawer.state.selectedName).toBe('salt');
    expect(cookingDrawer.state.open).toBe(true);
  });

  it('the change event fires only once per tap (no synthetic double-dispatch)', () => {
    cookingDrawer.open();
    const onToggleUsed = vi.fn();
    const { container } = render(IngredientsDrawer, {
      rows: [row({ used: false })],
      cooking: true,
      onToggleUsed,
    });
    const box = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    fireEvent.click(box);
    expect(onToggleUsed).toHaveBeenCalledTimes(1);
  });
});
