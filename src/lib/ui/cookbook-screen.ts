/**
 * UI-behavior primitives scoped to the Cookbook screen
 * (src/screens/Cookbook.svelte). Pure functions only - no runes, no
 * Svelte imports, no DOM. The screen composes these with its own
 * framework-native reactivity (the cookbook-store reads, the routing
 * sync, the supabase orchestration, and the markup).
 *
 * Sibling modules split the cookbook surface by feature:
 * `recipe-list.ts` owns the sidebar listing, `recipe-detail.ts` the
 * detail pane's source line / ToC threshold / lightbox carousel math.
 * This module owns the decisions that are the screen's own: which
 * loaded row the routed id resolves to, the edit-form draft seeds and
 * validation ladder, the photo-draft lifecycle (pick gates, reorder,
 * save payload), the auto-generated change messages, and the History
 * panel's row states and copy.
 *
 * Named `cookbook-screen.ts` (not `cookbook.ts`) because the cookbook
 * domain already owns nearby names - `cookbook-store.svelte.ts` is
 * the reactive store and `cooklang.ts` / `recipe-limits.ts` are the
 * domain modules.
 */

import { MAX_ATTACHMENT_BYTES } from '$lib/attachments';
import { MAX_RECIPE_COOKLANG_CHARS, MAX_RECIPE_TITLE_CHARS } from '$lib/recipe-limits';
import type { ActiveSession } from '../supabase/types/settings';
import type { Recipe, RecipePhoto, RecipePhotoInput } from '../supabase';
import type { Ingredient } from '$lib/cooklang';
import { normalizeGroceryName } from './grocery-list';
import { findLoadedRecipe } from './recipe-list';

// ---------------------------------------------------------------
// Selected-recipe resolution
// ---------------------------------------------------------------

/**
 * Resolve the routed recipe id against the rows the screen can
 * render: every loaded set first (the paginated browse window plus
 * the complete Upcoming / Favorites buckets - the store row is the
 * freshest copy after an edit), then the by-id fallback fetch - but
 * only when that row actually matches the id, so a stale fetch for a
 * previously-routed recipe can't render under the new route. Returns
 * null when nothing matches (still fetching, offline and not saved,
 * or genuinely gone).
 *
 * The read-through effect calls this with `fetched: null` to ask the
 * narrower question "is the id already in the loaded sets" before
 * spending a fetch on it.
 */
export function resolveActiveRecipe(
  id: string | null,
  recipes: readonly Recipe[],
  upcoming: readonly Recipe[],
  favorites: readonly Recipe[],
  fetched: Recipe | null,
): Recipe | null {
  if (!id) return null;
  return (
    findLoadedRecipe(id, recipes, upcoming, favorites) ??
    (fetched && fetched.id === id ? fetched : null)
  );
}

// ---------------------------------------------------------------
// Edit-form draft seeds
// ---------------------------------------------------------------

/**
 * The editable content fields the edit pane drafts. Exported as the
 * named return shape of `newRecipeDraft` / `editRecipeDraft` - no
 * consumer imports it by name today; the screen spreads the fields
 * into its own $state runes. Not dead code.
 */
export type RecipeDraftSeed = {
  title: string;
  source: string;
  sourceUrl: string;
  cooklang: string;
  rating: number | null;
  changeMessage: string;
};

/**
 * Draft seed for a brand-new recipe.
 *
 * The cooklang field starts with a minimal Cooklang scaffold so the
 * user has a head start and a reminder of the syntax. A blank
 * textarea against "learn this DSL first" is hostile to the user
 * journey where they're typing a recipe in from a cookbook.
 *
 * New recipes start unrated. The user almost certainly hasn't cooked
 * it yet - rating belongs on the "did this work?" pass.
 *
 * The change message defaults to a sensible note for the initial
 * version - the user can replace it but doesn't have to invent
 * something on the very first save.
 */
export function newRecipeDraft(): RecipeDraftSeed {
  return {
    title: '',
    source: '',
    sourceUrl: '',
    cooklang: '>> servings: 4\n\n',
    rating: null,
    changeMessage: 'Created recipe.',
  };
}

