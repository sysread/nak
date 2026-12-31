/**
 * Infinite-scroll attachment for the "load the next page" step of the
 * offset-paginated browse lists (RecipeList, MemoryList, WikiList
 * sidebars): fires `onHit` when a sentinel element scrolls into view.
 *
 * Formerly a `use:` action, retired with the 5.62 action deprecation;
 * the params object moved from the action's param slot into the
 * factory call, which is the attachment idiom for configuration.
 *
 * DOM glue, not a pure UI primitive - it owns an IntersectionObserver
 * keyed to a real node - so it lives here rather than in
 * `src/lib/ui/`. Callers mount the sentinel under an `{#if hasMore}`
 * block so the node unmounts (and the observer disconnects) the moment
 * the list is drained; remounting on the next refill re-arms the
 * attachment without any explicit enable/disable wiring.
 *
 * `onHit` is read live on each intersection, so a component can hand
 * over a closure that calls into its current store state without
 * re-running the attachment when the closure identity changes.
 *
 * `rootMargin` defaults to 200px so the fetch starts a screenful
 * before the sentinel is actually visible - the same lookahead the
 * thread drawer's sentinels use, so paging feels seamless rather than
 * "scroll, wait, scroll."
 */
import type { Attachment } from 'svelte/attachments';

interface InfiniteScrollParams {
  onHit: () => void;
  rootMargin?: string;
}

export const infiniteScroll =
  (params: InfiniteScrollParams): Attachment<HTMLElement> =>
  (node) => {
    // No IntersectionObserver (old browser, or a non-DOM test env): the
    // list still works, it just won't auto-page. Bail without throwing
    // so the sidebar renders the rows it already has.
    if (typeof IntersectionObserver === 'undefined') {
      return undefined;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) params.onHit();
        }
      },
      { rootMargin: params.rootMargin ?? '200px 0px', threshold: 0 }
    );
    observer.observe(node);

    return () => observer.disconnect();
  };
