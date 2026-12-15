# Models & reasoning

Nak routes chat requests to Venice (your AI provider). The **Model
profiles** pane in
Settings is where you define the named model configurations you chat
with - each one a model plus its default reasoning effort (how much
it thinks) and verbosity (how long replies are) - and pick which one
new conversations use. The **AI** pane
holds the behavior preferences around them: bold emphasis for
scanning long replies,
reply notifications, and the *About you* fields (name, location,
timezone) that ride along on every reply.

## About you

Optional identity fields added to the system prompt (the private
instructions Nak gives the model every
turn) on every turn, so the model can address you naturally and
answer location-
specific questions (weather, local time, regional context) without
asking back.

- Set them in Settings -> AI -> *About you*. Fill in **Name**,
  **Location**, both, or neither - each field saves on its own
  **Save** button.
- Both are free-form. Use whatever you want the model to call you
  ("Ada", "Dr. Lovelace", "ada/she/her") and however you want to
  describe where you are ("Lisbon", "Brooklyn, NY - mostly working
  East-coast hours", "currently roaming Asia"). The string is
  passed verbatim into the system prompt.
- Leave a field blank to skip it. Both blank means no profile block
  is sent at all and the per-turn prompt costs zero extra tokens.
- The values follow your account across browsers (stored in your
  Supabase profile next to the rest of your settings). They are
  never sent anywhere except to your chosen Venice model as part
  of the system prompt.
- The model is told to *use* the values, not recite them. You
  shouldn't see the assistant parroting your name back unprompted;
  it just has the context when it would otherwise have to ask.
- The wiki agent picks the same fields up, so new articles refer
  to you by name rather than as a generic "user" - see
  [Wiki](./wiki.md). Existing articles don't get rewritten
  retroactively; the change applies to articles the agent writes
  from here on.

## Model profiles

A **model profile** is a named model configuration: a Venice model
plus the default **reasoning effort** and **verbosity** conversations
on it start with. You create as many as you like, name them whatever
reads well in the composer menu ("Everyday", "Deep work", "Cheap and
fast"), and switch between them per conversation. Threads remember the
profile, not the raw model id, so renaming a profile or re-pointing it
at a newer model never strands an old conversation.

Every account starts with one profile named **Default** (GLM 5.3
Flash, medium reasoning, low verbosity) so chat works before you've
configured anything. Manage the list in Settings -> **Model
profiles**:

- **Add** with the *+ Add profile* button; each card gets a fresh
  name you can edit inline. Profile names must be unique - they are
  the labels the composer menu shows.
- **Pick the model.** Each card has a searchable picker populated live
  from Venice's model catalog. Click it and start typing to filter
  (fuzzy match, so "glm" finds "GLM 5.3"); every row lays out the
  model name with its **capability icons** (reasoning, vision, tools)
  and right-aligned pills for **context window** and **input/output
  price**, so you can compare models at a glance before committing.
  The selected model's capability/context/price strip also shows on
  the card itself.
- **Check the privacy badge.** Each row (and the card strip) leads
  with one of three privacy markers from Venice's catalog: a lock for
  **Private** (Venice hosts the model itself, prompts stay on its
  infrastructure), a mask for **Anonymized** (the request is proxied
  to an outside provider such as OpenAI, Anthropic, or Google, with
  identifying metadata stripped - the prompt text does leave Venice),
  and a lock-and-key for **E2EE** (Venice-hosted *and* served
  end-to-end encrypted). No badge means Venice didn't classify the
  model.
- **Set the defaults.** Two dropdowns per card pick the profile's
  default reasoning effort (including **Off**, for a snappy-replies
  profile) and default verbosity. Both are defaults, not locks - any
  conversation can override them from the composer. A dropdown
  disables itself (with an explanatory tooltip) when the selected
  model can't honor that setting - reasoning for non-reasoning
  models. Verbosity is always available; a model that can't honor
  it just ignores it.
- **Mark the default profile.** The radio on each card picks which
  profile new conversations start on. Selecting one deselects the
  rest - there is always exactly one default. With a single profile
  the radio is locked on: your only profile is necessarily the
  default, until a second one exists.
- **Delete** any profile except the last one - at least one profile
  must always exist. Deleting the default promotes the first
  remaining profile. Conversations pinned to a deleted profile fall
  back to your default profile.
- **Reorder** by the grip handle (drag, or press-and-hold on touch).
  The order here is the order the composer menu lists them in.

Changes save automatically a moment after you make them - no Save
button. If the model a profile points at is later retired by Venice,
the picker keeps showing it as your current choice and the profile
keeps working until you pick a replacement.

**Price cap.** The person who set up this instance can put a ceiling on
how expensive a model the picker will offer - a maximum input and/or
output price per million tokens. Models above the cap don't appear in the
picker, and a short note under the cards tells you how many were hidden.
The cap is enforced for the whole instance and isn't editable from the
app; it's set during setup. A model with no published price - some free or
internal ones - is never hidden, since it can't exceed a price.

> Heads-up: Nak ships extra safety handling (the
> [glitch recovery](#automatic-glitch-recovery) re-roll) only for the
> models it has vetted. If you point a profile at a model Nak hasn't
> seen, the reasoning and vision controls still work from the catalog's
> capability flags, but that model-specific safety net doesn't extend to
> it.

## Reasoning effort

Reasoning models can spend hidden "thinking" tokens before they start
writing the reply. More thinking can help on hard problems; it also
adds latency. The composer's lightbulb picker (next to the verbosity
balloon) sets how much thinking the model does **for the current
conversation**:

- **Off** - no thinking pass at all. The model answers directly. This
  is the quickest option and the right one for routine turns.
- **Low** - a short thinking pass.
- **Medium** / **High** - progressively more deliberation before the
  reply, at the cost of more wait time.

Notes on how it behaves:

- The picker shows whenever the conversation's profile has a
  reasoning-capable model. Each conversation starts at its profile's
  default level (set in Settings -> *Model profiles*), and you can
  move any individual conversation up or down from there.
- Your pick is **per conversation** and sticky: it's saved on the
  thread, so it survives refreshes and follows you across devices.
- The row marked **default** is the profile's default level.
  Re-selecting it clears the per-thread override, so a later change
  to the profile's default flows through to the conversation
  automatically.
- Picking a level on a fresh conversation starts a draft so the choice
  has somewhere to live, the same way the profile picker does.

## Verbosity

Verbosity suggests how long the model's answers should be. **Low**
biases toward short, direct replies; **medium** (the default) is
neutral; **high** invites expansive prose. Verbosity is separate
from reasoning effort: verbosity controls *output* length, reasoning
controls how much hidden thinking happens before the reply.

- Each model profile carries its own **default verbosity** (set in
  Settings -> *Model profiles*). Every thread that hasn't overridden
  it uses its profile's default.
- Override **per thread** from the composer's speech-balloon
  picker (next to the reasoning picker). The choice is sticky - it's
  saved on the thread row in Supabase, so it survives refreshes
  and carries across devices.
- Not every model honors verbosity. Most that don't simply ignore
  it; a few reject it outright- Nak detects those automatically
  the first time it happens, remembers, and stops sending the
  setting to that model. For a model Nak has learned this about,
  the verbosity controls show as disabled everywhere they appear:
  the dropdown in Settings -> *Model profiles* and the composer's
  speech-balloon picker.

## Image generation

When you ask the assistant to draw, paint, or render a picture, it
calls an image-generation tool behind the scenes. The **Image
generation** picker in Settings -> AI chooses which Venice model that
tool uses.

- It's a single dropdown, not a per-profile setting - image generation
  has one backend, not a per-conversation split. Each option shows
  the model's **per-image price** so you can weigh cost against the
  look you want; a *beta* or *retiring* tag flags models that need
  early access or are being phased out.
- This is a **backend choice**, not a new knob in the conversation.
  You still ask for pictures the same way; the model you pick changes
  the style, cost, and content policy of what comes back. You don't
  pick the size or style preset here - the assistant decides those per
  request from what you asked for. Nak sends each model the sizing
  format it accepts, so every model in the dropdown works.
- Leaving it untouched uses Nak's built-in default. The list is fetched
  live from Venice the first time you open the AI pane, so it always
  reflects the models currently available.
- The same instance-wide **price cap** that filters the text models
  applies here too, as a separate maximum **per-image** price - image
  models above it don't appear in the dropdown, with a note saying how
  many were hidden. It's set during setup, not from the app.

## Image editing

Editing existing pictures works the same way and has its own picker:
Settings -> AI -> **Image editing** chooses the model behind the
`image` tool op=edit (see [Image editing](./image-editing.md) for the
feature itself). The rows carry one thing the generation picker
doesn't: a **privacy badge** saying where your picture goes. A lock
means the model is served on Venice's own infrastructure; a mask
means the request is forwarded to a third-party provider with the
image attached. Same live catalog, same per-operation price display,
same price-cap filtering - the cap here is the shared **per-image-op**
maximum, not a separate one.

## Emphasis markdown

A bionic-style scan aid for long replies. When it's on, Nak asks
the model to sprinkle light Markdown emphasis through its
answers - **bold** on terms and identifiers you should fix on,
*italics* on short phrases and transitional clauses that orient
you - so long prose skims more easily.

- Flip it on in Settings -> AI -> *Emphasis markdown*. Off by
  default.
- The nudge is a short instruction added to every request while
  the toggle is on. The model decides where to place emphasis;
  Nak does not post-process the reply.
- Short replies (a sentence or two) stay unformatted - the
  instruction explicitly tells the model to skip emphasis when
  there's nothing to skim.
- Costs a handful of prompt tokens per turn. Nothing when the
  toggle is off.
- Strictly semantic. True "bionic reading" bolds the leading
  prefix of every word by word length; this feature picks
  meaningful words and phrases instead. If you want
  mechanical-prefix bionic, it would need to be a separate
  render-time transform, not a model instruction.

## Reply notifications

See [The chat interface](./chat.md#reply-notifications). The
toggle lives in the AI pane next to the Emphasis markdown one,
but the behavior (OS notification or sidebar dot when a reply
lands in a thread you're not viewing) is chat-UX, so the full
write-up lives on the chat page.

## Per-thread overrides

The composer's model picker (the button showing the current
profile's name) switches the profile for the current conversation
only. New conversations go back to the profile chosen in Settings.

## Web search

The **web search** toggle in Settings -> AI turns Venice's
web-search capability on or off; the composer's quote-marks button
overrides it per conversation. What a search does to a reply - tool
cards, sources, citations - is described in
[The chat interface](./chat.md).

## Inline citations

When web search is active, Venice can interleave `[1]` / `[2]` source
markers into the answer body that link back to the pages it pulled.
Inline citations are enabled by default and are independent of the web-
search toggle itself - turning citations off still lets the model
ground its answer with live results, it just strips the markers so the
reply reads as plain prose.

- Pick the **default** in Settings -> AI -> *Inline citations*.
  Every
  new conversation starts with whatever you set here.
- Override **per conversation** from the composer's quote-marks
  button (visible whenever global web search is on). The choice is
  sticky - it's saved with the conversation so it survives
  refreshes and carries across devices. Toggling back to the default
  clears the per-conversation override so a later change to the
  default propagates automatically.
- The setting only does anything when web search is active for the
  turn. Citations without a search have nothing to point at, so
  Venice ignores
  the flag in that case.

## System prompts

A system prompt is a standing instruction the model sees before your
message - "be concise," "answer in British English," "you are a
patient tutor." Nak lets you keep a library of named prompts and
toggle them on or off per conversation.

- Manage them in Settings -> **Custom prompts**. Each prompt is a
  card with a **Name**, a **Default** checkbox, and the prompt
  **body**.
- The **Default** checkbox switches that prompt on automatically for
  *new*
  conversations. Leave it off for prompts you only want occasionally.
- Per-conversation toggles live in the chat composer (the same place
  you pick a model). Flipping a prompt on or off there only affects
  the current thread - it is not saved back as a default.
- Changes save automatically as you type; there is no Save button.
- **Reorder** the library by the grip handle on the left edge of a
  card. With a mouse or trackpad, drag the handle. On a touchscreen,
  **press and hold** the handle for about a second - the card lifts
  (and buzzes, on phones that support it) to show it is now moving,
  then slide it to its new spot and lift your finger to drop.
- The order you set is the order the toggles appear in the composer,
  so put the ones you reach for most at the top. It also sets the
  order the active prompts are stacked in the instructions sent to
  the model, so when two prompts overlap, the higher one is read
  first.

## Automatic glitch recovery

Some models occasionally emit an internal control token (and a burst
of unrelated text) at the very start of a reply instead of answering - a known quirk of certain model families (DeepSeek among them).
Nak detects this, throws the bad attempt away, and regenerates - automatically, without you doing anything.

- When it happens you'll briefly see a small **"oops, all slop!"**
  notice card where the answer would be, while the real reply streams
  in below it. The notice then powers off (a little CRT-style collapse
  animation) and disappears once the good reply lands.
- Nak re-rolls up to twice, nudging the sampling temperature each time
  so the retry doesn't reproduce the same glitch. If all attempts still
  come back malformed, you'll get an error with a **Retry** button - sending again almost always clears it, since the glitch is random.
- This only kicks in for models known to have the quirk; everything
  else streams through untouched.

## Where to go next

- [Settings overview](./settings.md) - the pane this lives in.
- [The chat interface](./chat.md) - where the choices take effect.

---
Back to the [index](./README.md).
