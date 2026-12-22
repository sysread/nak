/**
 * Settings domain slice of the Supabase data layer: the
 * profiles.settings jsonb reads/writes (getSettings, updateSettings)
 * plus the app_config price-caps read the model pickers consult.
 *
 * Plain async functions taking the shared SupabaseClient as their
 * first argument - no class, no state - so each can be unit-tested
 * against a stubbed client without constructing SupabaseService. The
 * SupabaseService facade (../supabase.ts) delegates its settings
 * methods here one-for-one under the same names; UI code calls
 * `app.supabase.<method>()` and should not import this module
 * directly. The UserSettings shape and its coercers live in
 * ./types/settings.ts.
 *
 * The Venice edge-function proxy calls that used to share a banner
 * with these methods live in ./venice-proxy.ts - settings CRUD and
 * edge-function invocation are separate concerns.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { SupabaseError } from './error';
import { getSession } from './session';
import {
  coerceActiveSessions,
  coerceSettings,
  coerceSystemPrompt,
  USER_PROFILE_FIELD_MAX,
} from './types';
import type { UserSettings, SystemPrompt, ActiveSession } from './types';
import { coerceModelProfiles } from '../models';
import {
  coercePriceCaps,
  NO_PRICE_CAPS,
  type ModelPriceCaps,
} from '../models/price-caps';
import { isAccent, isColorMode, isUiStyle } from '../theme';
import { isLogLevel } from '../logger.svelte';
import { REQUEST_TIMEOUT_MS, withRequestTimeout } from '../request-timeout';

/**
 * Mirror of the facade's getSession: unwrap client.auth.getSession(),
 * throwing SupabaseError on failure. Private to this slice so the
 * settings reads/writes keep their exact error behavior without
 * reaching back into SupabaseService.
 */
export async function getSettings(client: SupabaseClient): Promise<UserSettings> {
  const session = await getSession(client);
  if (!session) throw new SupabaseError('Not authenticated.');
  const { data, error } = await client
    .from('profiles')
    .select('settings')
    .eq('user_id', session.user.id)
    .maybeSingle();
  if (error) throw new SupabaseError(error.message);
  return coerceSettings((data as { settings?: unknown } | null)?.settings);
}

/**
 * Read the project-global model price caps from app_config. Selects only
 * the cap columns - never venice_api_key - so the shared key stays off
 * the wire to the browser even though RLS would permit reading the whole
 * row. Returns NO_PRICE_CAPS on any error or an unseeded row so a fetch
 * failure degrades to "no cap" (the picker shows everything) rather than
 * throwing - the server is the real enforcement point regardless.
 */
export async function getPriceCaps(client: SupabaseClient): Promise<ModelPriceCaps> {
  const { data, error } = await client
    .from('app_config')
    .select('max_input_usd_per_m, max_output_usd_per_m, max_image_usd')
    .eq('id', true)
    .maybeSingle();
  if (error || !data) return NO_PRICE_CAPS;
  return coercePriceCaps(data);
}

/**
 * Is the signed-in account on the app_config.admin_user_ids
 * allowlist? Gates the Feedback drawer tab's visibility. The column
 * is authenticated-readable (app_config's one select policy), so this
 * read exposes nothing new; selects only admin_user_ids - never
 * venice_api_key - for the same reason getPriceCaps does. Returns
 * false on any error or missing session: the tab hiding is the safe
 * degradation, and the flag is UI ONLY - the /feedback route
 * re-checks the allowlist server-side per request, so a stale or
 * wrong value can never widen access.
 */
export async function getIsAdmin(client: SupabaseClient): Promise<boolean> {
  const session = await getSession(client);
  if (!session) return false;
  const { data, error } = await client
    .from('app_config')
    .select('admin_user_ids')
    .eq('id', true)
    .maybeSingle();
  if (error || !data) return false;
  const ids = (data as { admin_user_ids?: unknown } | null)?.admin_user_ids;
  return Array.isArray(ids) && ids.includes(session.user.id);
}

