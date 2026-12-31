// The infinite-scroll attachment factory. The factory takes the
// params object - attachments have no param slot, so config closes
// over - and returns the attachment function.
import { describe, expect, it, vi, afterEach } from 'vitest';
import { infiniteScroll } from '../src/lib/actions/infinite-scroll';

type IOCallback = (entries: Array<{ isIntersecting: boolean }>) => void;

let lastObserver: {
  rootMargin: string | undefined;
  disconnect: ReturnType<typeof vi.fn>;
  observe: ReturnType<typeof vi.fn>;
  fire: (isIntersecting: boolean) => void;
} | null = null;

class FakeIntersectionObserver {
  rootMargin: string | undefined;
  disconnect = vi.fn();
  observe = vi.fn();
  callback: IOCallback;
  constructor(callback: IOCallback, options?: { rootMargin?: string }) {
    this.callback = callback;
    this.rootMargin = options?.rootMargin;
    lastObserver = {
      rootMargin: options?.rootMargin,
      disconnect: this.disconnect,
      observe: this.observe,
      fire: (isIntersecting: boolean) =>
        this.callback([{ isIntersecting }]),
    };
  }
}

afterEach(() => {
  lastObserver = null;
  vi.unstubAllGlobals();
});

describe('infiniteScroll attachment factory', () => {
  it('runs the live onHit closure when the sentinel intersects', () => {
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
    const onHit = vi.fn();
    const attach = infiniteScroll({ onHit });
    const node = document.createElement('div');
    const cleanup = attach(node);

    expect(lastObserver?.rootMargin).toBe('200px 0px');
    lastObserver!.fire(true);
    expect(onHit).toHaveBeenCalledTimes(1);
    lastObserver!.fire(false);
    expect(onHit).toHaveBeenCalledTimes(1);

    cleanup?.();
    expect(lastObserver?.disconnect).toHaveBeenCalled();
  });

  it('honors a custom rootMargin', () => {
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
    const attach = infiniteScroll({ onHit: () => {}, rootMargin: '0px' });
    attach(document.createElement('div'));
    expect(lastObserver?.rootMargin).toBe('0px');
  });

  it('bails without an observer when IntersectionObserver is absent', () => {
    // Old-browser / non-DOM branch: the attachment must not throw and
    // must produce no cleanup (no observer exists to disconnect).
    expect(typeof IntersectionObserver).toBe('undefined');
    const attach = infiniteScroll({ onHit: () => {} });
    const node = document.createElement('div');
    expect(() => attach(node)).not.toThrow();
  });
});