/**
 * Draft seed for editing an existing recipe. Nullable row fields
 * (source, source_url) become empty strings - the form's "absent"
 * sentinel, mapped back to null on save by `trimmedOrNull`.
 *
 * The change message starts empty to force the user to type a fresh
 * description for this edit; we intentionally don't carry the
 * previous message forward, since the message describes what's about
 * to change, not the prior state.
 */
export function editRecipeDraft(recipe: Recipe): RecipeDraftSeed {
  return {
    title: recipe.title,
    source: recipe.source ?? '',
    sourceUrl: recipe.source_url ?? '',
    cooklang: recipe.cooklang,
    rating: recipe.rating,
    changeMessage: '',
  };
}

// ---------------------------------------------------------------
// Save validation + wire mapping
// ---------------------------------------------------------------

/**
 * First validation error for the edit form's fields, or null when the
 * draft is saveable. Check order matches the form's visual order
 * (title, cooklang source, change message) with the photo-upload gate
 * last, so the reported error is always the topmost offending field.
 * Expects a pre-trimmed title and change message (the caller trims
 * because it also sends the trimmed text to the save RPC); cooklang
 * is taken verbatim - emptiness is checked against the trimmed text
 * but the length cap against the raw text the row would store. The
 * caps mirror the recipe tool schemas (see $lib/recipe-limits) so the
 * UI rejects early instead of bouncing off a Supabase error.
 *
 * The `photosUploading` gate exists so the user can't submit a stale
 * draft that's missing an in-flight photo (upload = downscale +
 * sha256 + upsert; the draft row only lands once the upsert returns
 * an image id).
 */
export function recipeSaveError(draft: {
  title: string;
  cooklang: string;
  changeMessage: string;
  photosUploading: boolean;
}): string | null {
  if (draft.title.length === 0) return 'Title is required.';
  if (draft.title.length > MAX_RECIPE_TITLE_CHARS) {
    return `Title exceeds ${MAX_RECIPE_TITLE_CHARS}-char limit.`;
  }
  if (draft.cooklang.trim().length === 0) return 'Recipe source is required.';
  if (draft.cooklang.length > MAX_RECIPE_COOKLANG_CHARS) {
    return `Recipe source exceeds ${MAX_RECIPE_COOKLANG_CHARS}-char limit.`;
  }
  if (draft.changeMessage.length === 0) return 'Describe what changed before saving.';
  if (draft.photosUploading) {
    return 'Wait for photo uploads to finish before saving.';
  }
  return null;
}

/**
 * Collapse an optional form field to its wire shape: trimmed text, or
 * null when the input is empty or whitespace-only. The form's "absent"
 * sentinel is the empty string (inputs can't hold null); the row's is
 * NULL - this is the seam where the two meet, for `source` and
 * `source_url` on save.
 */
export function trimmedOrNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

// ---------------------------------------------------------------
// Photo drafts
// ---------------------------------------------------------------

/**
 * Cap on photos per recipe. Belt-and-suspenders with the editor's
 * file picker - the input is `multiple` but `photoPickVerdict`
 * rejects inserts that would push the draft over this. Tens of
 * photos per recipe is more than anyone reasonably wants on a single
 * dish; the cap exists to keep the version-snapshot link rows
 * bounded.
 */
export const MAX_RECIPE_PHOTOS = 12;

/**
 * The downscale ceiling, in whole megabytes, quoted in the edit
 * form's photo hint. Derived from the shared attachment byte cap so
 * the copy can never drift from what `validateFile` actually
 * enforces.
 */
export const MAX_PHOTO_UPLOAD_MB = Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024);

/**
 * Working photo entry for the edit pane. Each entry carries the
 * server-side `image_id` (already created via `upsertRecipeImage`
 * before being added to the draft) plus a display source for inline
 * preview, plus an in-memory `label` that the user is editing.
 * Label changes do NOT save until the user clicks Save - they
 * ride along on the same versioned write as title/cooklang/etc.
 * so the History panel shows one row per overall save, not a row
 * per keystroke. The save path forwards `{id, label}` pairs to
 * the update RPC as `photos` (see `photoLinkPayload`), so adds,
 * removes, reorders, AND label edits land in the version snapshot
 * together.
 */