/**
 * Read the feedback desk's heartbeat (app_config.
 * feedback_desk_last_seen) for the Feedback drawer's liveness
 * indicator. The desk CLI's poll/ack/arm cycle stamps it; the panel
 * derives green/yellow/gray from its age. Selects only the stamp
 * column - never venice_api_key - for the same reason getPriceCaps
 * and getIsAdmin do. Returns null on any error or an unstamped row:
 * the read is advisory, and the indicator's honest-absence posture
 * renders null as "No desk watching" rather than showing a live-looking
 * state on uncertainty.
 */
export async function getFeedbackDeskLastSeen(
  client: SupabaseClient
): Promise<string | null> {
  const { data, error } = await client
    .from('app_config')
    .select('feedback_desk_last_seen')
    .eq('id', true)
    .maybeSingle();
  if (error || !data) return null;
  const stamp = (data as { feedback_desk_last_seen?: unknown } | null)
    ?.feedback_desk_last_seen;
  return typeof stamp === 'string' && stamp.length > 0 ? stamp : null;
}

/**
 * Read the project-global model_feature_rejections table: wire fields
 * (e.g. 'venice_parameters.disable_thinking') that a model's backend
 * rejects with strict validation, discovered and recorded at runtime
 * by the venice edge function. Keyed by model id. Settings -> Model
 * profiles uses this to disable controls the selected model can't
 * honor. Returns {} on any error - like getPriceCaps, the read is
 * advisory (the edge function strips rejected fields server-side
 * regardless), so a fetch failure degrades to "no controls disabled"
 * rather than throwing.
 */
export async function getModelFeatureRejections(
  client: SupabaseClient
): Promise<Readonly<Record<string, readonly string[]>>> {
  const { data, error } = await client
    .from('model_feature_rejections')
    .select('model_id, feature');
  if (error || !Array.isArray(data)) return {};
  const out: Record<string, string[]> = {};
  for (const row of data) {
    const r = row as { model_id?: unknown; feature?: unknown };
    if (typeof r.model_id !== 'string' || typeof r.feature !== 'string') continue;
    (out[r.model_id] ??= []).push(r.feature);
  }
  return out;
}

/**
 * Merge a partial settings patch into the profiles.settings jsonb.
 *
 * Atomic via the `merge_profile_settings` RPC: this builds a validated
 * `set` object (the top-level keys to write) plus a `remove` list (keys
 * to drop) and the database applies both in one UPDATE against the live
 * row. The earlier read-then-write shape (fetch the whole blob, merge a
 * key in JS, write it back) lost a field whenever two writes overlapped
 * - both read the pre-write blob, so the second clobbered the first.
 * That bit single-tab too: flipping two adjacent toggles in quick
 * succession, or a fire-and-forget theme write racing a toggle, dropped
 * one of the changes intermittently. The merge happening server-side in
 * a single statement removes that window. See `merge_profile_settings`
 * in supabase/schema.sql.
 *
 * The scrub below is unchanged: only known keys pass, each validated.
 * A `patch[field] === undefined` (or an empty profile string) deletes
 * the field; a present-but-invalid value is silently ignored so it
 * neither writes garbage nor clears the existing value.
 */
