# Bias profile

Nak watches your past conversations for cognitive biases and
quietly adjusts how it phrases responses to compensate. You don't
have to do anything. This page covers what it tracks, how the
scoring works, and how to see what Nak has noticed
about you.

## What it is

Nak's chat model tends to mirror your framing. If you lead with a
number, the reply measures everything against that number. If you
state a
position confidently, it elaborates on the position rather than
challenging it. These are not Nak-specific - all chat assistants
do this. Bias profile is the part that pushes back.

Nak's replies come from an AI model. A background analysis (it runs
hourly on your Supabase project) quietly
reads conversations you've already finished and reports any
cognitive biases it observes in your messages. Evidence adds up
across conversations. Once enough has piled
up for a particular bias, Nak adds a short note to the model's
private instructions (the system prompt), telling it to compensate
for that bias in future responses.

The instruction is silent by default. Nak does not say "I notice
you're exhibiting confirmation bias"; it just surfaces a contrary
view alongside your own. Nak only names a bias out loud
when you have explicitly asked for that kind of discussion.

## What's tracked

A fixed catalog of nineteen biases and thinking shortcuts, drawn
from Kahneman's *Thinking, Fast and Slow* and similar research:

- Confirmation bias, sunk-cost fallacy, anchoring
- Availability and representativeness heuristics, base-rate neglect
- Affect heuristic, substitution (answering the easier question
  instead of the one asked), framing effect, loss aversion
- Hindsight bias, overconfidence, the planning fallacy
- WYSIATI (what-you-see-is-all-there-is), narrative fallacy
- Recency bias, negativity bias, black-and-white thinking
- Fundamental attribution error

The catalog is fixed. The analysis only reports against these
names; it cannot invent new categories, and it doesn't stretch a
category to fit a near-miss.

## What's NOT tracked

- **Conversations from today.** The analysis only processes
  conversations whose last activity falls on a previous day.
  Today's chats might still be in progress; analyzing them while
  you're typing would be intrusive. (This includes whatever
  conversation you have open right now: sending a message counts it
  as today's.)
- **Jokes, banter, fiction, role-play, and hypotheticals
  presented for fun.** Nak treats "trying on a position
  for play" as different from "holding a position".
  The analysis has specific instructions to skip playful
  messages, and the assistant's adjustments also
  pause in playful exchanges.

## How to inspect it

Look for the chart icon in the bottom-right corner of the chat. It
sits below the recall (light bulb) icon and the
[intuition](./intuition.md) (brain) icon, above the
mood emoji. (Recall is described in
[What runs in the background](./background.md).) The icon appears as
soon as at least one conversation has been
analyzed. Click it to open the bias profile window.

The window has three sections:

- **Per-bias evidence.** One row per catalog entry. Each row shows:
  - the current tier (elided: left out of the instructions; soft:
    adjusts occasionally; strong: adjusts consistently),
  - the low end of the 90% credible interval (the model is 90%
    confident the true rate is at least this high),
  - the average rate (how often conversations tend to show this
    bias), and
  - the effective sample size (how many conversations' worth of
    evidence backs it).

  Biases marked "in prompt" are the ones
  actively shaping responses in this conversation. Hover any tier or
  "in prompt" badge for a one-line explanation of what it means.
  Biases never
  flagged in any analyzed conversation show "no
  evidence" instead of a number. Rows with at least
  one observation show a "View N observations" toggle: clicking
  it lists every conversation flagged for that bias,
  with the analysis reasoning quoted underneath. The conversation
  title is a link: clicking it opens that conversation and closes
  the window.
- **Recently processed conversations.** The latest conversations
  the analysis has processed. Click any conversation to expand and
  see the
  individual observations it found.
- **Per-observation drill-down.** For each observation, the
  bias name, the confidence level the analysis reported, and the
  reasoning it gave. The reasoning quotes the specific message
  it considered evidence.

## How the math works

The analysis is itself an AI model, and it has the same weaknesses
it hunts for in you - it can see patterns in random noise (the
clustering illusion) and draw strong conclusions from a tiny sample
(the law of small numbers). The math is designed
defensively around this.

- Each conversation contributes one weighted probability per
  bias. If several findings in the same conversation point at the
  same bias, they combine into one instead of stacking.
- Across conversations, everything combines into one running score
  per bias, with recent evidence
  counting more: evidence loses half its weight every 60 days.
- The starting point is deliberately conservative: equivalent to ten
  "no bias observed" conversations added ahead of any
  real evidence. The first few real observations cannot move
  the score far.
- The threshold for joining the system prompt is the LOW end of the
  90% credible
  interval - not the average. A high average with wide uncertainty
  (which is what the clustering illusion looks like) doesn't
  cross the threshold. A bias surfaces only when the estimate is
  high AND the uncertainty is narrow.
- A hard floor on effective sample size means no bias can
  surface from fewer than five conversations' worth of evidence,
  regardless of how clear the signal looks.

Three tiers:

- **Elided** - not enough evidence; the bias doesn't appear in
  the system prompt at all.
- **Soft** - some evidence; the assistant occasionally surfaces a
  contrary view.
- **Strong** - sustained evidence; the assistant consistently
  surfaces a contrary view.

If more than four biases pass the threshold, the four with the
strongest evidence
join the system prompt; the rest stay visible in the window but
don't crowd the prompt.

## How the system adapts to your reactions

Each time the analysis processes a conversation, it also records
how you reacted to the compensation the assistant
tried. Three outcomes per bias that was in the system prompt during
that conversation:

- **Affirmed** - you engaged positively with the compensation
  (acknowledged the contrary view, thanked the assistant for the
  correction, etc.).
- **Pushed back** - you explicitly rejected the compensation
  ("stop hedging", "just answer the question", "I don't need
  alternatives", etc.).
- **Neutral** - no clear signal either way.

Hover any reaction badge in the window for a one-line reminder
of what the outcome means and how it shifts the thresholds.

Those reactions accumulate into a per-bias feedback score that
shifts the surfacing thresholds slightly: biases you keep
affirming surface sooner, and biases you keep pushing back on
surface
later. The shift is bounded (at most 10 percentage points either
way) so a single bad day cannot hide a real pattern. The score
starts with the same conservative starting point as above, so a
single strong reaction can't dominate it.

When a conversation you have open was analyzed in the past, its
reactions are visible in the
window alongside the observations. The evidence table also has a
per-bias feedback column. The score also
appears in the window's footer.

## Privacy

The bias profile lives in your Supabase project. The analysis only
reads conversations already stored there; nothing leaves your
project beyond the model calls Nak already sends to Venice for
chat. If you delete a conversation, its observations are deleted
with it.

There is no on/off toggle: the feature always runs.

## Related

- [Intuition](./intuition.md) - Nak's subconscious read of the
  current conversation. A related feature that works the same way.
- [Settings](./settings.md) - the general settings window.