export interface DraftPhoto {
  imageId: string;
  mimeType: string;
  sizeBytes: number;
  // Display-only source: a `data:` URI for a just-picked upload (bytes
  // in memory) or the resolved `url` for a photo loaded from the DB.
  // Save re-links by imageId, so the draft never carries bytes.
  src: string;
  label: string;
}

/**
 * Seed the edit pane's photo drafts from the loaded photo cache. The
 * saved label (or empty when there isn't one) seeds the caption
 * input - empty string is the "no caption" sentinel in the form; the
 * wire mapper trims it back to null on save.
 */
export function seedDraftPhotos(loaded: readonly RecipePhoto[]): DraftPhoto[] {
  return loaded.map((p) => ({
    imageId: p.id,
    mimeType: p.mime_type,
    sizeBytes: p.size_bytes,
    // Display source only - the resolved URL (signed bucket URL or
    // legacy data: URI) from listRecipePhotos. Save re-links by
    // imageId, so the draft never needs the bytes.
    src: p.url,
    label: p.label ?? '',
  }));
}

/**
 * Map the draft photo set to the ordered `{id, label}` pairs the
 * versioned save RPCs take. Labels pass through verbatim - the wire
 * helper (`splitPhotoInputs` in the supabase layer) normalises
 * empty / whitespace-only captions to null, so the form's empty-string
 * sentinel doesn't need translating here.
 */
export function photoLinkPayload(photos: readonly DraftPhoto[]): RecipePhotoInput[] {
  return photos.map((p) => ({ id: p.imageId, label: p.label }));
}

/**
 * Verdict for one user-picked file before the upload pipeline runs.
 * `cap` aborts the whole batch (every later file would hit the same
 * ceiling); `reject` skips just this file so a partial batch still
 * lets the good ones through. Exported as the named return shape of
 * `photoPickVerdict` - no consumer imports it by name today; the
 * screen dispatches on the string literals. Not dead code.
 */
export type PhotoPickVerdict =
  | { kind: 'cap'; error: string }
  | { kind: 'reject'; error: string }
  | { kind: 'ok' };

/**
 * Gate a picked file against the draft's photo cap, the images-only
 * rule, and the per-file size cap, in that order - so an oversized
 * non-image reads as "not an image", the more actionable message.
 * `sizeError` is `validateFile`'s result, passed in rather than
 * computed here so this stays free of the browser `File` type.
 */
export function photoPickVerdict(args: {
  name: string;
  mimeType: string;
  sizeError: string | null;
  draftCount: number;
}): PhotoPickVerdict {
  if (args.draftCount >= MAX_RECIPE_PHOTOS) {
    return {
      kind: 'cap',
      error: `Cannot add more than ${MAX_RECIPE_PHOTOS} photos to a recipe.`,
    };
  }
  if (!args.mimeType.startsWith('image/')) {
    return { kind: 'reject', error: `${args.name}: not an image.` };
  }
  if (args.sizeError) {
    return { kind: 'reject', error: `${args.name}: ${args.sizeError}` };
  }
  return { kind: 'ok' };
}

/**
 * Error line for a file that passed the pick gates but could not be
 * decoded by the canvas downscaler (corrupt bytes, or a format the
 * browser's image decoder doesn't support despite the image/* MIME).
 */
export function photoDecodeErrorLine(name: string): string {
  return `${name}: could not decode image.`;
}

/**
 * Verdict for a picked file whose imageId is known - fresh from the
 * upsert RPC, or reused from the batch's sha map. A skip means the
 * same image would be linked twice; the link table's composite PK
 * (recipe_version_id, image_id) forbids that, so the duplicate is
 * refused here with a visible note instead of failing the save later.
 * Exported as the named return shape of `photoDuplicateVerdict` -
 * no consumer imports it by name today; the screen dispatches on
 * the string literals. Not dead code.
 */
