<script lang="ts">
  /*
   * Overview surface for the Rules diagnostics tab: the global,
   * always-on read on the rules corpus and its maintenance machinery -
   * the rules twin of SamskaraHealthPanel (the Rules drawer tab's
   * DEFAULT landing page). One snapshot call
   * (`rules_health_snapshot`) backs the whole page; no stored history,
   * everything recomputes live on open, on Refresh, and on the
   * background refresh ticks (the 30s interval + visibility-return
   * refetch from `$lib/ui/rules-health`).
   *
   * Composition only: the drain-bucket / ledger / worker / fire row
   * assembly, the severity thresholds, and the sweep-staleness bands
   * are delegated to `$lib/ui/rules-health`; the relative-time format
   * comes from `$lib/ui/memories` (shared with the rules detail pane).
   * The class vocabulary (health-card / health-row / sev-dot / ...)
   * deliberately matches the samskara panel's so the global terminal-
   * style overrides in styles.css apply unmodified.
   */
  import { onMount } from 'svelte';
  import { app } from '$lib/state.svelte';
  import {
    drainRows,
    fireRows,
    judgmentPace,
    ledgerRows,
    populationRows,
    rulesHealthHeadline,
    rulesOverallSeverity,
    ruleCountPhrase,
    startRulesHealthAutoRefresh,
    workerRows,
  } from '$lib/ui/rules-health';
  import type { RulesHealthSnapshot } from '$lib/supabase';

  let loading = $state(true);
  let error = $state<string | null>(null);
  let snap = $state<RulesHealthSnapshot | null>(null);

  /**
   * Fetch a fresh snapshot. The mount fetch and the Refresh button
   * show the loading state; the background refresh ticks (the
   * auto-refresh loop below) pass `background` so the cards do not
   * blank out for every tick, and a failed tick keeps the prior
   * cards on screen - a transient blip should not blank a working
   * page, and the next tick retries. A background failure with
   * nothing to show yet (the mount fetch never landed) reports the
   * error as usual.
   */
  async function load(background = false): Promise<void> {
    if (!app.supabase) {
      error = 'Not connected to Supabase yet.';
      loading = false;
      return;
    }
    if (!background) loading = true;
    error = null;
    const sb = app.supabase;
    try {
      snap = await sb.rulesHealthSnapshot();
    } catch (err) {
      if (!background || !snap) {
        error = err instanceof Error ? err.message : String(err);
      }
    } finally {
      if (!background) loading = false;
    }
  }

  onMount(() => {
    void load();
    // The snapshot is live-recomputed per read, so a long-open tab
    // otherwise pins its mount-time verdict over a pipeline that has
    // since drained. Refresh on the 30s interval plus on every
    // return to a visible tab; the returned stop tears both down on
    // unmount (a drawer-tab switch away and back refetches via the
    // fresh mount). Same shape as the desk-liveness watch's poll
    // plus the update poller's visibilitychange catch-up.
    return startRulesHealthAutoRefresh(
      () => void load(true),
      {
        setInterval: (fn, ms) => window.setInterval(fn, ms),
        clearInterval: (handle) => window.clearInterval(handle as number),
        onVisibilityChange: (listener) => {
          document.addEventListener('visibilitychange', listener);
          return () => document.removeEventListener('visibilitychange', listener);
        },
        isVisible: () => document.visibilityState === 'visible',
      },
    );
  });

  const population = $derived(snap ? populationRows(snap) : []);
  const drain = $derived(snap ? drainRows(snap) : []);
  const ledger = $derived(snap ? ledgerRows(snap) : []);
  const worker = $derived(snap ? workerRows(snap, Date.now()) : []);
  const fires = $derived(snap ? fireRows(snap, Date.now()) : []);
  const overall = $derived(snap ? rulesOverallSeverity(snap, Date.now()) : 'ok');
</script>

