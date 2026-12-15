# File storage

How Nak stores user file bytes. One mechanism: **private Supabase
Storage buckets**, read through short-lived **signed URLs**, with row
tables holding only metadata + a `storage_path` pointer. No file bytes
live in Postgres columns anymore.

This is the overview; each feature doc covers its own specifics:
[Attachments](./attachments.md) (chat files), [Library](./library.md)
(uploaded documents), [Cookbook](./cookbook.md) (recipe photos).

## Why buckets, not base64

Two of the byte stores - attachments and recipe images - were
originally base64 in a `text` column. That
bloated rows and backups (a 10 MB PDF is ~13 MB of base64,
replicated
into every backup) and dragged the bytes into memory on every read.
The Library shipped on a bucket from the start; attachments and
recipe images were migrated onto the same pattern. The win: lighter reads,
smaller backups, and the model's vision input can fetch an image URL
directly instead of inlining megabytes of base64 per turn.

## The buckets

All `public = false`; reachable only via signed URLs or an authenticated
download. Each carries `storage.objects` RLS policies scoped to the
caller's own top-level folder:
`(storage.foldername(name))[1] = auth.uid()::text`. The two
content-addressed buckets (see the table) carry all four - select /
insert / update / delete - because their `upsert: true` uploads map a
re-upload of already-stored bytes onto the UPDATE path. The row-id
buckets carry three (select / insert / delete): a re-upload there
gets a distinct key and never takes UPDATE. Defined + created
idempotently in `supabase/schema.sql` (`insert into storage.buckets ...
on conflict do nothing`); the four-op standard for content-addressed
buckets is pinned by `tests/schema-storage-policies.test.ts`.

