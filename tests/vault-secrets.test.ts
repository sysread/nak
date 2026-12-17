import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
// @ts-expect-error — .mjs has no declarations, test behavior only
import { VAULT_SECRETS, vaultSecretsPresentSql, seedVaultSecretsSql, parseSecretNames, parseVerifiedNames, verifySecretsSql } from '../scripts/lib/vault-secrets.mjs';

// The inventory the whole task rests on: the pg_cron dispatchers in
// supabase/schema.sql read exactly these two names from
// vault.decrypted_secrets. If schema.sql ever adds a third secret,
// this pin should fail and force the fleet inventory + this module to
// move together.
describe('VAULT_SECRETS inventory', () => {
  it('is exactly project_url and service_role_key', () => {
    expect(VAULT_SECRETS.map((s: { name: string }) => s.name)).toEqual(['project_url', 'service_role_key']);
  });

  it('matches the names read in supabase/schema.sql', () => {
    // Keep in sync with schema.sql's dispatch functions.
    const schema = readFileSync(
      new URL('../supabase/schema.sql', import.meta.url),
      'utf8'
    );
    const readNames = new Set(
      [...schema.matchAll(/vault\.decrypted_secrets where name = '([^']+)'/g)].map((m) => m[1])
    );
    expect([...readNames].sort()).toEqual(['project_url', 'service_role_key']);
  });
});

describe('seedVaultSecretsSql', () => {
  it('builds a create-or-update do-block covering both names', () => {
    const sql = seedVaultSecretsSql({ project_url: 'https://x.supabase.co', service_role_key: 'k' });
    expect(sql).toContain('vault.create_secret');
    expect(sql).toContain('vault.update_secret');
    expect(sql).toContain("name = 'project_url'");
    expect(sql).toContain("name = 'service_role_key'");
  });

  it('single-quote-escapes values so the SQL stays a string literal', () => {
    const tricky = "it's a 'value'";
    const sql = seedVaultSecretsSql({ project_url: tricky, service_role_key: 'k' });
    expect(sql).toContain("it''s a ''value''");
    // The raw (unescaped) value must not appear as an unescaped literal.
    expect(sql).not.toContain("'it's");
  });
});

describe('parseSecretNames', () => {
  it('parses psql -tA output (one name per line)', () => {
    expect(parseSecretNames({ stdout: 'project_url\nservice_role_key\n' })).toEqual(
      new Set(['project_url', 'service_role_key'])
    );
  });

  it('parses Management API row objects', () => {
    expect(parseSecretNames({ stdout: [{ name: 'project_url' }, { name: 'service_role_key' }] })).toEqual(
      new Set(['project_url', 'service_role_key'])
    );
  });

  it('returns an empty set for no rows', () => {
    expect(parseSecretNames({ stdout: '' }).size).toBe(0);
    expect(parseSecretNames({ stdout: [] }).size).toBe(0);
  });
});

describe('parseVerifiedNames', () => {
  it('keeps only rows with a positive decrypted length (psql shape)', () => {
    expect(parseVerifiedNames({ stdout: 'project_url|16\nservice_role_key|164\n' })).toEqual([
      'project_url',
      'service_role_key',
    ]);
  });

  it('drops null/zero lengths (undecryptable rows)', () => {
    expect(parseVerifiedNames({ stdout: 'project_url|\nservice_role_key|0\nservice_role_key|164\n' })).toEqual([
      'service_role_key',
    ]);
  });

  it('handles Management API row objects', () => {
    expect(parseVerifiedNames({ stdout: [{ name: 'project_url', len: 16 }] })).toEqual(['project_url']);
  });
});

describe('SQL builders', () => {
  it('presence and verify queries cover exactly the inventory names', () => {
    for (const sql of [vaultSecretsPresentSql(), verifySecretsSql()]) {
      expect(sql).toContain("name in ('project_url', 'service_role_key')");
    }
  });
});
