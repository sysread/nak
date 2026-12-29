# Grocery list

The **Groceries** tab lives in the conversation drawer (the panel
that lists your conversations), just above the Cookbook's Recipes
tab ([Cookbook](./cookbook.md)). It is a shopping list built to be
driven one-handed from your
phone in the store aisle. It has two parts:

- the **sidebar** lists every item you've ever added,
  alphabetically, with a search box and two filters: status
  (All / On list / Acquired - things you've marked off as bought)
  and section.
  - The sidebar groups items under two headings: **Staples** (items
    you added yourself) comes first, then **Ingredients** (items
    that came from recipe checkboxes, hidden until you tick
    **Show recipe ingredients**).
  - Each row has a checkbox:
    checked means it's on the current shopping list, so restocking a
    past purchase is just "search it, check it". Searching a name
    you've never bought offers add actions instead (see below).
- the **main panel** shows the current shopping list itself, grouped
  by store section - that's where you add, edit, check things off,
  and manage sections.

The list fills two ways: ingredient checkboxes on recipes, and
direct adds.

## Adding from a recipe

Open any recipe in the [Cookbook](./cookbook.md) - every ingredient
row carries a checkbox, and
tapping anywhere on the row (the box or the ingredient text)
toggles it. Checking one puts that ingredient on the grocery list
with the quantity exactly as the recipe writes it; unchecking it
removes it
from the list.
An **Add all to grocery list** button above the recipe
checks everything at once (items already on the list are left
alone). The recipe's name shows under the item in the list - the
label always shows the recipe's current name, so renaming the
recipe never
leaves a stale label
behind.

Every ingredient you check gets its own permanent entry for that
recipe: file this recipe's "corn" into Frozen once and it
lands there every time you cook the recipe again, even after
unchecking or buying it. The same ingredient name in a different
recipe (or added by hand) is a separate entry with its own section -
the canned corn for the chowder and the fresh corn for the salad
keep their own remembered sections.

The first time an ingredient goes on the list, the app files it
into one of your sections for you, reading the recipe to tell
forms apart (the chowder's corn is canned; the salad's is fresh).
The ingredient's checkbox spins briefly while that happens - the
item is already on the list, in Other (the holding section for
unfiled items), and hops into its section a
moment later. If no section fits, it stays in Other. Any section
you set yourself sticks permanently; the app never second-guesses
you.

Two things to know:

- The checkbox means "this is on my list right now." Removing the
  item from the list (or checking it off during a shopping trip)
  unchecks it on the recipe too; re-checking it puts the same item
  back on the list, in its remembered section, with the recipe's
  current quantity. Items revived from anywhere else (the sidebar,
  the Acquired section, or by asking the assistant - see
  [Asking the assistant](#asking-the-assistant) below) reuse their
  previous
  quantity.
- **Editing a recipe removes its renamed or deleted ingredients
  from the list.** A renamed ingredient's old entry is deleted, and
  the new name starts fresh next time you check it (filed by
  section as usual). Unchanged names keep their entries and
  sections. Quantity-only changes remove nothing, and recipe
  bookmarks (the "upcoming" flag) and star ratings (both Cookbook
  features) never touch the list.

## Adding directly

The **Add to list** input at the top of the main panel searches
your staples - items you've added by hand before - as you type.
The input stays pinned at the top of the panel while you scroll
(except during a shopping trip, when it scrolls away to give the
list the full screen).
Pick a suggestion to put that item back on the list; it keeps its
section, note, and photo from last time. If you keep variants of
the same thing (say, canned and fresh corn as separate items with
different notes and sections), each shows as its own suggestion,
with its section in grey so you can tell them apart. Recipe
ingredients don't appear here - they're managed from their recipes.

Above the suggestions sit two create actions:

- **Add "..." (Other)** - the dots stand for the name you typed -
  always available (press Enter, or tap
  it):
  the item lands unfiled in the Other section card, for you to file
  yourself. This is also how you add a second item with the same
  name (say, canned and fresh corn as separate items) - including
  when a recipe's ingredient shares
  the name; your own item and the recipe's stay separate.
- **Add "..." (Auto)** - shown when the name doesn't match one of
  your own items: the item lands in Other and then hops into
  the section the app picks for it a moment later, judging by your
  own sections and what you've filed where. While it's deciding, a
  small spinner turns next to the item's name. If it can't decide,
  the item just stays in Other. Filing it yourself - today or years
  from now - always wins and is never overwritten.

The same pair appears in the sidebar when a search matches nothing.

## Shopping

The list shows one card per store section - **Other** always
first (it's the holding section for unfiled items: new adds and
recipe ingredients land there
until you file them), then your sections in your order. The section
name is the card's title and items stack one per row inside it,
alphabetically by name. Sections with nothing on the list stay
hidden until you tick **Show empty sections** at the top - handy
when you're filing items and want the full store layout. Every item
on the list carries a check mark - as you put things in your cart,
tap the row to mark it off. Marked-off items drop into the greyed-
out **Acquired** section at the bottom; during a shopping trip (after
you tap **Start shopping**, described below) they
go into **In cart** instead. Both stay collapsed until you open
them. The Acquired section keeps everything you've marked off,
past trips included.
Tap an acquired item again to put it
back on the list (the sidebar's checkbox unchecks to match).

The response to a tap is immediate: the row leaves its card the
moment you tap, and a small spinner turns where its check mark was
until the save finishes on the server - on a slow connection you
can keep checking off other items without waiting. During a
shopping trip the departure gets a short visual confirmation: the
checked-off row fades out while the rows below it slide up to fill
the space, and the item fades in at its new spot in **In cart** -
so you can tell the tap landed on the right row and the item moved.
Outside a trip the move stays instant. Tapping a row
that's still saving does nothing (the app won't record a second
purchase for a row that's mid-save); if a save fails, the row snaps
back and
a one-line error appears at the top of the panel.

Each row reads top to bottom: the item **name** on its own line,
then a smaller grey line under it with the count and unit, your
note, and the recipe the item came from (each part separated by a
small dot).
Both lines wrap onto as many screen lines as they need, so a long
name or
a wordy note is never cut off mid-word - the name in particular is
always shown in full.

Tapping anywhere on an item's row marks it off - the whole row is
the tap target, not just the check mark, so a thumb in a store
aisle can't miss. To edit instead, tap the pencil at the row's
right edge: name, count, unit, a free-form note, its section, and
an optional photo (handy for "this exact brand" label shots).
Delete lives in the same editor.

To move an item to a different aisle card, **press and hold the
row for about a second** (on devices that can vibrate, a small
vibration confirms the
lift): the row lifts - outlined, shadowed, visually raised
off the list - and while you hold, slide your finger onto another
section's card (the target card highlights) and release. The item
is filed there and keeps that section from then on. This works
from the In cart section too, mid-shop. Letting go anywhere else
puts the row back unchanged - a lift never toggles or files
anything unless you drop it on a section card.
With a mouse, drag the row
onto the card directly. (Sections are reordered separately - see
[Sections](#sections) below.)

To rearrange whole sections right in the list - say, to match the
order you walk the aisles - tick **Show empty sections** first: each
section card's title bar then grows a drag handle on the left. Drag
(or press-and-hold, then slide, on a phone) to where the colored
drop line
shows, and release. The handles only appear when all sections are
visible - otherwise a drag could land in a hidden section you can't
see.

## Shopping trips

Hit **Start shopping** (top of the main panel) when you walk into
the store. From then on, everything you mark off drops into the
**In cart** section just below your list, so you can see the current
trip's haul at a glance - re-check anything to put it back on the
list. Hit **Finish shopping** when you're done (or just forget - a
trip ends automatically at midnight), and the cart's contents settle
into the acquired history. When no trip is running, the In cart
section shows a short hint and stays empty.

## Sections

Click **Sections** at the top of the main panel to manage your store
sections: add new ones, rename or delete (a deleted section's items
move to Other), and drag rows to match the order you walk the store.
**Other** is permanent - it's where anything without a section lands.
A fresh account starts with a canned set (Produce, Bread, Deli,
Meats, Dairy, Frozen, Snacks, Pantry, Beverages, Household); change
them freely.

## Asking the assistant

You can drive the list by talking. In any conversation, ask things
like *"what's on my grocery list?"*, *"add flour and butter to the
list"*, *"take the eggs off"*, or *"move the flour to Baking and
make it 2 kg"*. The assistant reads, searches, adds, removes, and
edits list items - including filing them into sections when you
name one ("add cilantro to Produce").

Three behaviors worth knowing:

- **Adding reuses what you have.** If the item is already in your
  history (it appears in the sidebar), the assistant puts that one
  back on the list -
  its section and past purchases stay attached - instead of
  creating a duplicate. Saying it twice is harmless; items already
  on the
  list are just reported as already there. Items the assistant adds
  get
  the quantity you asked for ("add 2 kg flour"), or the item's
  previous quantity when you didn't name one.
- **The assistant never adds a recipe's ingredients.** Recipe
  ingredients come from the checkboxes on the recipe in the
  Cookbook, so the names and amounts always match what the recipe
  says - ask the assistant and it will point you there.
- **The assistant never checks things off.** Tapping a row to mark
  it bought is yours alone - your purchase history records only
  what you actually put in the cart. The assistant can remove an
  item (no purchase recorded), but marking it purchased is a tap
  you make yourself.

## Where to go next

- [Cookbook](./cookbook.md) - the recipes the ingredient checkboxes
  come from.
- [Settings overview](./settings.md) - the Settings window tour.