export async function updateSettings(
  client: SupabaseClient,
  patch: Partial<UserSettings>
): Promise<UserSettings> {
  const session = await getSession(client);
  if (!session) throw new SupabaseError('Not authenticated.');
  // toSet: top-level keys to write (shallow-merged server-side).
  // toRemove: keys to delete. A key lands in exactly one of the two,
  // or neither when its patch value fails validation.
  const toSet: Record<string, unknown> = {};
  const toRemove: string[] = [];
  if ('modelProfiles' in patch) {
    // Re-run the coercer so a sloppy caller can't persist a malformed
    // profile or a broken default invariant; an all-empty result
    // clears the key entirely (read-side substitutes the seed).
    const cleaned = coerceModelProfiles(patch.modelProfiles);
    if (cleaned) toSet.modelProfiles = cleaned;
    else toRemove.push('modelProfiles');
    // Clear the pre-profile keys in the same merge so a blob written
    // before profiles existed doesn't keep ghosting the retired tier
    // system alongside the profiles that replaced it.
    toRemove.push(
      'defaultModel',
      'tierModels',
      'defaultReasoningEffort',
      'defaultVerbosity'
    );
  }
  if ('imageModel' in patch) {
    // A non-empty string sets the override; undefined / empty clears it
    // so the server falls back to VENICE_DEFAULT_IMAGE_MODEL.
    if (typeof patch.imageModel === 'string' && patch.imageModel.length > 0) {
      toSet.imageModel = patch.imageModel;
    } else {
      toRemove.push('imageModel');
    }
  }
  if ('editImageModel' in patch) {
    // Same contract as imageModel: non-empty string sets the override;
    // undefined / empty clears it so the server falls back to
    // DEFAULT_EDIT_IMAGE_MODEL.
    if (
      typeof patch.editImageModel === 'string' &&
      patch.editImageModel.length > 0
    ) {
      toSet.editImageModel = patch.editImageModel;
    } else {
      toRemove.push('editImageModel');
    }
  }
  if ('speechVoiceUri' in patch) {
    // Same contract as imageModel: a non-empty string sets the OS
    // voice; undefined / empty clears it so the engine falls back to
    // its default voice at speak time.
    if (
      typeof patch.speechVoiceUri === 'string' &&
      patch.speechVoiceUri.length > 0
    ) {
      toSet.speechVoiceUri = patch.speechVoiceUri;
    } else {
      toRemove.push('speechVoiceUri');
    }
  }
  if ('activeSessions' in patch) {
    if (patch.activeSessions === undefined) {
      toRemove.push('activeSessions');
    } else {
      // Re-run the coercer so a sloppy caller can't persist a
      // malformed map; an empty result clears the key entirely.
      const cleaned = coerceActiveSessions(patch.activeSessions);
      if (cleaned) toSet.activeSessions = cleaned;
      else toRemove.push('activeSessions');
    }
    // The shopping trip lives in the session map now; clear the
    // legacy key in the same merge so a profile written before the
    // migration doesn't keep ghosting it alongside the map.
    toRemove.push('groceryShoppingStartedAt');
  }
  if ('colorMode' in patch) {
    if (patch.colorMode === undefined) toRemove.push('colorMode');
    else if (isColorMode(patch.colorMode)) toSet.colorMode = patch.colorMode;
  }
  if ('accent' in patch) {
    if (patch.accent === undefined) toRemove.push('accent');
    else if (isAccent(patch.accent)) toSet.accent = patch.accent;
  }
  if ('uiStyle' in patch) {
    if (patch.uiStyle === undefined) toRemove.push('uiStyle');
    else if (isUiStyle(patch.uiStyle)) toSet.uiStyle = patch.uiStyle;
  }
  if ('systemPrompts' in patch) {
    if (patch.systemPrompts === undefined) toRemove.push('systemPrompts');
    else if (Array.isArray(patch.systemPrompts)) {
      // Run each prompt through the coercer so the stored shape is
      // always well-formed, regardless of caller sloppiness.
      const cleaned = patch.systemPrompts
        .map((p) => coerceSystemPrompt(p))
        .filter((p): p is SystemPrompt => p !== null);
      toSet.systemPrompts = cleaned;
    }
  }
  if ('defaultLogLevel' in patch) {
    if (patch.defaultLogLevel === undefined) toRemove.push('defaultLogLevel');
    else if (isLogLevel(patch.defaultLogLevel)) {
      toSet.defaultLogLevel = patch.defaultLogLevel;
    }
  }
  if ('emphasisMarkdown' in patch) {
    if (patch.emphasisMarkdown === undefined) toRemove.push('emphasisMarkdown');
    else if (typeof patch.emphasisMarkdown === 'boolean') {
      toSet.emphasisMarkdown = patch.emphasisMarkdown;
    }
  }
  if ('clearWritingEnabled' in patch) {
    if (patch.clearWritingEnabled === undefined) toRemove.push('clearWritingEnabled');
    else if (typeof patch.clearWritingEnabled === 'boolean') {
      toSet.clearWritingEnabled = patch.clearWritingEnabled;
    }
  }
  if ('intuitionEnabled' in patch) {
    if (patch.intuitionEnabled === undefined) {
      toRemove.push('intuitionEnabled');
    } else if (typeof patch.intuitionEnabled === 'boolean') {
      toSet.intuitionEnabled = patch.intuitionEnabled;
    }
  }
  if ('notifyOnComplete' in patch) {
    if (patch.notifyOnComplete === undefined) toRemove.push('notifyOnComplete');
    else if (typeof patch.notifyOnComplete === 'boolean') {
      toSet.notifyOnComplete = patch.notifyOnComplete;
    }
  }
  if ('wikiAutomaticEnabled' in patch) {
    if (patch.wikiAutomaticEnabled === undefined) {
      toRemove.push('wikiAutomaticEnabled');
    } else if (typeof patch.wikiAutomaticEnabled === 'boolean') {
      toSet.wikiAutomaticEnabled = patch.wikiAutomaticEnabled;
    }
  }
  if ('intentsEnabled' in patch) {
    if (patch.intentsEnabled === undefined) {
      toRemove.push('intentsEnabled');
    } else if (typeof patch.intentsEnabled === 'boolean') {
      toSet.intentsEnabled = patch.intentsEnabled;
    }
  }
  if ('rulesEnabled' in patch) {
    if (patch.rulesEnabled === undefined) {
      toRemove.push('rulesEnabled');
    } else if (typeof patch.rulesEnabled === 'boolean') {
      toSet.rulesEnabled = patch.rulesEnabled;
    }
  }
  if ('wikiRecordExtractionEnabled' in patch) {
    if (patch.wikiRecordExtractionEnabled === undefined) {
      toRemove.push('wikiRecordExtractionEnabled');
    } else if (typeof patch.wikiRecordExtractionEnabled === 'boolean') {
      toSet.wikiRecordExtractionEnabled = patch.wikiRecordExtractionEnabled;
    }
  }
  if ('wikiLibrarianEnabled' in patch) {
    if (patch.wikiLibrarianEnabled === undefined) {
      toRemove.push('wikiLibrarianEnabled');
    } else if (typeof patch.wikiLibrarianEnabled === 'boolean') {
      toSet.wikiLibrarianEnabled = patch.wikiLibrarianEnabled;
    }
  }
  if ('memoryLibrarianEnabled' in patch) {
    if (patch.memoryLibrarianEnabled === undefined) {
      toRemove.push('memoryLibrarianEnabled');
    } else if (typeof patch.memoryLibrarianEnabled === 'boolean') {
      toSet.memoryLibrarianEnabled = patch.memoryLibrarianEnabled;
    }
  }
  if ('displayTimezone' in patch) {
    if (patch.displayTimezone === undefined) toRemove.push('displayTimezone');
    else if (
      typeof patch.displayTimezone === 'string' &&
      patch.displayTimezone.length > 0 &&
      patch.displayTimezone.length < 128
    ) {
      toSet.displayTimezone = patch.displayTimezone;
    }
    // Clear the legacy key in the same merge so a profile written
    // before the rename doesn't keep ghosting the old value
    // alongside the canonical one.
    toRemove.push('journalTimezone');
  }
  // Profile strings: an empty string from the patch means "clear
  // it" (the user blanked the input and hit save), so we delete
  // the key rather than persist `''`. coerceSettings drops empty
  // strings on read too, but persisting the absence keeps the
  // stored blob compact.
  if ('userName' in patch) {
    if (
      patch.userName === undefined ||
      (typeof patch.userName === 'string' && patch.userName.length === 0)
    ) {
      toRemove.push('userName');
    } else if (
      typeof patch.userName === 'string' &&
      patch.userName.length <= USER_PROFILE_FIELD_MAX
    ) {
      toSet.userName = patch.userName;
    }
  }
  if ('userLocation' in patch) {
    if (
      patch.userLocation === undefined ||
      (typeof patch.userLocation === 'string' && patch.userLocation.length === 0)
    ) {
      toRemove.push('userLocation');
    } else if (
      typeof patch.userLocation === 'string' &&
      patch.userLocation.length <= USER_PROFILE_FIELD_MAX
    ) {
      toSet.userLocation = patch.userLocation;
    }
  }
  const { data, error } = await client.rpc('merge_profile_settings', {
    p_set: toSet,
    p_remove: toRemove,
  });
  if (error) throw new SupabaseError(error.message);
  // The RPC returns the post-merge blob; coerce it so callers adopt the
  // canonical shape (e.g. an all-empty tierModels collapsing to absence)
  // exactly as a fresh getSettings would have.
  return coerceSettings(data);
}

