// Pure helpers for the restore script's vault-seed step. The pg_cron
// fleet's dispatch functions in supabase/schema.sql read exactly two
// vault secrets by name at POST time; the vault schema is
// extension-owned, so pg_dump never carries its rows and every restore
// starts with an empty vault. Isolated into its own module so it can be
// unit-tested without pulling in the restore script's top-level side
// effects (same pattern as auth-config.mjs).

/**
 * The secret inventory: names and purposes only. Values are collected
 * by the restore script muted (no echo) or from env, and are never
 * printed, logged, or written anywhere.
 */
export const VAULT_SECRETS = [
  {
    name: 'project_url',
    description: 'nak: edge-function base URL for cron dispatch',
    purpose: 'edge-function base URL the pg_cron dispatchers POST to',
    // Inside the local docker network the gateway is kong, not
    // localhost; pg_net runs inside the database container.
    localDefault: 'http://kong:8000',
  },
  {
    name: 'service_role_key',
    description: 'nak: service secret key for cron->function auth',
    purpose: 'service secret key sent as the cron POST bearer token',
    // The hosted gateway resolves the modern sb_secret_ key; the local
    // gateway rejects it and needs the legacy JWT from `supabase status`.
  },
];

/** Presence check: which of the fleet's secret names exist in the vault. */
export function vaultSecretsPresentSql() {
  return (
    `select name from vault.secrets where name in ` +
    `('${VAULT_SECRETS.map((s) => s.name).join("', '")}') order by name;`
  );
}

/**
 * Create-or-update SQL for both secrets, same shape as seedCronSecrets
 * in setup-supabase.mjs. Idempotent: updates the secret in place when
 * the name already exists. Values are single-quote-escaped so the
 * generated SQL stays a string literal; the caller is responsible for
 * delivering this text without echoing it.
 */
export function seedVaultSecretsSql(values) {
  const esc = (v) => String(v).replace(/'/g, "''");
  const blocks = VAULT_SECRETS.map(({ name, description }) => {
    const value = esc(values[name]);
    return [
      `  select id into v_id from vault.secrets where name = '${name}';`,
      `  if v_id is null then`,
      `    perform vault.create_secret('${value}', '${name}', '${description}');`,
      `  else`,
      `    perform vault.update_secret(v_id, '${value}', '${name}');`,
      `  end if;`,
    ].join('\n');
  });
  return `do $$
declare v_id uuid;
begin
${blocks.join('\n\n')}
end $$;`;
}

/**
 * Normalize a presence-check result to a Set of names. psql -tA prints
 * one name per line; the Management API returns an array of row objects.
 */
export function parseSecretNames(result) {
  if (Array.isArray(result.stdout)) {
    return new Set(
      result.stdout
        .map((row) => (typeof row === 'object' && row !== null ? row.name : String(row)))
        .filter(Boolean)
    );
  }
  return new Set(String(result.stdout).split('\n').map((l) => l.trim()).filter(Boolean));
}

/**
 * Verify-seed parse: rows whose decrypted length is a positive number,
 * meaning the secret exists AND decrypts. psql -tA prints "name|len"
 * per line; the Management API returns row objects. Never returns
 * values - only the names whose lengths checked out.
 */
export function parseVerifiedNames(result) {
  const rows = Array.isArray(result.stdout)
    ? result.stdout
    : String(result.stdout).split('\n').filter(Boolean).map((l) => {
        const [name, len] = l.split('|');
        return { name, len };
      });
  return rows
    .filter((r) => r?.name && Number(r.len) > 0)
    .map((r) => r.name);
}

/** Decryptability check for the names the seed just wrote. */
export function verifySecretsSql() {
  return (
    `select name, length(decrypted_secret) as len from vault.decrypted_secrets ` +
    `where name in ('${VAULT_SECRETS.map((s) => s.name).join("', '")}') order by name;`
  );
}