export type PhotoDuplicateVerdict =
  | { kind: 'append' }
  | { kind: 'skip'; note: string };

export function photoDuplicateVerdict(args: {
  name: string;
  imageId: string;
  photos: readonly DraftPhoto[];
}): PhotoDuplicateVerdict {
  if (args.photos.some((p) => p.imageId === args.imageId)) {
    return { kind: 'skip', note: `${args.name}: this photo was already added.` };
  }
  return { kind: 'append' };
}

/**
 * Error line for a file whose upload or RPC round-trip failed.
 * Storage-level RLS refusals surface as raw Postgres strings ("new
 * row violates row-level security policy") - meaningless to a user,
 * so they map to actionable copy. Every other failure passes its
 * message through: RPC validation errors are intentional copy, not
 * leaks. The caller logs the raw error to the console; this only
 * shapes the UI line, and the failure stays visible either way.
 */
export function photoUploadErrorLine(name: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (message.includes('row-level security')) {
    return `${name}: could not upload photo. Try re-adding it.`;
  }
  return `${name}: ${message}`;
}

/**
 * Move the photo at `index` one slot left (`dir` -1) or right (+1),
 * returning a new array; returns the input untouched when the move
 * would fall off either end, so the edge buttons are no-ops rather
 * than wrap-arounds (the strip is an ordered strip, not a ring - the
 * lightbox is the ring).
 */
export function moveDraftPhoto(
  photos: readonly DraftPhoto[],
  index: number,
  dir: -1 | 1,
): DraftPhoto[] {
  const target = index + dir;
  if (target < 0 || target >= photos.length) return [...photos];
  const next = [...photos];
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved!);
  return next;
}

// ---------------------------------------------------------------
// Auto-generated change messages
// ---------------------------------------------------------------

/**
 * Change message for a click-to-rate edit on the detail pane. A
 * one-step gesture, so we don't ask the user for a message; we
 * generate a parseable one that lands in the History panel like any
 * other version.
 */
export function ratingChangeMessage(next: number | null): string {
  return next === null
    ? 'Cleared rating.'
    : `Rated ${next} ${next === 1 ? 'star' : 'stars'}.`;
}

/**
 * Prefilled change message for the revert prompt - a sensible
 * "reverted to <date>" string so the user can hit Enter and move on.
 */
export function suggestedRevertMessage(createdAt: string): string {
  return `Reverted to version from ${formatVersionDate(createdAt)}.`;
}

// ---------------------------------------------------------------
// History panel
// ---------------------------------------------------------------

/**
 * Compact human-readable timestamp for History rows. Locale-aware
 * and falls back to the raw string if Date parsing fails.
 */
export function formatVersionDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * The History panel's summary line. `count` is null until the first
 * listRecipeVersions resolves - the count only renders once there is
 * a real number to show, so the summary doesn't flash "(0)" during
 * the load.
 */
export function historySummaryLabel(count: number | null): string {
  return count === null ? 'History' : `History (${count})`;
}

/**
 * Render state for one History row. The list is newest-first and the
 * newest row doubles as the "current state" anchor: clicking it exits
 * version-viewing instead of entering it, it carries the "current"
 * badge, and it highlights only when no snapshot is being viewed.
 * Older rows highlight when they are the snapshot on display.
 * Exported as the named return shape of `versionRowState` - no
 * consumer imports it by name today; the screen reads the fields
 * directly. Not dead code.
 */
export type VersionRowState = {
  /** Newest row - the live recipe's anchor, not a snapshot. */
  isCurrent: boolean;
  /** Row is the snapshot currently shown read-only (class:is-active). */
  isViewing: boolean;
  /** Anchor row highlighted because the live recipe is on display
   *  (class:is-current). */
  isCurrentShown: boolean;
};

