/**
 * Settings-domain types and their coercer: the per-user `profiles.settings`
 * shape (`UserSettings`), the named-system-prompt shape, and
 * `coerceSettings`, which scrubs the raw jsonb blob from Supabase into a
 * well-typed `UserSettings` (dropping unknown / malformed fields silently
 * so a bad value written by an older build can't break the app). The
 * coercer rides with the type because it IS the settings boundary - the
 * one place the wire shape is validated. Re-exported through
 * `../../supabase.ts` so consumers keep importing from `$lib/supabase`.
 */
import { coerceModelProfiles, type ModelProfile } from '../../models';
import { isBlockedModelId } from '../../models/blocked-models';
import { isAccent, isColorMode, isUiStyle, type Accent, type ColorMode, type UiStyle } from '../../theme';
import { isLogLevel, type LogLevel } from '../../logger.svelte';

// --- appended verbatim from the original supabase.ts type block ---
/**
 * Length ceiling applied to free-form user-profile string fields
 * (`userName`, `userLocation`) at the coercer + updater boundary.
 * Defensive cap so a corrupt blob can't balloon the per-turn
 * system prompt. 200 characters is generous enough for a
 * descriptive entry ("Brooklyn, NY - born in Lagos, partial to
 * Pacific timezones") without being a foothold for prompt-stuffing.
 */
export const USER_PROFILE_FIELD_MAX = 200;

/**
 * Length ceiling for the stored read-aloud voice URI
 * (`speechVoiceUri`) - see ui/speech.ts, which owns the feature.
 * Same defensive posture as USER_PROFILE_FIELD_MAX: a corrupt blob
 * can't balloon the settings JSONB.
 */
export const SPEECH_VOICE_URI_MAX = 200;

/**
 * A named system prompt. `enabledByDefault` is the "ride along on every new
 * conversation" flag; per-thread enablement lives in component state (it
 * isn't persisted — see the note on Chat.svelte). Ids are client-generated
 * UUIDs so new prompts can be created offline and referenced immediately.
 */
export interface SystemPrompt {
  id: string;
  name: string;
  body: string;
  enabledByDefault: boolean;
}

/**
 * Per-user preferences persisted on `profiles.settings` (jsonb). Keeps
 * prefs that should follow the account across browsers — the local
 * Supabase config (URL + publishable key) stays per-device by design.
 */
export interface UserSettings {
  /**
   * The user's named model profiles, in display order. Each profile is
   * a named Venice model + default reasoning + default verbosity with a
   * capability snapshot, and exactly one carries `isDefault` (enforced
   * by the coercer). Absent means the user has never edited profiles -
   * the app substitutes `seedModelProfiles()` in memory without writing
   * it back, so a brand-new account still has a working "Default"
   * profile. See ModelProfile in ../../models.
   */
  modelProfiles?: ModelProfile[];
  /**
   * Venice text-to-image model the image tool uses, e.g.
   * 'venice-sd35'. Absent means fall back to VENICE_DEFAULT_IMAGE_MODEL.
   * Unlike tierModels this is a bare model id, not a capability snapshot:
   * the only consumer is the server-side image tool, which reads
   * it from profiles.settings at generation time and needs nothing but
   * the id (image generation has no synchronous client-side resolution
   * path the way chat does). See VENICE_DEFAULT_IMAGE_MODEL in ../models.
   */
  imageModel?: string;
  /**
   * Venice image-EDIT model the image tool (op=edit) uses, e.g.
   * 'firered-image-edit'. Absent means fall back to
   * DEFAULT_EDIT_IMAGE_MODEL. Same shape and consumer pattern as
   * imageModel above: a bare id read server-side by the image tool (op=edit)
   * at edit time. The catalog slice is `?type=inpaint` (see
   * edit-image-catalog.ts).
   */
  editImageModel?: string;
  /**
   * The user's live one-at-a-time activities, keyed by session kind:
   * the grocery shopping trip (`shopping`) and any in-progress
   * recipe cooking sessions (`cooking:<recipe id>`, several may be
   * open at once - a main and a side). Expiry is READ-side only:
   * entries past their policy (see isSessionKeyActive in
   * ../../ui/active-sessions) simply read as inactive, and the next
   * write through updateActiveSessions prunes them. The map is one
   * settings key, so each write replaces the whole map - mutators
   * must go through the read-modify-write helper (updateActiveSessions),
   * never patch a copy read earlier.
   */
  activeSessions?: Record<string, ActiveSession>;
  colorMode?: ColorMode;
  accent?: Accent;
  /** UI shape style: rounded 'soft' (default when absent) or square 'terminal'. */
  uiStyle?: UiStyle;
  /** Library of named system prompts the user can toggle per-thread. */
  systemPrompts?: SystemPrompt[];
  /**
   * Minimum level the Logs drawer should show by default. Absent
   * means "show everything" (the lowest tier, `debug`) — falling back
   * to DEFAULT_LOG_LEVEL in state.svelte.ts. The drawer seeds its own
   * filter from this value at open time; within-session overrides via
   * the drawer's dropdown are not persisted.
   */
  defaultLogLevel?: LogLevel;
  /**
   * Opt-in: ask the model to sprinkle light Markdown emphasis (bold
   * on terms, italics on phrases) through its replies so the user
   * can skim the save-points. Chat-loop appends a short instruction
   * block to the per-turn system-prompt appendix when this is true.
   * Absent / false leaves the prompt untouched. Named after the
   * "bionic reading" visual style the feature is modelled on, even
   * though this is semantic emphasis rather than mechanical prefix
   * bolding.
   */
  emphasisMarkdown?: boolean;

