/**
 * Feedback-attachment slice: the `feedback` bucket I/O behind the
 * filing form's screenshot (v1 of report a93ef0dc's third ask). The
 * feedback TABLES stay zero-policy RLS and browser-blind - every row
 * op rides the /feedback route through the facade's feedbackOp proxy
 * (venice-proxy.ts). This slice is only the two bucket calls, which
 * the browser CAN do directly because the bucket's storage.objects
 * policies are admin-gated (the app_config.admin_user_ids allowlist
 * + the house self-prefix) - the administrator's own JWT passes
 * them. Same delegation pattern as the other slices: the facade
 * method delegates one-for-one under the same name.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { SupabaseError } from './error';
import { getSession } from './session';

/**
 * Upload the filing form's screenshot and return the storage path.
 * The path is minted HERE (the attachments bucket's client-minted-id
 * pattern: `<user_id>/<uuid>/<filename>`) so the upload and the
 * report op's attachment_path reference one key in a single pass. An
 * upload that never gets claimed by a report row is an orphan - the
 * daily feedback-attachment-gc sweep reclaims it.
 */
export async function uploadFeedbackScreenshot(
  client: SupabaseClient,
  args: { filename: string; file: Blob; contentType: string }
): Promise<string> {
  const session = await getSession(client);
  if (!session) throw new SupabaseError('Not authenticated.');
  const path = `${session.user.id}/${crypto.randomUUID()}/${args.filename}`;
  const { error } = await client.storage
    .from('feedback')
    .upload(path, args.file, { contentType: args.contentType });
  if (error) throw new SupabaseError(error.message);
  return path;
}

/**
 * Short-lived signed URL for rendering a report's screenshot. The
 * bucket is private, so this is the only way the browser renders the
 * image (the admin's own JWT passes the bucket's admin-gated SELECT).
 */
export async function createFeedbackScreenshotUrl(
  client: SupabaseClient,
  storagePath: string,
  expiresInSeconds = 3600
): Promise<string> {
  const { data, error } = await client.storage
    .from('feedback')
    .createSignedUrl(storagePath, expiresInSeconds);
  if (error) throw new SupabaseError(error.message);
  return data.signedUrl;
}