export function versionRowState(
  index: number,
  versionId: string,
  viewingVersionId: string | null,
): VersionRowState {
  const isCurrent = index === 0;
  return {
    isCurrent,
    isViewing: !isCurrent && viewingVersionId === versionId,
    isCurrentShown: isCurrent && viewingVersionId === null,
  };
}

// ---------------------------------------------------------------
// Detail action-bar copy
// ---------------------------------------------------------------

/**
 * Hover-title for the upcoming / favorite bookmark toggles. Both are
 * server writes, hence the shared offline variant explaining the
 * greyed-out button instead of letting the click fail.
 */
export function bookmarkButtonTitle(
  online: boolean,
  active: boolean,
  kind: 'upcoming' | 'favorite',
): string {
  if (!online) return 'Reconnect to change bookmarks';
  if (kind === 'upcoming') {
    return active ? 'Remove from upcoming' : 'Mark as upcoming';
  }
  return active ? 'Remove from favorites' : 'Mark as favorite';
}

/** Screen-reader label for a bookmark toggle - the action the click
 *  performs, without the offline framing the sighted-user title
 *  carries (aria-pressed already conveys the current state). */
export function bookmarkAriaLabel(
  active: boolean,
  kind: 'upcoming' | 'favorite',
): string {
  if (kind === 'upcoming') {
    return active ? 'Remove from upcoming' : 'Mark as upcoming';
  }
  return active ? 'Remove from favorites' : 'Mark as favorite';
}

/**
 * Hover-title for the back-burner toggle. Server write like the
 * bookmarks, so the same offline variant explains the greyed-out
 * button. The inactive title states the consequence - hidden from
 * the default list, not deleted - because "back burner" alone
 * could read as archive-or-destroy to a first-time user.
 */
export function backBurnerButtonTitle(online: boolean, active: boolean): string {
  if (!online) return 'Reconnect to change';
  return active
    ? 'Return to the All recipes list'
    : 'Back burner (hidden from the All recipes list; kept and searchable)';
}

/** Screen-reader label for the back-burner toggle - the click action,
 *  no offline framing (same rule as bookmarkAriaLabel). */
export function backBurnerAriaLabel(active: boolean): string {
  return active ? 'Take off the back burner' : 'Put on the back burner';
}

/**
 * Hover-title for the edit / delete buttons. Both write to Supabase,
 * so they disable offline - the title explains the greyed-out button
 * instead of letting the click fail on submit.
 */
export function modifyActionTitle(
  online: boolean,
  action: 'edit' | 'delete',
): string {
  if (action === 'edit') return online ? 'Edit recipe' : 'Reconnect to edit';
  return online ? 'Delete recipe' : 'Reconnect to delete';
}

/**
 * Copy for the recipe-delete confirmation. Deleting a recipe cascades
 * to its `recipe_records` cooking log, and the log's deletion is
 * otherwise silent (no changelog) - this confirm is the one place the
 * cost is announced. `recordCount` is a live head count fetched at
 * confirm time (the Records section's loaded row count can be filtered
 * or stale); null means the count query FAILED, and the confirm
 * degrades to the plain message rather than blocking the delete. A
 * zero count keeps the clause - honest and rare.
 */
export function recipeDeleteConfirmMessage(recordCount: number | null): string {
  if (recordCount === null) return 'Delete this recipe? This cannot be undone.';
  const noun = recordCount === 1 ? 'record' : 'records';
  return `This deletes the recipe and its ${recordCount} ${noun}. This cannot be undone.`;
}

// ---------------------------------------------------------------
// Grocery-bridge pending guards + reload generation
// ---------------------------------------------------------------

/**
 * Start-order generation counter for reloads that must never apply a
 * stale snapshot: capture `next()` when the fetch starts, gate every
 * state write on `isCurrent(token)`. Start order wins, not resolve
 * order - the same discipline `loadGroceries` runs inline (the
 * shopping-trip rebuild's fix for slow reloads silently un-doing
 * check-offs). This is the first extracted instance; a bare counter
 * cannot be shared as a plain function, hence the factory.
 */
export interface LoadGeneration {
  next(): number;
  isCurrent(token: number): boolean;
}