  /**
   * Opt-in: the B8 clarity stage. When on, the chat turn's terminal
   * reply is scored for writing clarity by a decision model, and a
   * reply scoring poorly gets an automatic rewrite posted as a second
   * message (the original stays). Also adds a positive clarity block
   * to the chat + wiki system prompts. Off by default - the rewrite
   * quality must earn the toggle.
   */
  clearWritingEnabled?: boolean;

  /**
   * Intuition: when true, the server-side pregame pipeline (perception,
   * drives, synthesis) runs ahead of each completion and injects its
   * `<think>` monologue. Default-on - the feature shipped always-on,
   * so this is an opt-out. When false, the browser omits the intuition
   * model ids on the send; the server's no-model-id feature gate skips
   * the pipeline, the cached-payload splice, and the fallback pulse.
   */
  intuitionEnabled?: boolean;
  /**
   * Opt-in: when a chat completion finishes in a thread the user isn't
   * currently viewing, surface it via an OS notification (if the tab is
   * hidden and permission was granted) or an in-app unread dot on the
   * sidebar row. Default off because enabling it triggers the browser's
   * permission prompt - the user has to ask for the feature explicitly.
   */
  notifyOnComplete?: boolean;
  /**
   * IANA timezone the model sees when reasoning about "what time is
   * it for the user" in the per-turn metadata system message, and
   * the zone the wiki worker uses to bucket day-eligible threads.
   * "America/New_York", "Europe/London", etc. Seeded on first
   * Settings visit from
   * `Intl.DateTimeFormat().resolvedOptions().timeZone`; the user
   * overrides from Settings -> AI -> About you. Absent means "fall
   * back to the browser's current zone at read time"; callers must
   * handle `undefined` rather than assume a server default so a
   * user roaming across time zones never silently lands entries on
   * the wrong day.
   */
  displayTimezone?: string;
  /**
   * User wiki feature: when true, the background wiki agent processes
   * settled threads (one calendar day after the newest message in the
   * user's tz) and updates / creates encyclopedic articles about
   * topics the conversation surfaced. Default-on semantics: absent
   * means on; only present when the user has explicitly disabled.
   * False stops the manager from starting the worker at unlock and
   * stops it mid-session when flipped. Manual edits and the
   * per-article "ask agent to update" button are unaffected by this
   * flag.
   */
  wikiAutomaticEnabled?: boolean;
  /**
   * Intents: when true, the background intent pipeline forms and pursues
   * standing growth intentions about the user (the minting sweep,
   * efficacy evaluation, and the "Working intentions" system-prompt
   * block). Default OFF - the one self-developing feature that stays
   * opt-in until its honest-loop backtest clears its bar. Absent or
   * false means the whole pipeline is inert: no minting, no injection,
   * no evaluation.
   */
  intentsEnabled?: boolean;
  /**
   * Rules: when true, the priming stage embeds each chat message and
   * fires the user's matching rules - injecting a system-role block
   * before the reply and publishing the fired set to the rules
   * diagnostic pill. Default ON (absent means on, the D9 polarity -
   * server-side readers use `!== false`, never `=== true`, so every
   * existing profile without the key keeps firing). Gates the fire
   * injection and the pill only: the rules combination tool and the
   * Rules panel stay available for capture and editing either way.
   */
  rulesEnabled?: boolean;
  /**
   * Wiki record extraction: when true, a background agent scans settled
   * conversations and creates dated records on the user's existing wiki
   * articles. Independent of `wikiAutomaticEnabled` - extraction can be
   * off while article maintenance stays on. Manual record add/edit is
   * unaffected by this flag. Default-on like the other wiki toggles.
   */
  wikiRecordExtractionEnabled?: boolean;
  /**
   * Wiki librarian: when true, a separate background agent runs every
   * ~12 hours, reads the full wiki, and consolidates duplicates +
   * fact-checks against conversation history. Independent of
   * `wikiAutomaticEnabled` so the user can disable per-conversation
   * autonomy while still getting periodic reorganisation, or vice
   * versa. Default-on like the other wiki toggle.
   */
  wikiLibrarianEnabled?: boolean;
  /**
   * Memory librarian: when true, the deep-sleep and rem background
   * agents run on their staggered cadences (deep-sleep ~3h, rem
   * ~12h), consolidating
   * cross-thread duplicate memories and populating the relations
   * graph. Independent of the wiki librarian; default-on like the
   * other librarian toggles. Both sweeps run server-side; see
   * supabase/functions/venice/agents/{rem,deep_sleep}.ts.
   */
  memoryLibrarianEnabled?: boolean;
  /**
   * URI of the OS voice (SpeechSynthesisVoice.voiceURI) the read-aloud
   * button uses for assistant replies. Absent means "browser default".
   * A value that doesn't resolve on the current device (picked on
   * another machine, or the OS dropped it) reads as browser default at
   * speak time via pickVoice in ui/speech.ts - the picker surfaces the
   * mismatch with a placeholder option rather than silently dropping
   * it. Validated by coerceSettings (non-empty string, length-capped
   * by SPEECH_VOICE_URI_MAX); the voice list itself is per-device.
   */
  speechVoiceUri?: string;
  /**
   * Free-form display name the user wants the model to address them
   * by. Optional - absent / empty string means "no name supplied,
   * the model has nothing to reach for." When present, chat-loop
   * folds it into the per-turn system-prompt appendix as a short
   * "User profile" block so every reply this turn sees the name. No
   * format imposed: a first name, a nickname, "they/them" pronouns,
   * a self-description, all valid. Capped at USER_PROFILE_FIELD_MAX
   * to keep a corrupt blob from ballooning the prompt.
   */
  userName?: string;
  /**
   * Free-form location the user wants the model to know about -
   * city, region, country, "rural Vermont", "currently roaming in
   * Asia", whatever they want to share. Same opt-in semantics and
   * length cap as userName. Used so weather/timezone/cultural-
   * context questions land grounded rather than the model guessing
   * or asking back. Not derived from IP or geolocation - we never
   * try to detect this; the user supplies it explicitly in
   * Settings or leaves it blank.
   */
  userLocation?: string;
}

