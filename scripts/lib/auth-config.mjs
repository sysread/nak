// Pure builder for the Supabase auth-config PATCH payload. Isolated into its
// own module so it can be unit-tested without pulling in the wizard's
// top-level side effects (prompts, process.exit, etc.).

/**
 * Build a PATCH body for `/v1/projects/{ref}/config/auth`.
 *
 * Inputs:
 *   currentConfig       — current auth config GETted from the Management API.
 *                         Used to preserve `site_url` if already set and to
 *                         merge `uri_allow_list` entries.
 *   pagesUrl            — the deployed Pages URL for this fork, e.g.
 *                         "https://alice.github.io/nak/". Both the bare URL
 *                         and a wildcard variant are added to the allowlist.
 *   allowSignups        — true to allow public email sign-ups. When false,
 *                         only admin-seeded accounts can log in.
 *   requireConfirmation — true to require email confirmation on sign-up.
 *                         Only meaningful when allowSignups is true; ignored
 *                         otherwise because the wizard admin-creates users
 *                         with email_confirm=true anyway.
 */
export function buildAuthConfigPatch({
  currentConfig = {},
  pagesUrl,
  allowSignups,
  requireConfirmation,
}) {
  if (typeof pagesUrl !== 'string' || pagesUrl.length === 0) {
    throw new TypeError('pagesUrl is required');
  }

  const existingAllow = String(currentConfig.uri_allow_list || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const wanted = [pagesUrl, `${pagesUrl}*`];
  const merged = Array.from(new Set([...existingAllow, ...wanted]));

  // Preserve an existing site_url if the project already has one set —
  // users may have deliberately pointed it at a custom domain.
  const siteUrl = currentConfig.site_url || pagesUrl;

  const autoconfirm = !allowSignups || !requireConfirmation;

  return {
    site_url: siteUrl,
    uri_allow_list: merged.join(','),
    external_email_enabled: true,
    disable_signup: !allowSignups,
    mailer_autoconfirm: autoconfirm,
  };
}

// The Management API redacts write-only secret fields (SMTP password,
// provider secrets) from GET responses today, but the backup export
// should not depend on that staying true: an auth-config.json inside a
// backup archive is a leak waiting to happen. Drop fields whose NAME is
// credential-shaped (provider secrets, hook secrets, SMTP password, SMS
// tokens) while sparing same-keyword config like the password-change
// email template (mailer_subjects_password_changed_notification) or
// policy flags (refresh_token_rotation_enabled) - losing those from the
// export breaks the auth rebuild for no safety gain. Verified against
// the live API: upstream empties every secret-shaped field, so this
// currently drops nothing; it is a guard for a future API change.
const SECRET_FIELD_RE = /(^|_)(secret|secrets|pass|auth_token|api_key|access_key)$/;

function hasContent(value) {
  if (typeof value === 'string') return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (value !== null && typeof value === 'object') {
    return Object.keys(value).length > 0;
  }
  return false; // numbers/booleans (password_min_length etc.) are config, not credentials
}

/**
 * Split an auth-config GET response into a write-safe export shape.
 * Returns { clean, dropped } - `dropped` carries field NAMES only, for
 * the manifest; values of dropped fields are discarded, never returned.
 */
export function redactAuthConfig(config) {
  const dropped = [];
  const clean = {};
  for (const [key, value] of Object.entries(config)) {
    if (SECRET_FIELD_RE.test(key) && hasContent(value)) {
      dropped.push(key);
      continue;
    }
    clean[key] = value;
  }
  return { clean, dropped };
}