export function createLoadGeneration(): LoadGeneration {
  let counter = 0;
  return {
     next: () => ++counter,
    isCurrent: (token: number) => token === counter,
  };
}

/**
 * Register names into the bridge's reactive pending set - the ONE
 * source of truth for the mid-save re-tap guard (the component's
 * handler checks `pendingNames.has(key)` directly; a separate
 * controller's internal set was the original bug: it never learned
 * about batch registrations, so a same-tick tap sailed through and
 * double-created). The caller MUST run this synchronously in the
 * click's own tick - before any await - so a tap dispatched in that
 * same tick already sees the names pending and is refused. Returns
 * the snapshot to reassign the reactive pending set to.
 */
export function registerNames(
  pending: ReadonlySet<string>,
  names: ReadonlyArray<string>,
): ReadonlySet<string> {
  const next = new Set(pending);
  for (const name of names) {
    if (name) next.add(name);
  }
  return next;
}

/**
 * Clear names (the single tap's own, or the whole Add-all batch)
 * after their reload settles; returns the next snapshot.
 */
export function withoutNames(
  set: ReadonlySet<string>,
  names: ReadonlyArray<string>,
): ReadonlySet<string> {
  const next = new Set(set);
  for (const name of names) next.delete(name);
  return next;
}

// ---------------------------------------------------------------
// Cooking-mode optimistic used-marks
// ---------------------------------------------------------------

/**
 * Flip one used-key in the cooking session's rendered-row set.
 * Reassigning (never mutating) is what makes the sync effect react.
 */