/**
 * Read-modify-write the activeSessions map (shopping trip, cooking
 * sessions). `mutate` receives the CURRENT map from a fresh read and
 * returns the next map. The fresh read is load-bearing: the whole
 * map is one settings key, so writing a copy read earlier would
 * clobber a session another surface (the other tab, the other
 * feature's screen) added in between - the same lost-update window
 * that pushed updateSettings onto the merge RPC. Every caller goes
 * through this helper; nobody composes the map from a stale read.
 *
 * Mutations also SERIALIZE per client (the chain below). The merge
 * RPC is atomic per top-level settings key, but `activeSessions` is
 * one such key, so two overlapping cycles still converge
 * last-write-wins within the map - both fresh reads precede both
 * writes when taps land faster than the round trips. Chaining each
 * client's mutations makes "the mutate closure sees every earlier
 * write" hold under rapid taps; a rejected mutation rejects only its
 * own caller while the chain advances for the next enqueued one.
 * Read and write are each bounded by the shared request timeout
 * (`opts.timeoutMs` to inject a shorter bound in tests) - a
 * never-settling request would otherwise stall the chain and every
 * future session-map write behind it.
 *
 * Returns the post-write settings so the caller can re-derive its
 * local state from what actually landed (a failed write rolls the
 * caller's UI back by reading this).
 */
const sessionWriteChains = new WeakMap<SupabaseClient, Promise<unknown>>();

export async function updateActiveSessions(
  client: SupabaseClient,
  mutate: (sessions: Record<string, ActiveSession>) => Record<string, ActiveSession>,
  opts?: { timeoutMs?: number }
): Promise<UserSettings> {
  const bound = opts?.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const tail = sessionWriteChains.get(client) ?? Promise.resolve();
  const run = tail
    .catch(() => {
      // The prior mutation's rejection is its own caller's to handle;
      // the next enqueued mutation still reads fresh state and runs.
    })
    .then(() => runSessionMapMutation(client, mutate, bound));
  sessionWriteChains.set(client, run);
  return run;
}

async function runSessionMapMutation(
  client: SupabaseClient,
  mutate: (sessions: Record<string, ActiveSession>) => Record<string, ActiveSession>,
  bound: number
): Promise<UserSettings> {
  const current = await withRequestTimeout(getSettings(client), bound);
  return withRequestTimeout(
    updateSettings(client, { activeSessions: mutate(current.activeSessions ?? {}) }),
    bound
  );
}