<div class="rules-health">
  {#if loading}
    <p class="subtle">Loading diagnostics…</p>
  {:else if error}
    <p class="error">{error}</p>
  {:else if snap}
    <div class="health-headline">
      <span class="sev-dot sev-{overall}" aria-hidden="true"></span>
      <span>{rulesHealthHeadline(overall)}</span>
      <button type="button" class="secondary health-refresh" onclick={() => void load()}>Refresh</button>
    </div>

    <p class="health-note subtle">
      Nak mines <strong>rules</strong> - standing instructions for how it
      treats you - from settled conversations, and judges each candidate
      against your past exchanges: grounded evidence promotes it,
      contradiction deletes it, anything thinner is pinned for the
      never-evidenced reaper. Below is the corpus and whether that
      machinery is keeping up.
    </p>

    <h3 class="health-group">Population <span class="health-group-note">({ruleCountPhrase(snap.active + snap.pending + snap.declined)})</span></h3>
    <div class="health-card">
      {#each population as row (row.label)}
        <div class="health-row">
          <span class="health-label">{row.label}</span>
          <span class="health-value">{row.value}</span>
        </div>
      {/each}
    </div>

    <h3 class="health-group">Pending drain <span class="health-note-inline subtle">{judgmentPace()}</span></h3>
    <div class="health-card">
      {#each drain as row (row.label)}
        <div class="health-row">
          {#if row.sev}<span class="sev-dot sev-{row.sev}" aria-hidden="true"></span>{/if}
          <span class="health-label">{row.label}</span>
          <span class="health-value">{row.value}</span>
        </div>
      {/each}
    </div>
    <p class="health-note subtle">
      A pending candidate never fires on its own: the judgment worker
      retrieves the past exchanges that would have triggered it and
      rules on each, in its own completion, once per hourly tick.
    </p>

    <h3 class="health-group">Judging ledger</h3>
    <div class="health-card">
      {#each ledger as row (row.label)}
        <div class="health-row">
          <span class="health-label">{row.label}</span>
          <span class="health-value">{row.value}</span>
        </div>
      {/each}
    </div>

    <h3 class="health-group">Worker health</h3>
    <div class="health-card">
      {#each worker as row (row.label)}
        <div class="health-row">
          {#if row.sev}<span class="sev-dot sev-{row.sev}" aria-hidden="true"></span>{/if}
          <span class="health-label">{row.label}</span>
          <span class="health-value">{row.value}</span>
        </div>
      {/each}
    </div>

    <h3 class="health-group">Fires</h3>
    <div class="health-card">
      {#each fires as row (row.label)}
        <div class="health-row">
          <span class="health-label">{row.label}</span>
          <span class="health-value">{row.value}</span>
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  /* Kept visually identical to SamskaraHealthPanel (same class
     vocabulary, same spacing) so the two diagnostics pages read as one
     surface family; styles.css' terminal-style overrides target these
     plain class names globally. */
  .rules-health {
    padding: 0.5rem 0 1.5rem;
    font-size: 0.88rem;
  }
  .health-headline {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-weight: 600;
    margin-bottom: 0.5rem;
  }
  .health-refresh {
    margin-left: auto;
    font-size: 0.78rem;
    padding: 0.2rem 0.5rem;
  }
  .health-group {
    font-size: 0.74rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    margin: 1rem 0 0.35rem;
  }
  .health-group-note {
    text-transform: none;
    font-weight: 400;
    letter-spacing: 0;
  }
  .health-note-inline {
    text-transform: none;
    font-weight: 400;
    letter-spacing: 0;
    margin-left: 0.35rem;
  }
  .health-note {
    margin: 0.35rem 0 0;
    font-size: 0.78rem;
    line-height: 1.4;
  }
  .health-card {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    padding: 0.4rem 0.6rem;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }
  .health-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .health-label {
    color: var(--muted);
  }
  .health-value {
    margin-left: auto;
    font-variant-numeric: tabular-nums;
  }
  /* Severity dot. Green/amber/red for ok/warn/alarm, sized to read as a
     status light next to each row without dominating. */
  .sev-dot {
    width: 0.6rem;
    height: 0.6rem;
    border-radius: var(--radius-round);
    flex-shrink: 0;
    background: var(--muted);
  }
  .sev-ok {
    background: var(--ok, #22c55e);
  }
  .sev-warn {
    background: #f59e0b;
  }
  .sev-alarm {
    background: var(--danger, #ef4444);
  }
</style>