/**
 * One entry in `UserSettings.activeSessions`. `startedAt` is the ISO
 * timestamp the session began (the shopping trip's In-cart split
 * keys on it); `used` carries the cooking session's marked-used
 * ingredient rows as `<row ordinal>:<normalized name>` keys (see
 * `usedIngredientKey` in `ui/active-sessions.ts`), always empty for
 * the shopping trip.
 */
export interface ActiveSession {
  startedAt: string;
  used: string[];
}

/** Session-map key of the (single) grocery shopping trip. */
export const SHOPPING_SESSION_KEY = 'shopping';

/** Session-map key of a recipe's cooking session. */
export function cookingSessionKey(recipeId: string): string {
  return `cooking:${recipeId}`;
}

/** Whether a session-map key is a cooking session (vs the shopping trip). */
export function isCookingSessionKey(key: string): boolean {
  return key.startsWith('cooking:');
}

/**
 * Cap on the used-row list of one cooking session. Recipes are
 * capped well below this; the ceiling exists so a corrupt blob can't
 * balloon the settings blob. USER_PROFILE_FIELD_MAX bounds each key.
 */
const ACTIVE_SESSION_USED_MAX = 128;

/**
 * Scrub the raw activeSessions map into a well-typed one, dropping
 * malformed entries silently like every other settings field.
 */
