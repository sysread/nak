/**
 * Window-level event bus for cross-surface notification of rule
 * writes. Parallel to `memory-events.ts` / `skill-events.ts`.
 * Emitters: the Rules panel's direct edits, and the realtime relay
 * in Chat.svelte (SupabaseService.subscribeToRuleChanges ->
 * emitRuleChange), which is how the server-side writer - the chat
 * model's rules combination tool - reaches an open panel. The Rules
 * panel and sidebar re-run their search to refresh; the
 * RulesChangelogPanel reloads its first page so a write that lands
 * while the panel is open shows up without a manual refresh.
 */
const RULE_CHANGE_EVENT = 'nak:rule-change';

export function emitRuleChange(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(RULE_CHANGE_EVENT));
}

export function onRuleChange(handler: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const listener = (): void => handler();
  window.addEventListener(RULE_CHANGE_EVENT, listener);
  return () => window.removeEventListener(RULE_CHANGE_EVENT, listener);
}
