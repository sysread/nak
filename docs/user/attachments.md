# Attachments

Nak lets you attach files to a message so the model can read them
alongside your text. Images, PDFs, spreadsheets, source code, notes - any file type, capped at 10 MB each and 25 MB total per message.

## Attaching a file

There are three ways to queue a file for the next send:

- **Paperclip button** in the toolbar above the message box. Opens
  your computer's file picker; pick one or several files.
- **Paste**. Copy an image and paste it into the message box. On
  Windows and macOS you can also copy a file from your file manager
  and paste it.
  Text pastes still work normally - only a pasted file becomes an
  attachment.
- **Drag & drop**. Drag one or more files from your desktop onto the
  message box. A colored overlay highlights the drop zone while
  you hover.

Each queued file appears as a chip above the message box. A dashed
chip
with a small spinner means Nak is still processing the file. It may
be compressing a large image, asking Venice (your AI provider) to
extract text from a document, or rendering the pages of a PDF.
When Nak shrinks a large image the
chip shows the result - "Reduced from 2.7 MB to 845 KB" - so you can
see what was saved. A PDF counts its pages as it renders them:
"Rendering page 4 of 30". When processing finishes, the chip shows
the filename and size; the send button unlocks when every
chip is ready.

Click the × on a chip to remove it before sending.

## What the model actually sees

- **Images**. If the model you're chatting with can see images, Nak
  sends the image itself and the model sees it first-hand. On a
  text-only model, Nak handles images differently: when the model
  wants to see an attached image, a separate vision model describes
  the picture for it. The model sees a note listing the attached
  image filenames and can request a description of any of them. This
  happens automatically; you don't need to change your model choice.
- **Documents, code, and other files**. Nak sends the file to
  Venice's text parser when you attach it, to pull the readable text
  out, then adds that
  text to your message, tagged with the
  filename. The model sees the filename alongside the extracted
  content.
- **PDFs get a second pass.** Text extraction only recovers a PDF's
  text layer (the selectable text inside the file, as opposed to a
  picture of the page). A **scanned** PDF has no text layer at all.
  Even when
  extraction works, it throws away charts, diagrams, signatures,
  stamps, and table layout. So Nak also **renders the PDF's pages as
  images** while you're attaching it, and the model can look at any
  one of them the same way it looks at a photo. Ask "what does the
  chart on page 4 show?" or hand it a scanned receipt and it can read
  it. Nak renders the first 30 pages of a document; if you ask about a
  page beyond that, the model will tell you which pages it can see.
- **Older files stay available**. Every chat turn (one message from
  you plus the reply), the model also receives short summaries of
  the files attached to the conversation, including past ones. The
  summaries cover
  the files still attached, which the model can open and inspect
  again, plus the names of files you later deleted (see the Artifacts tab
  below). The deleted names let it
  say "I had that file but
  it's been removed" rather than pretending it never existed. This means you
  can re-ask about an image you sent five turns ago and the model can
  re-analyze it without you re-uploading.

## After sending

Images you attach (and images Nak generates, below) render as a large
preview under the message, taking up most of its width, so you can
actually see them in the conversation rather than squinting at a
thumbnail. Click an image preview to open the image in a new browser
tab.

Other files show up under your message as a download chip:

- **Click the filename** to download the original file. Nak
  preserves the original name.
- **Click "Text"** (shown when text could be extracted) to open a
  right-side drawer with
  the extracted text, so you can read what the model read.

## Generating images

Nak can also create images for you. Just ask for a picture - "draw me a watercolor fox in a snowy forest." Nak writes a detailed
prompt and sends it to Venice's image model. The picture appears as a
large preview in its own card, with a
brief loading placeholder while the image downloads - then it renders
exactly like an image you uploaded yourself.

- Generated images are **stored exactly like your uploads** - kept in
  your Supabase project's storage (the project you set up in
  [Getting started](./getting-started.md)) and managed from the same
  Artifacts tab (Nak's file manager, described below).
- Because a generated image is a normal attachment, you can ask Nak
  to look at it again later ("what's in the background of that image?")
  and it will inspect the picture it made, just like re-asking about
  an uploaded image.
- Nak asks Venice to omit its watermark on generated images. Some
  Venice plans force the watermark anyway, so it may still
  appear depending on the plan your Venice account is on.

## Managing your files (the Artifacts tab)

Your files are **kept until you delete them**, with one exception:
a chat attachment's stored file is deleted automatically 30 days
after the conversation's last new message (the extracted text and
the conversation's record of the file stay; only the stored file
goes). Separately: images are shrunk on upload, so they don't pile up the
way full-resolution originals would.

To review or clean up everything you've attached, open the
**Artifacts** tab in the left drawer. It lists every file across all
your conversations, newest first, with:

- **Search** by filename.
- **Filter** by type - All, Images, or Files.
- **Sort** by Newest or Largest, so the biggest files are easy
  to find.
- A **thumbnail** for image files, and the name of the
  **conversation** the file belongs to. Click a row to jump straight
  to that conversation.
- A **trash button** to delete a file.

When you delete a file:

- The file itself is removed from your Supabase project's storage
  (your space is freed),
  along with any rendered pages if it was a PDF.
- The filename, size, and extracted text **stay** in the conversation.
  You'll see the filename with a small clock
  icon, and the "Text" button keeps working. The model can no longer
  look at the file, and will say so rather than guessing.

The original file can't be recovered once deleted.

## Size limits

- **Per attachment**: 10 MB.
- **Per message**: 25 MB total across all attached files.
- **Per message**: up to 20 files.

Large images are compressed automatically before storage: Nak
shrinks the picture so its longest side is at most 2048 px (vision
models don't benefit from more), then compresses it to about 1 MB.
A multi-megabyte phone photo
becomes much smaller without you doing anything. The 1 MB is a
target, not a hard limit - a detailed image may end up a little
larger, and an image that's already small passes through untouched.

A PDF's rendered pages are stored alongside it and use space in your
Supabase project's storage - roughly a few
megabytes for a long document. They don't count toward the per-message
limits above. How much storage your project includes depends on your
Supabase plan. The rendered pages are deleted with the PDF when you
remove it from the Artifacts tab.

## Where to go next

- [The chat interface](./chat.md) - composer, streaming, and the
  rest of the main view.
- [Models & reasoning](./models.md) - the model tiers (quality
  levels) and what each offers.
- [What runs in the background](./background.md) - including the
  automatic cleanup that removes files left behind by deleted
  conversations.
