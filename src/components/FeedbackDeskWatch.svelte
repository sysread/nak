<script lang="ts">
  /**
   * Headless single poller of the desk heartbeat. Renders nothing -
   * it exists to run the desk-liveness read loop exactly once,
   * writing into the shared `deskLivenessWatch` store that three
   * renders read passively: the Feedback panel's top pill and the
   * diagnostic-pills registry's desk pill (desktop column + mobile
   * wharf).
   *
   * Why headless + single-mount: the registry pill renders on two
   * surfaces (the pill component is mounted twice) and the Feedback
   * panel mounts and unmounts with its drawer tab, so a poller in
   * any of those would double-poll or die on tab switch. This
   * component is mounted once in Chat.svelte's signed-in branch -
   * inside the session gate (a mount in the !sessionLoaded arm
   * would unmount the moment the session loads and poll never) but
   * outside the chats/artifacts gate that scopes the pill surfaces,
   * so the poll survives every drawer tab switch.
   *
   * Gated on app.isAdmin: the liveness pill is admin-only info (the
   * Feedback tab itself is admin-gated), so a non-admin account
   * neither polls nor sees a slot. A failed read passes null into
   * the store - the honest-gray path, never a stale stamp.
   */
  import { app } from '$lib/state.svelte';
  import { deskLivenessWatch } from '$lib/desk-liveness.svelte';
  import { DESK_REFRESH_MS } from '$lib/ui/feedback';

  $effect(() => {
    const supabase = app.supabase;
    if (!supabase || !app.isAdmin) {
      deskLivenessWatch.reset();
      return;
    }
    deskLivenessWatch.start();
    let cancelled = false;
    const read = (): void => {
      void supabase.getFeedbackDeskLastSeen().then((stamp) => {
        if (cancelled) return;
        deskLivenessWatch.record(stamp);
      });
    };
    read();
    const timer = setInterval(read, DESK_REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  });
</script>