| Bucket | Holds | Object key | Lifecycle |
| --- | --- | --- | --- |
| `documents` | Library uploads | `<user_id>/<document_id>/<filename>` | persistent |
| `attachments` | chat message files + generated images | `<user_id>/<attachment_id>/<filename>` | persistent; deleted by the user (from the Artifacts tab, the app's file manager) or reclaimed when orphaned |
| `attachments` | rasterized PDF pages | `<user_id>/<attachment_id>/pages/<nnnn>.jpg` | deleted with their attachment; reclaimed when orphaned |
| `recipe-images` | cookbook photos | `<user_id>/<sha256>` (content-addressed) | persistent; reclaimed when orphaned |
| `grocery-item-images` | grocery product photos | `<user_id>/<sha256>` (content-addressed) | persistent; reclaimed when orphaned |
| `wiki-record-files` | files the model or user attaches to wiki-record entries (the wiki feature's dated logs) | `<user_id>/<file_id>/<filename>` | persistent; reclaimed when orphaned |

The key's top folder is always `<user_id>` - that's what the RLS policy
keys on. `recipe-images` is content-addressed (keyed on the file's sha256,
which is also the `recipe_images` table's per-user dedup key), so
the same image always maps to the
same object. `grocery-item-images` shares that content-addressed
scheme. The non-content-addressed bucket (`attachments`) uses the
row id, so re-uploads get distinct keys.

## Conventions

- **Write = upload, then record the path.** The client uploads the bytes
  to the bucket and stores the returned key in the row's `storage_path`
  (attachments mint the id client-side so upload + insert reference one
  key in a single pass; recipe images compute the key from the sha).
  The row tables (the Postgres tables holding metadata rows) never
  store bytes.
- **Read = signed URL, never bytes.** List queries project `storage_path`
  (not bytes), and the consumer mints a short-lived signed URL on demand
  (`createSignedUrl(s)`), batched where a view shows many files. The UI
  renders `<img src={signedUrl}>` / download anchors from it; the chat
  model's vision input is handed a signed URL and Venice fetches it
  server-side (its `image_url.url` accepts a public URL, and a
  signed URL counts as one until its TTL expires). TTLs are
  generous (hours) so an open view keeps
  rendering; a long-open view re-resolves on reload.
- **Liveness keys on `storage_path`.** A non-null `storage_path` means
  the object is present; null means deleted/reclaimed. `extracted_text`
  (attachments, documents) survives object deletion so old conversations
  still read sensibly.
- **SupabaseService owns the I/O.** Per-bucket upload / signed-URL /
  download / remove helpers live there (e.g. `uploadDocumentFile` +
  `createDocumentDownloadUrl`; `addAttachments` +
  `createAttachmentSignedUrls` + `downloadAttachmentBlob`;
  `uploadRecipeImageObject` + the signed-URL resolution inside
  `listRecipePhotos`).

## Object lifecycle: the server-side sweeps

**SQL cannot delete a Storage object.** So anywhere objects need
reclaiming, the deletion runs in an **edge function** (service-role
Storage client), triggered by `pg_cron` -> `pg_net`, reusing the same
Vault-secret plumbing as the embeddings backfill (see
[`./embeddings.md`](./embeddings.md) and
[`./build-deploy.md`](./build-deploy.md)). Each is idempotent (deleting a
missing object or row is a no-op), self-bounding (batch + time budget),
and deployed via its own line in `.github/workflows/deploy.yml`.

- **`attachment-gc`** (daily): deletes attachment-bucket objects claimed by
  no row - the orphans a thread deletion leaves behind (the cascade drops
  the rows; SQL can't drop the objects). Backed by
  `list_orphan_attachment_objects` (a `storage.objects` anti-join over the
  live `storage_path`s, with an age grace window so an in-flight upload's
  object isn't mistaken for an orphan). Thread deletion leans on this
  sweep as its PRIMARY reclaimer: deleting a conversation marks the
  thread hidden (a soft delete - the row stays), the hourly fork
  GC (see
  [`./forking.md`](./forking.md)) then cascades the rows away, and
  the objects orphan until this
  sweep runs. Delete-from-here (the chat gesture that deletes a
  message and everything after it) and the Artifacts-tab per-file
  delete
  still remove their objects inline, with this sweep as the backstop
  for a failed remove or any pre-existing backlog. (There is no timed
  expiry sweep - attachments are kept until the user deletes them;
  keeping images small at upload keeps the no-expiry storage cost
  down.)

  **TWO tables claim objects in this bucket**: `message_attachments`
  (originals + generated images) and `message_attachment_pages`
  (rasterized PDF pages). The RPC anti-joins both. Anti-joining only the
  first would reclaim every page render on the next tick - a PDF that was
  viewable yesterday silently stops being so. Any new table that parks
  bytes here has to be added to that RPC.
- **`recipe-image-gc`** (every 6h): deletes `recipe_images` rows with no
  `recipe_version_images` link AND their bucket object - covering
  both orphan kinds (insert-side: a row whose link was never
  created; delete-side: a row whose link was removed later). Backed by `list_orphan_recipe_images` /
  `delete_orphan_recipe_images`; the delete re-checks "still no link" to
  skip a row re-linked mid-sweep. Replaced the old in-transaction orphan
  trigger, which could only delete the row, never the object.
- **`grocery-image-gc`** (every 6h): deletes `grocery_item_images` rows
  claimed by no product AND their `grocery-item-images` bucket object.
  Orphanage is simpler than the recipe sweep's (a product photo has one
  claimant, so the anti-join is on `grocery_products.image_id`), but the
  drain loop is the same one (the function reuses the recipe sweep's
  pure driver). Backed by `list_orphan_grocery_item_images` /
  `delete_orphan_grocery_item_images`.
- **`wiki-record-file-gc`** (daily): deletes wiki-record-files bucket
  objects with no `wiki_record_files` row - the orphans a record/article
  delete cascade leaves behind (the cascade drops the rows; SQL can't drop
  the objects). Backed by `list_orphan_wiki_record_file_objects` (a
  `storage.objects` anti-join with an age grace window). The client's
  record-file delete + the `record_file_remove` tool remove objects
  inline; this is the backstop. A direct clone of `attachment-gc` (the
  orphan IS the object - no row-vs-object re-check). See
  [Wiki](./wiki.md).
- **`documents`** has no sweep - Library docs are persistent and deleted
  explicitly by the user (`deleteDocument` removes the object then the
  row).

The pure drain loops are unit-tested offline in
`supabase/functions/_shared/*` (`attachment-gc.ts`,
`recipe-image-gc.ts`); the edge handlers are glue.

## Text extraction

Non-image uploads (attachments + Library docs) are run through Venice's
`/augment/text-parser` to populate `extracted_text`. The browser calls
`SupabaseService.extractText(file, filename)`, which routes the
multipart upload through the venice edge function's `/text-parser`
route - the function holds the shared Venice API key (the
project-global key in `app_config`) server-side and relays the
response. Orthogonal to byte storage: extraction produces the
searchable text, the bucket holds the bytes.

The parser returns a document's **text layer**, which is empty for a
scanned PDF and drops charts, diagrams, and layout from the rest. Chat
attachments cover that gap by rasterizing a PDF's leading pages in the
browser at upload time and storing them as extra objects in the same
bucket - see [Attachments](./attachments.md), "PDF page rendering."
Library documents have no equivalent (they are searched by text only).

## Gotchas

- **Signed URLs, not public URLs.** The buckets are private; never switch
  one to public to "simplify" rendering - the signed URL with its TTL is
  the access control.
- **The RLS self-prefix is load-bearing.** Every object key must start
  `<user_id>/`; the `storage.objects` policy enforces it. A key that
  doesn't start with the caller's uid is unreadable/unwritable by them.
- **SQL can't touch Storage** - any object cleanup is an edge-function
  concern, never a trigger or RPC. This is why the sweeps exist.
- **Re-applying `schema.sql` is safe**: bucket inserts are
  `on conflict do nothing`, policies are `drop ... if exists` + recreate,
  and the retired base64 columns are `drop column if exists`.
