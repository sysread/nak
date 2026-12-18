/**
 * The delivery hop of the notify-ingest path: executes a
 * routeNotifyEntry decision against the ONE notify surface (the
 * notifications module). Split from the pure router so tests pin
 * the decision without importing browser-state modules. The
 * surface's own gates (notify preference, permission, tab
 * visibility) apply inside each surface function.
 */

import type { NotifyRoute } from './notify-route';
import {
  notifyTurnComplete,
  notifyTurnFailed,
  notifyFeedbackEvent,
  notifyGeneric,
} from '$lib/notifications.svelte';

export function deliverNotifyRoute(route: NotifyRoute): void {
  switch (route.surface) {
    case 'feedback':
      notifyFeedbackEvent(route.args);
      return;
    case 'turnComplete':
      notifyTurnComplete(route.args);
      return;
    case 'turnFailed':
      notifyTurnFailed(route.args);
      return;
    case 'generic':
      notifyGeneric(route.args);
      return;
  }
}
