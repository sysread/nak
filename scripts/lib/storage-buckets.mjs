// Pure parser for `supabase storage ls` output, used by the backup
// script. Bucket names must never be hardcoded (they are discovered at
// backup time), so the parser is the single place that knows the CLI's
// output shape. Isolated for unit testing (same pattern as
// auth-config.mjs).

/**
 * The CLI prints one bucket name per line with a trailing slash:
 *   attachments/
 *   recipe-images/
 * Some CLI versions print a JSON blob instead
 * ({"paths":["attachments/",...],"message":""}). Parse both shapes;
 * anything else falls back to line parsing so a future format change
 * degrades to a parse miss the caller can see, not a crash.
 */
export function parseBucketList(stdout) {
  const trimmed = stdout.trim();
  if (trimmed.startsWith('{')) {
    try {
      const json = JSON.parse(trimmed);
      if (Array.isArray(json.paths)) {
        return json.paths
          .map((p) => String(p).trim().replace(/\/$/, ''))
          .filter(Boolean);
      }
    } catch {
      // Not JSON after all - fall through to line parsing.
    }
  }
  return trimmed
    .split('\n')
    .map((l) => l.trim().replace(/\/$/, ''))
    .filter(Boolean);
}
