# Image editing

Nak can also **change pictures it already has** - photos you attached
to
a chat and pictures Nak drew for you earlier - instead of only creating
new ones. Three things you can ask for in plain words:

- **Edit it.** "Make the sky a sunset." "Remove the tree behind the
  car." "Turn the cube blue." Small, specific instructions work best;
  Nak applies each edit to the result of the last one, so you can
  keep going ("now add a bird").
- **Upscale it.** "Make this 2x bigger." Useful for small or blurry
  images. Nak refuses an upscale that's too large - the result
  would not fit in storage - and tells you the largest size that
  works.
- **Cut the subject out.** "Remove the background" gives you a
  transparent PNG sticker of the subject.

Each result appears in the conversation as soon as it's ready, and
the
**original picture is never changed** - every edit creates a new
image. Edited images are regular attachments: they live with the
conversation, appear in the Artifacts tab (the file manager
described in [Attachments](./attachments.md)), and follow the
attachment rules - deletion by you, or the 30-day expiry described
in the same page.

## Which pictures qualify

Anything already in the conversation: a photo you attached, an image
Nak generated, or the output of a previous edit. If the picture is
in the conversation, just refer to it naturally ("the second
photo"). Nak
cannot edit pictures that aren't in this conversation. It
may look at a picture first to see what it shows before changing
it - that's automatic; there's nothing for you to do.

## Picking the edit model

Settings -> AI -> **Image editing** picks the model Nak uses for
edits. Each row shows the current per-edit price (pulled live from
Venice, your AI provider) and a **privacy badge**:

- the **lock** means Private - the picture and your instruction stay
  on Venice's own systems;
- the **mask** means Anonymized - the request is forwarded to a
  partner image service, and Venice strips details that could
  identify you before forwarding it. That route is usually faster,
  and can produce better-looking images, but it sends the image
  outside Venice's systems.

If a per-image price cap is set for your project (the project owner
sets it in the project's configuration), models over the cap are
hidden from the list. The list always includes a default entry:
FireRed Image Edit, the model Nak picks on its own. Choosing the
default removes a previous custom choice.

## Good to know

- **Edit before upscaling.** An upscaled image can be too large to
  edit afterward, so make content changes first and enlarge last.
- **Costs are per operation**, like image generation. The price
  shown next to a model is what an edit with it costs; upscales
  beyond 2x
  bill at a higher rate.
- **Content policy still applies** - a request Venice's policy rejects
  comes back as a polite refusal from Nak, not a broken image.
- **Deleted means gone.** Deleting an attachment (Artifacts tab)
   removes the stored file; Nak can no longer see or edit it. The
   conversation keeps the attachment's filename chip (the small
   name tag shown for attachments), marked
   by a small clock icon, but the image itself can't be viewed or
   edited anymore.

## Where to go next

- [Attachments](./attachments.md) - how attachments and the
  Artifacts tab work.
- [Models & reasoning](./models.md) - the other model choices.

---
Back to the [index](./README.md).