export function coerceActiveSessions(
  raw: unknown
): Record<string, ActiveSession> | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const out: Record<string, ActiveSession> = {};
  for (const [key, value] of Object.entries(r)) {
    if (key.length === 0 || typeof value !== 'object' || value === null) continue;
    const v = value as Record<string, unknown>;
    if (typeof v.startedAt !== 'string' || Number.isNaN(Date.parse(v.startedAt))) {
      continue;
    }
    const used = Array.isArray(v.used)
      ? v.used
          .filter(
            (n): n is string =>
              typeof n === 'string' && n.length > 0 && n.length <= USER_PROFILE_FIELD_MAX
            )
          .slice(0, ACTIVE_SESSION_USED_MAX)
      : [];
    out[key] = { startedAt: v.startedAt, used };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function coerceSystemPrompt(raw: unknown): SystemPrompt | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' && r.id.length > 0 ? r.id : null;
  const name = typeof r.name === 'string' ? r.name : null;
  const body = typeof r.body === 'string' ? r.body : null;
  const enabledByDefault = r.enabledByDefault === true;
  if (id === null || name === null || body === null) return null;
  return { id, name, body, enabledByDefault };
}

/**
 * Scrub an unknown jsonb blob from Supabase into a well-typed UserSettings.
 * Drops unknown / malformed fields silently so a bad value written by an
 * older build can't break the app.
 */
