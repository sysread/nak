/**
 * The drawer nav's partial collapse: which tabs render when the nav
 * is folded, and where the folded state lives per device.
 *
 * Shape: the collapsed head is the first NAV_COLLAPSE_HEAD tabs of
 * DRAWER_VALUES (whose order IS the sidebar's display order) plus
 * the active tab when it sits outside that head. The active-tab
 * clause exists for deep links: `?drawer=wiki&...` can land the user
 * on a tab the collapsed nav would otherwise hide entirely, and a
 * nav with no active tab above a visible panel reads as broken. The
 * head self-heals - navigate back into the first three and it
 * shrinks back to three.
 *
 * Persistence is a per-device UI preference (same class as the theme
 * cache in src/lib/theme.ts): plain localStorage, never Supabase.
 * Expanded is the default; a missing key, a thrown quota write, or
 * an unavailable storage global all degrade to expanded.
 */

/** How many leading tabs survive the collapse (the sketch: Chats, Groceries, Recipes). */
export const NAV_COLLAPSE_HEAD = 3;

const STORAGE_KEY = 'nak:nav-collapse:v1';

/**
 * The collapsed head: the first NAV_COLLAPSE_HEAD display-order ids,
 * plus activeId appended once when it is not already in the head.
 * Callers pass an already-filtered id list (the admin gate removes
 * `feedback` for non-admins), so a tab the account cannot see never
 * resurrects into the head.
 */
export function collapsedHead(
  ids: readonly string[],
  activeId: string
): string[] {
  const head = ids.slice(0, NAV_COLLAPSE_HEAD).map(String);
  if (ids.includes(activeId) && !head.includes(activeId)) {
    head.push(activeId);
  }
  return head;
}

/** Full visible-set resolver: expanded shows every id, collapsed the head. */
export function visibleTabIds(
  ids: readonly string[],
  collapsed: boolean,
  activeId: string
): string[] {
  return collapsed ? collapsedHead(ids, activeId) : [...ids];
}

/** Read the per-device collapsed flag. Anything unreadable reads as expanded. */
export function readNavCollapsed(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Persist the collapsed flag. Collapsed stores '1'; expanded clears
 * the key (absent = expanded) so the bag stays empty in the default
 * state. Quota / private-mode failures are no-ops: losing the pref
 * costs one re-collapse after a reload.
 */
export function writeNavCollapsed(collapsed: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (collapsed) localStorage.setItem(STORAGE_KEY, '1');
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // quota / private mode - treat as no-op, same posture as theme.ts
  }
}