export function toggleUsedKey(
  rows: ReadonlySet<string>,
  key: string,
): ReadonlySet<string> {
  const next = new Set(rows);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

/**
 * Optimistic used-mark sync for cooking mode. A tap flips the row
 * locally the instant it is tapped (instant strikethrough feedback)
 * and the caller's `enqueue` persists it through the session-map
 * write queue; settles apply LATEST-TAP-WINS - an older tap's settle
 * never overwrites a newer tap's optimistic flip, which is what a
 * naive re-derive-on-success would do under rapid mark/unmark taps.
 *
 * `enqueue` resolves with the session map to re-derive from: the
 * post-write settings on success, a fresh read on failure (the
 * rollback), or undefined when even the truth refetch failed - that
 * double-failure strands the optimistic flip until the next
 * successful write, and `apply(undefined)` keeps the local state.
 * A no-op write (the session entry is gone: ended, expired, or a
 * stop queued ahead) resolves with a map lacking the key, so the
 * apply re-derives the row as unchecked - the rollback path.
 */
export interface UsedMarkSync {
  /** Optimistically flip + enqueue the write for one used-key. */
  tap(key: string, recipeId: string): void;
}

export function createUsedMarkSync(io: {
  flip: (key: string) => void;
  enqueue: (
    key: string,
    recipeId: string,
  ) => Promise<Record<string, ActiveSession> | undefined>;
  apply: (
    sessions: Record<string, ActiveSession> | undefined,
    recipeId: string,
  ) => void;
}): UsedMarkSync {
  let issued = 0;
  return {
    tap(key: string, recipeId: string): void {
      const tap = ++issued;
      io.flip(key);
      void io.enqueue(key, recipeId).then((sessions) => {
        if (tap !== issued) return;
        io.apply(sessions, recipeId);
      });
    },
  };
}


// ---------------------------------------------------------------
// Scale control
// ---------------------------------------------------------------

/**
 * The recipe scale multiplier: 1 = authored size. State lives on the
 * recipes row (workflow state, not content - see setRecipeScale);
 * these primitives cover the control's decisions. The modal open /
 * queue decisions for the D1 grocery interstitial live here too so
 * the state machine stays testable.
 */
export const SCALE_PRESETS = [0.5, 1, 1.5, 2] as const;

export const SCALE_MAX = 20;

/** Missing value (a stale offline row) reads as authored size. */
export function storedScale(scale: number | undefined | null): number {
  return scale ?? 1;
}

/** Compact control label: `1x`, `1.5x`, `2.5x`. */
export function scaleLabel(scale: number): string {
  return `${scaleLabelNumber(scale)}x`;
}

/** The bare number for input fields: `1`, `1.5`, `2.5`. */
export function scaleLabelNumber(scale: number): string {
  // Trailing-zero-free decimal; 1.5 stays "1.5", 2 stays "2".
  return String(Math.round(scale * 100) / 100);
}

/**
 * The `<select>` value for a stored scale: a preset's string, or
 * 'stored' when a custom value is displayed as its own labeled
 * option. ('custom' is reserved for the Custom... editor trigger.)
 */
export function scaleSelectValue(scale: number): string {
  return (SCALE_PRESETS as readonly number[]).includes(scale)
    ? String(scale)
    : 'stored';
}

/**
 * Validate the custom scale input: a decimal POINT only (a comma is
 * a rejected shape, not a locale variant), positive, inside the
 * column's (0, 20] bound. Returns the value or the error line.
 */
export function validateCustomScale(
  raw: string
): { value: number } | { error: string } {
  const t = raw.trim();
  if (t.length === 0) return { error: 'Enter a scale amount.' };
  if (t.includes(',')) return { error: 'Use a decimal point, not a comma.' };
  const v = Number(t);
  if (!Number.isFinite(v) || v <= 0) return { error: 'Enter a positive number.' };
  // The column stores the ROUNDED value (2 decimals), so validate the
  // rounded value - a raw 0.001 would round to 0 and violate the
  // scale > 0 check at write time.
  const rounded = Math.round(v * 100) / 100;
  if (rounded <= 0) return { error: 'Enter a positive number.' };
  if (rounded > SCALE_MAX) return { error: `Scale tops out at ${SCALE_MAX}x.` };
  return { value: rounded };
}

/**
 * The D1 grocery-rescale modal decision: open only when the scale
 * CHANGES (not on an initial load) and the recipe has on-list
 * recipe-linked items. N === 0 copies straight through with no
 * modal. The count comes from the pane's loaded grocery rows
 * (on_list flags); a No answer applies to that change only - the
 * next change re-asks.
 */
export function shouldOpenGroceryRescale(args: {
  from: number;
  to: number;
  onListCount: number;
}): boolean {
  return args.from !== args.to && args.onListCount > 0;
}

/** Count-to-noun for the rescale ask: "1 item" / "3 items". */
export function groceryItemCountLabel(n: number): string {
  return `${n} ${n === 1 ? 'item' : 'items'}`;
}

/**
 * The D1 grocery-rescale plan: match the recipe's on-list products to
 * the recipe's SCALED ingredients by normalized name and derive each
 * open entry's new amount from the recipe (NOT from the entry's
 * current text, which may have been written at any earlier scale or
 * hand-edited). Products off-list have no open entry - their closed
 * purchase history is untouched. Unmatched products (name no longer
 * parses from the recipe) are reported, not guessed at.
 */
export interface GroceryRescaleUpdate {
  productId: string;
  entryId: string;
  name: string;
  count: string | null;
  unit: string | null;
}

export function groceryRescalePlan(args: {
  products: ReadonlyArray<{
    id: string;
    name: string;
    entry_id: string | null;
    on_list: boolean;
  }>;
  ingredients: readonly Ingredient[];
}): { updates: GroceryRescaleUpdate[]; unmatched: string[] } {
  const byName = new Map(
    args.ingredients.map((i) => [normalizeGroceryName(i.name), i] as const)
  );
  const updates: GroceryRescaleUpdate[] = [];
  const unmatched: string[] = [];
  for (const p of args.products) {
    if (!p.on_list || !p.entry_id) continue;
    const ing = byName.get(normalizeGroceryName(p.name));
    if (!ing) {
      unmatched.push(p.name);
      continue;
    }
    updates.push({
      productId: p.id,
      entryId: p.entry_id,
      name: p.name,
      count: ing.qty,
      unit: ing.unit,
    });
  }
  return { updates, unmatched };
}