export function coerceSettings(raw: unknown): UserSettings {
  if (typeof raw !== 'object' || raw === null) return {};
  const r = raw as Record<string, unknown>;
  const out: UserSettings = {};
  // Legacy pre-profile keys (defaultModel, tierModels,
  // defaultReasoningEffort, defaultVerbosity) may still sit in older
  // blobs; they are dropped here like any other unknown key and cleaned
  // out of the stored blob on the next modelProfiles write.
  const modelProfiles = coerceModelProfiles(r.modelProfiles);
  if (modelProfiles) out.modelProfiles = modelProfiles;
  // Blocked-model policy (src/lib/models/blocked-models.ts): a stored
  // Grok id reads as absent, so the override stops applying and the
  // edge falls back to the default. The stale key sits inert in the
  // blob until some future settings write reshapes it.
  if (
    typeof r.imageModel === 'string' &&
    r.imageModel.length > 0 &&
    !isBlockedModelId(r.imageModel)
  ) {
    out.imageModel = r.imageModel;
  }
  if (
    typeof r.editImageModel === 'string' &&
    r.editImageModel.length > 0 &&
    !isBlockedModelId(r.editImageModel)
  ) {
    out.editImageModel = r.editImageModel;
  }
  // activeSessions is the canonical session-map key. A legacy
  // `groceryShoppingStartedAt` (pre-map blob) seeds the shopping
  // entry on first read so an in-flight trip survives the upgrade;
  // the next activeSessions write clears the legacy key (same
  // read-side-migration pattern as journalTimezone below).
  const activeSessions = coerceActiveSessions(r.activeSessions);
  const legacyTripAt =
    typeof r.groceryShoppingStartedAt === 'string' &&
    !Number.isNaN(Date.parse(r.groceryShoppingStartedAt))
      ? r.groceryShoppingStartedAt
      : undefined;
  if (legacyTripAt && !(activeSessions && SHOPPING_SESSION_KEY in activeSessions)) {
    out.activeSessions = {
      ...(activeSessions ?? {}),
      [SHOPPING_SESSION_KEY]: { startedAt: legacyTripAt, used: [] },
    };
  } else if (activeSessions) {
    out.activeSessions = activeSessions;
  }
  if (isColorMode(r.colorMode)) out.colorMode = r.colorMode;
  if (isAccent(r.accent)) out.accent = r.accent;
  if (isUiStyle(r.uiStyle)) out.uiStyle = r.uiStyle;
  if (Array.isArray(r.systemPrompts)) {
    const prompts: SystemPrompt[] = [];
    for (const item of r.systemPrompts) {
      const p = coerceSystemPrompt(item);
      if (p) prompts.push(p);
    }
    if (prompts.length > 0) out.systemPrompts = prompts;
  }
  if (isLogLevel(r.defaultLogLevel)) out.defaultLogLevel = r.defaultLogLevel;
  if (typeof r.emphasisMarkdown === 'boolean') {
    out.emphasisMarkdown = r.emphasisMarkdown;
  }
  if (typeof r.clearWritingEnabled === 'boolean') {
    out.clearWritingEnabled = r.clearWritingEnabled;
  }
  if (typeof r.intuitionEnabled === 'boolean') {
    out.intuitionEnabled = r.intuitionEnabled;
  }
  if (typeof r.notifyOnComplete === 'boolean') {
    out.notifyOnComplete = r.notifyOnComplete;
  }
  if (typeof r.wikiRecordExtractionEnabled === 'boolean') {
    out.wikiRecordExtractionEnabled = r.wikiRecordExtractionEnabled;
  }
  if (typeof r.wikiAutomaticEnabled === 'boolean') {
    out.wikiAutomaticEnabled = r.wikiAutomaticEnabled;
  }
  if (typeof r.intentsEnabled === 'boolean') {
    out.intentsEnabled = r.intentsEnabled;
  }
  if (typeof r.rulesEnabled === 'boolean') {
    out.rulesEnabled = r.rulesEnabled;
  }
  if (typeof r.wikiLibrarianEnabled === 'boolean') {
    out.wikiLibrarianEnabled = r.wikiLibrarianEnabled;
  }
  if (typeof r.memoryLibrarianEnabled === 'boolean') {
    out.memoryLibrarianEnabled = r.memoryLibrarianEnabled;
  }
  // displayTimezone is the canonical key. We also read the legacy
  // `journalTimezone` key so a profile written before the rename
  // lands keeps its setting on first read; the next updateSettings
  // call writes the new key and the legacy one falls out of the
  // blob naturally because nothing writes it any more.
  const tzCandidate =
    typeof r.displayTimezone === 'string' && r.displayTimezone.length > 0
      ? r.displayTimezone
      : typeof r.journalTimezone === 'string' && r.journalTimezone.length > 0
        ? r.journalTimezone
        : null;
  if (tzCandidate !== null && tzCandidate.length < 128) {
    // Character set loose on purpose - IANA zones are
    // `Continent/City` plus aliases, and we don't want to re-implement
    // the zone list client-side. The 128-char ceiling is a defensive
    // cap so a malformed blob can't balloon.
    out.displayTimezone = tzCandidate;
  }
  // Read-aloud voice URI: a non-empty string sets the OS voice;
  // anything else (empty, over-long, mistyped) reads as absent and
  // the engine falls back to its default voice.
  if (
    typeof r.speechVoiceUri === 'string' &&
    r.speechVoiceUri.length > 0 &&
    r.speechVoiceUri.length <= SPEECH_VOICE_URI_MAX
  ) {
    out.speechVoiceUri = r.speechVoiceUri;
  }
  // userName / userLocation: free-form opt-in profile strings. Empty
  // string is treated as absent so the prompt builder doesn't have to
  // distinguish "user typed nothing" from "field never set" - either
  // way the appendix block stays out. Length-capped to keep a corrupt
  // blob from ballooning the per-turn prompt.
  if (
    typeof r.userName === 'string' &&
    r.userName.length > 0 &&
    r.userName.length <= USER_PROFILE_FIELD_MAX
  ) {
    out.userName = r.userName;
  }
  if (
    typeof r.userLocation === 'string' &&
    r.userLocation.length > 0 &&
    r.userLocation.length <= USER_PROFILE_FIELD_MAX
  ) {
    out.userLocation = r.userLocation;
  }
  return out;
}

