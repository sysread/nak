# Intuition

Nak runs a small subconscious layer alongside the conversation: it
reads what's happening in the chat, runs five "drives" that each
react to the situation through their own lens, and combines those
reactions into a single internal thought that Nak reads before
writing its next reply. The point is that the reply lands with the
right tone and depth for the moment, without you re-explaining
yourself. It's not magic - it's a structured prompt
that runs on the fast model (the cheaper AI Nak reserves for
background work) when something meaningful changes.

## Turning it off

The Settings **AI** pane has an **Intuition** checkbox, on by
default. Turning it off skips the pre-game pass entirely - the
"Predicting" step leaves the pre-game checklist, and the brain
pill leaves the diagnostics column - on the device you toggled it
on. Other devices pick the change up the next time they refresh
their settings (sign-in or reload). Nothing is deleted: the saved
read stays with the conversation, and turning the toggle back on
revives the pill; the next meaningful change re-runs the pass if
the saved read has gone stale.

## What you'll see

There's a brain icon (🧠) at the bottom-right of the conversation
pane. It sits below the recall (light bulb) icon, and above the
bias chart (the [bias profile](./bias-profile.md)), the mood emoji,
and the scroll-to-latest arrow (when that
arrow is showing). The brain icon only
appears on conversations where a read has finished; on a
brand-new conversation it appears once the first read lands (a
few seconds after your first message). Click it to open the
**Intuition**
view.

The view shows three things:

- **Synthesis** - the single internal thought Nak reads before its
  next reply. This is the operative output;
  it's what actually influences the response.
- **Perception** - a neutral summary of the situation, starting
  with a classification (venting / research / task /
  recommendation / technical / chitchat / correction / continuation /
  meta / ambiguous).
- **Drives** - five first-person reactions, each from a
  different angle:
  - **Attunement** - read the person: their mood, their tone, their
    history.
  - **Candor** - truth over comfort.
  - **Curiosity** - find the deeper question, the unexplored angle.
  - **Pragmatism** - match the answer's depth to the question.
  - **Standing** - how much this matters right now; important
    moments get more effort.

The drives don't always agree. The synthesis is where they get
weighed against each other into one read.

## When it runs

The pipeline costs about seven AI requests (one perception, five
drives in parallel, one synthesis) - that's money and a moment's
waiting - so it doesn't run on every
turn. Nak refreshes the intuition when one of these is true:

- **First turn.** The first turn of any new conversation always
  runs the pipeline once before the response begins. You'll notice
  a slightly longer pause before that first reply; later turns
  reuse the saved read until something shifts.
- **Topic change.** When the conversation's title changes (the
  title updates when the topic meaningfully shifts), the intuition
  refreshes during the same turn so the rest of the response can
  factor the new read in.
- **Mood shift.** When the mood emoji changes (say, from cheerful
  to uneasy, or confident to tentative), the next turn refreshes
  before responding.
- **Stale check.** After about a dozen of your messages without
  a refresh, the next turn refreshes anyway so a slow conversation
  doesn't run on a stale read.

If none of those happens, the saved intuition is reused as-is and
the next response runs without the extra model requests. That's how
the layer stays cheap (in both senses) on chitchat and short
factual turns.

If the read takes longer than a few seconds, the turn starts
without it - whenever the read does finish, it quietly applies to
the next turn instead.

While the pipeline runs, the assistant's reply (still being
written) shows a
small checklist with a spinner next to **Predicting**, so the pause
has a visible cause rather than reading as a stall. The spinner
switches to a checkmark once the read finishes, and the whole
checklist fades out as the reply starts streaming. The
[recall](./background.md) job and the [Samskara](./samskara.md)
layer (its instincts about you) get their own
rows in the same checklist (**Recalling** and **Reacting**) when
they run on
the turn.

## What it isn't

Intuition is a private internal-thought layer, not a separate voice
the assistant speaks in. You won't see "the intuition says X"
anywhere in the reply text. This view exists so you can audit what
the layer is doing. It's
hidden until you click, like the Samskara feature's details.

The drive prompts are written in a first-person voice and are a
little theatrical. That's not a bug: the drives respond more
reliably to evocative first-person prompts than to dry
instructions. The personality is the mechanism.

## Where the data lives

The most recent intuition read is saved in your Supabase project
with the conversation it belongs to. There's no per-turn history -
the saved copy holds one read at a time,
overwritten on every refresh. Like all of Nak's data, it's private
to your account and never leaves your project (see the
[security model](./security.md)).

If you delete the conversation, the saved read goes with it.
