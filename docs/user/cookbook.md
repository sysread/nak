# Cookbook

Nak's Cookbook is a personal store for recipes you want to keep on
hand. Recipes live in your Supabase project alongside your
conversations and memories, so they follow you across browsers the
same way the rest of your data does.

The cookbook is a staging area - ideal for collecting recipes you
find on the web and cleaning them up before you move them into
whichever app actually runs your kitchen (AnyList, Paprika, a
pinned browser tab). Nak isn't a shopping-list app; it's the place
where you ask Nak to fetch a recipe, edit out the prose, and
hand you a clean version to copy elsewhere.

## Opening the Cookbook

Two entry points:

- **The book icon in the sidebar footer.** Opens the full Cookbook
  panel: list of every recipe you've saved, with detail and edit
  panes.
- **The Recipes tab in the conversation drawer.** Shows the same
  list next to your conversations. Clicking a recipe in that list
  opens it in the Cookbook panel's detail view.

## Adding a recipe

**By hand**: click **+ New recipe**. Fill in a title, optionally a
source (a URL or a note about where the recipe came from), and the
recipe text in Cooklang (the plain-text recipe format, described
below). A live
preview renders as you type so you can check the structure. On a
wide screen the text and the preview sit side by side, each taking
half the panel. On a phone they share the space through **Edit** and
**Preview** tabs above the editor. Once saved, the
detail pane shows the source as a short labeled link - the source
name if you gave one, otherwise just "Source" - so a long URL never
stretches the line across the whole width.

**By chat**: ask Nak in chat. Say "Save this chicken piccata
recipe
to my cookbook" followed by the URL, or just paste the recipe text.
Nak saves it in Cooklang form. When Nak saves a recipe this way it
also sees a rendered preview of the result - the same view the
detail pane shows you - so it can catch and fix its own formatting
mistakes (a section that would render empty, a timer that would
drop off the list) before telling you it's done.

If Nak tells you it can't save a recipe, check that the recipe text
actually made it into the chat - Nak needs the ingredients and
steps to come from somewhere. Recipe titles are unique - asking Nak
to save "the same recipe" twice updates the existing recipe rather
than creating a second one.

## Format

Recipes are stored in [Cooklang](https://cooklang.org/docs/spec/), a
plain-text recipe format. The shape is readable at a glance:

```cooklang
>> servings: 4
>> source: NYT Cooking

Bring a large pot of @water{} to a boil. Season generously with @salt{}.

Add the @spaghetti{400%g} and cook until al dente - check the box,
but usually ~{8%minutes}.

Whisk @eggs{3} with grated @pecorino{60%g} in a #bowl{}. Crack plenty
of @black pepper{} in.
```

Three kinds of reference:

- `@ingredient{qty%unit}` - a named ingredient, optionally with a
  quantity and unit. Inside the braces, the `%` separates the
  quantity from the unit: `400%g` means 400 grams.
- `#cookware{}` - a piece of cookware (pot, bowl, pan).
- `~timer{30%minutes}` - a timer step.

Plus `>> key: value` metadata lines for things like servings, source,
and prep time.

Every timer also shows up in the recipe's **Timers** list. The list
opens with a **Total** that adds up all the timers, with each timer
listed under it as part of the breakdown. If any timer is a range
(`~{4-5%hours}`), the total is a range too. It is a plain sum, so
timers that run at the same time still count separately. If a timer's
length can't be read as a number, the total is left off and the
timers show as a plain list. Each timer is a link: tap it to jump to
the step it belongs to, which gets highlighted. Unnamed timers also
show the first couple of lines of that step beneath them.

Single-word references can omit the braces - `@salt` is the same as
`@salt{}`.

### Optional ingredients

Mark an ingredient as optional with a `?` right after the `@`:

```cooklang
Top with @?feta{50%g} and a little @?fresh dill{} before serving.
```

Optional ingredients show up in the ingredient list with an
*(optional)* tag, and the tag carries into the plain-text and
Markdown copies (see
[Copying for another app](#copying-for-another-app) below). In the
instruction text the ingredient keeps
your original wording - the sentence around it is where you say
"if using."

The `@?` marker is a Cooklang extension, not part of the core
format: other tools that support the extension read your optional
ingredients correctly.

### Sections and long steps

Long recipes (soups with a garnish, breads with a starter and a dough,
anything that runs past one phase) can be split into sections and
rendered with sub-headings under both the ingredients and the
instructions. Two forms work, pick whichever reads better to you:

```cooklang
== Soup ==
Simmer @lentils{200%g} with @onion{1} in @water{1%L}.
> simmer uncovered for the last hour.

# Finishing
Stir in @butter{2%tbsp} and serve.
```

- `== Section Name ==` is the standard form (also accepted by other
  Cooklang tools like CookCLI).
- `# Section Name` (with a space after `#`) is a markdown-style
  alias - handy if you're used to writing headers that way.
  `#cookware` with
  no space still means cookware, so the two don't collide.
- A heading only shows when at least one line sits under it. Don't
  use
  `#` for a note or callout: write the note as an ordinary line
  instead (e.g. `Note: at altitude, add 20 minutes`). `## Name` is
  not a heading either, and saving a recipe that uses one fails
  with an error; use `=== Name ===` for a heading inside a section.
- When the assistant saves a recipe, the save is refused if any
  part of the recipe would not show up. Refused cases: an empty
  heading; a `##` heading; a `--` stuck to a word (like
  `20--25 min` - a `--` glued to text starts a hidden comment that
  runs to the end
  of the line, so the text after it doesn't render; a line made of
  only dashes is different - that's the section reset described
  below); a recipe sent
  as one long line. It is also refused when
  something looks like recipe syntax but isn't: braces around a plain
  value (`{325°F}`), an unclosed brace, a stray `@`, an amount with two
  `%` signs, or a timer missing its `%` (`~{12-15 min}`, which would be
  left out of the Timers list). The assistant sees what went wrong and
  resubmits a fixed version.
- A line starting with `>` (followed by a space and the rest of the
  text) is a **continuation** of the previous step. Use it to break a
  long instruction across two or three lines in the source without
  fragmenting it in the rendered recipe. When rendered, plain
  continuation lines fold back into the step's prose, and a
  line starting with a markdown bullet (`-` or `*`) renders as a
  sub-list inside the step - handy for conditional instructions like
  "- **Juicier than usual:** use less water".

### Cookbook-style: ingredients listed first

Pure Cooklang puts ingredients inline in the instruction prose.
Cookbook-style recipes do it the other way around: list the
ingredients first, then write the instructions. Nak supports that shape
directly.

```cooklang
# Soup
@chicken thighs{1%lb}, bone-in for richer broth
@red lentils{1%cup} rinsed
@chicken broth{6%cups}

# Finishing
@fresh parsley{1/4%cup} chopped
@sumac{1%tbsp}

--

Add @chicken thighs{1%lb}, @red lentils{1%cup}, and @chicken broth{6%cups}
to the #crock pot{}.
> Cook on low for ~{6%hours}.

Ladle into bowls and top with @fresh parsley{1/4%cup} and @sumac{1%tbsp}.
```

- Any line that starts with `@` (leading spaces are fine) is an
  **ingredient declaration**. The ingredient goes into the ingredients
  list (grouped under its section heading), but the line itself is
  not
  numbered as an instruction.
- A line made up of only dashes (e.g. `--`, `---`) is a **section
  reset**. It ends the current `# Section` so the prose below it
  renders as a flat numbered instruction list without inheriting the
  last section heading.
- **The two styles can be mixed.** When declarations exist, the
  ingredient list shows only the declared lines - ingredients
  mentioned inside instruction
  prose are treated as cross-references, not as new ingredients, so
  they don't double-count.

## Jumping around a recipe

The detail pane shows a small **contents** box above the recipe with
links to **Ingredients** and **Instructions**. Click one to scroll
straight to that part - handy on a long recipe where the instructions
sit well below the ingredient list.

If the recipe uses sections (see "Sections and long steps" above), each
section shows as a sub-link under both Ingredients and Instructions, so
you can jump directly to "Finishing" or "For serving" without
scrolling past the rest.

The box only appears when there's more than one place to jump to - a
short recipe with just an ingredient list and a few steps doesn't get
one, since there's nothing to navigate.

## Following along while you cook

On the detail pane, click (or tap) any instruction step to highlight
it in your accent color - a visual
bookmark for the step you're on. Clicking another step moves the
highlight; clicking the highlighted step again clears it. The
highlight is local to your current view; switching to another recipe
clears it automatically, and nothing is saved to the server.

## The ingredients drawer (phones)

While you're reading a recipe on a phone, the top bar has a
clipboard-list button (left of the logs button). Tap it and a panel
slides in from the right listing the recipe's ingredients with
their amounts - one column, plain text, nothing to tap in it. The
amounts follow the Recipe scale control, so a recipe scaled to 2x
shows the doubled amounts. Close the drawer with the X or the
dimmed background.

Ingredient names written in the steps are underlined with a dashed
line on your phone. **Press and hold** one (about half a second) and
the drawer opens with that ingredient highlighted - "how much salt
was in this step?" without scrolling up and losing your place. One
ingredient is highlighted at a time, and closing the drawer clears
the highlight (open it from the button for an unhighlighted list).

The drawer is a reading aid only: it shows the recipe's own
ingredient list and never changes anything. Checking ingredients
off still happens on the recipe itself (see "Cooking mode" below
and the grocery-list checkboxes).

**Exception: while Cooking mode is on**, each ingredient in the
drawer grows a checkbox that marks it used. It's the same
check-off as the recipe's own checkboxes - check it in either
place and both stay in sync, and the "N of M used" counter
follows. Ticking the drawer's boxes never touches your grocery
list. When the cooking session ends, the checkboxes disappear and
the drawer goes back to plain text.

The feature is phone-only: on a desktop-sized window there's no
button, no underlines, and no drawer.

## Cooking mode

When you're actually cooking, click **Make this now** above the
rendered recipe. The ingredient checkboxes change meaning for that
recipe: normally they add the ingredient to your
[grocery list](./grocery-list.md); while cooking, checking one marks
it as **used** (the row gets a
strikethrough) instead, and a small "N of M used" counter
tracks your progress. The **Add all to grocery list** button hides
while cooking - the whole point is that checkbox taps stop touching
the list. Click **Done cooking** (the same button) to end the
session: the used marks clear and the checkboxes go back to
grocery-list duty.

While cooking you can also check ingredients off from the
[ingredients drawer](#the-ingredients-drawer-phones) - same marks,
same counter, and the recipe's own checkboxes follow along.

- **Tap fast, nothing gets lost.** Marks land the moment you tap
  and are saved in order, so checking off several ingredients in a
  row - or toggling one on and off quickly - keeps every tap you
  made. If a save can't finish (bad signal), the mark un-checks
  itself again and you can tap it once more - a failed save is
  never silent.
- **Each row is its own mark.** If the same ingredient appears in
  two sections (black pepper in a spice mix and again in the soup),
  checking one leaves the other alone. Outside cooking mode those
  rows still toggle the same grocery-list entry, since you only buy
  it once.
- **Progress survives interruptions.** The session follows your
  account, so a reload or your phone closing the app in the
  background mid-cook picks
  back up where you left off.
- **Several recipes can cook at once** - a main and a side each hold
  their own session, so you can work through both and each keeps its
  own progress.
- **Sessions end themselves.** A session expires at midnight, or
  after 6 hours - whichever comes first. The next morning the
  checkboxes have simply returned to grocery-list duty; nothing
  needs cleaning up.

The instruction-step highlight above works the same while cooking:
tap a step to mark where you are.

## Rating recipes

Each recipe carries an optional 1-5 star rating. New recipes start
unrated; the rating belongs on the "did this work?" pass after you
actually cook it.

- **In the detail pane**, click any star to set the rating. Clicking
  the highest currently-set star clears it back to unrated. The change
  saves immediately and lands in the recipe's history with an
  auto-generated message ("Rated 4 stars." / "Cleared rating.") so
  you can scan rating changes alongside content edits.
- **In the edit form**, the rating control sits between the source URL
  and the change-message field. The rating saves with the rest of the
  edit, so a single change-message covers the whole edit including
  the rating change.
- **Only you can rate.** The rating is your verdict on a recipe you
  cooked, so the model cannot write it - not when it edits a recipe,
  and not when it saves a new one. Ask Nak to set a rating and it will
  tell you to click the stars yourself. Every other part of a recipe
  is still fair game for it to edit.

Sort the list by rating with the **Sort** selector at the top of the
Recipes tab's list. Highest-rated recipes appear first, ties broken
by most-recent edit; unrated recipes sink to the bottom so the
sort is honest about which recipes you've actually tried.

The same selector also offers **A-Z**, which sorts the list by
title. Useful when you remember the name of a recipe but not when
you last opened it.

The list loads in pages as you scroll - the first batch of recipes
appears right away, and more load automatically as you reach the
bottom, so the list keeps loading as long as you scroll - older
recipes never stop appearing.
Switching the sort or the topic filter (see
[Filtering by topic](#filtering-by-topic) below) reloads from the top
in the
new order. Search is separate: typing in the box replaces the list
with the closest matches (it does not page), and clearing the box
returns to the scrollable browse list.

## Scaling a recipe

Cooking for a different number of people? The scale control on the
recipe's detail pane multiplies every ingredient amount for you:
**0.5x, 1x, 1.5x, 2x**, or **Custom...** for any amount up to 20x
(type a decimal like `2.5`; press Enter or the check mark to set
it, Escape or the X to cancel).

- **What scales:** the ingredient amounts, the servings line, and
  the amounts the recipe's grocery checkboxes add to your list.
  What never scales: the cook times (doubling a recipe doesn't
  double the bake), and amounts that aren't numbers ("to taste",
  "a pinch") or aren't written in Cooklang's amount syntax.
  Fraction symbols like ½ count as numbers - `1½ tbsp` doubles
  to `3 tbsp`.
- **The scale stays visible.** While a recipe is at anything
  other than 1x, the control is highlighted and a hint names the
  scale - so a recipe you scaled to 2x last month still tells you
  so today. Setting it back to 1x returns everything to the
  authored recipe.
- **Fractions stay honest.** Metric amounts (grams, liters) show
  the exact number. Cups, spoons, and counts snap to sensible
  cooking fractions; when a fraction had to be rounded, a small
  ~ badge appears next to it - hover it (or tap it on your phone)
  to see the exact amount.
- **Your grocery list asks first.** If items from this recipe are
  already on your grocery list when you change the scale, a small
  dialog asks whether to update their amounts to match. Saying no
  leaves them alone; if you uncheck and re-check the ingredient
  later, the new scale applies.
- **Copying asks too.** Copy as text or Markdown on a scaled
  recipe asks whether you want the original or the scaled version.
- **The assistant never sees the scale.** Nak reads and edits
  recipes at their authored size, so its edits and answers always
  match the recipe as written.
- **Only you can scale.** The scale is your cooking choice - the
  model cannot set it, and it never appears in the recipe's edit
  history. Changing it offline is disabled, like the other buttons
  that change your recipes.

## Marking recipes as "upcoming"

When you're planning your next grocery run, you can mark recipes as
**upcoming** - a bookmark for the things you plan to cook soon.
Upcoming recipes appear in an **Upcoming**
section at the top of the Recipes listing so you can scan "what's on
deck" without scrolling.

- **To mark a recipe**: open it in the detail pane and click the cart
  icon in the action bar (left of the pencil). The icon fills in and
  tints to your accent color to show the recipe is now bookmarked.
- **To unmark**: click the cart again. The recipe stays where it was
  in the list; only the bookmark goes away.
- **Where they show up**: in the **Upcoming** section at the top of
  the Recipes drawer tab, AND in their natural spot in the main list
  below. The duplication is intentional - you can see "what's coming
  up" at a glance without losing the recipe from its usual position.
  A small cart glyph appears at the right edge of upcoming recipes'
  rows in the main list too, so you can tell at a glance which of the
  regular entries are also bookmarked.
- **Position unchanged**: toggling the upcoming flag does NOT move
  the recipe to the top of the recency sort - the flag is a workflow
  bookmark, not an edit. The recipe stays in whatever spot the
  "Recent", "Rating", or "A-Z" sort puts it.
- **Manual clear**: the flag stays on until you turn it off. There
  is no automatic "reset at end of week" - turn upcoming off when
  you've shopped (or cooked) the recipe.

The upcoming flag is yours - it does not appear in the recipe's edit
history and the model does not toggle it on its own. It's a personal
"do not forget this for this shopping trip" marker.

Every recipe's ingredient rows carry checkboxes that add items
straight to the [grocery list](./grocery-list.md) - upcoming is
just the "planning to cook this" marker; you don't need to mark a
recipe upcoming to use the checkboxes. A tap
shows a small spinner until the item is saved, and quick double-taps
can't create duplicates; **Add all** waits for any tap that's
still saving to finish first. Tap items one by one, then tap
**Add all**, and nothing gets added twice.

## Favorites

A favorite is a long-lived bookmark for recipes you love and want
one click away - independent of "upcoming," which is the bookmark
for your next shopping trip. A recipe can be a favorite, upcoming,
both,
or neither.

- **To favorite a recipe**: open it in the detail pane and click the
  thumbs-up icon in the action bar (just right of the cart). The
  icon fills and tints to the accent color when the recipe is
  favorited.
- **To unfavorite**: click the thumbs-up again.
- **Where they show up**: in a **Favorites** section right below
  **Upcoming** and above the main listing. As with Upcoming, the
  favorited row ALSO continues to appear in its natural position in
  the main list, marked with a small thumbs-up glyph at the right
  edge of the row so you can spot favorites at a glance.
- **Position unchanged**: toggling favorite does not move the
  recipe in the recency sort - it's a bookmark, not an edit.

As with upcoming, the favorite flag is yours and the model does not
toggle it on its own.

## Back burner

The back burner is a hiding place for recipes you don't want in
your day-to-day list but don't want to delete - dislike them,
never cook them, or just not interested right now. Nothing is
automatic: a recipe only goes to the back burner when YOU put it
there. An unrated or never-cooked recipe is never demoted on its
own.

- **To put a recipe on the back burner**: open it in the detail
  pane and click the archive-box icon in the action bar (right of
  the thumbs-up). It disappears from the default **All recipes**
  list immediately.
- **To get it back**: two ways. Press the **Back burner** chip in
  the controls row (next to the sort picker) to browse everything
  you've hidden - the list header reads "Back burner" there - and
  open the recipe, then click the archive-box icon again. Or just
  search for it: search always finds back-burner recipes, chip or
  no chip.
- **What still works**: a back-burner recipe keeps its rating, its
  history, and its records. It still appears in **Upcoming** and
  **Favorites** if you marked it there. The model still sees it, so
  you can still ask about it.
- **Not deletion**: hiding is reversible with one click. The only
  thing a back-burner recipe loses is its place in the default
  list.

## Filtering by topic

Below the search box in the Recipes drawer, a **Topics** dropdown
narrows the listing to recipes about a particular ingredient,
cuisine, course, or technique - "chicken", "italian", "dessert",
"no-cook". A background job tags each recipe with up to six short
topics spanning those four dimensions as your cookbook grows;
the dropdown shows the topics you've collected so far, plus an
**untagged** row that filters to recipes the job hasn't reached
yet.

- **Each row shows a count.** `chicken (12)` means twelve recipes
  carry that topic; the untagged row's count is how many recipes
  are
  still waiting on the job.
- **Picking several topics combines them as either/or.** Picking
  "chicken" + "dessert"
  shows recipes tagged with either - useful for "what are my
  chicken or dessert options."
- **The filter narrows everything uniformly.** Upcoming, Favorites,
  the main listing, and any active search all narrow by the same
  rule, so "filter to italian" really means "italian
  everywhere on this tab."
- **The job focuses on PRIMARY ingredients.** It deliberately
  skips pantry staples (salt, oil, butter, garlic, common spices) -
  those are too ubiquitous to differentiate one recipe from
  another. Each recipe's tags name its main ingredient (the
  headline protein or
  vegetable), plus
  cuisine, course, and technique when each applies.
- **Cuisine is tagged generously.** Any dish with a cultural lean
  gets a cuisine tag, and a fusion dish gets one for each cuisine it
  draws on - Korean-Mexican tacos land under both "korean" and
  "mexican".
- **Tags are managed for you.** No manual tagging UI; any edit to a
  recipe re-queues it, and the job re-tags it on its next pass.
- **An edited recipe goes untagged until the job catches up.**
  Re-queuing clears the old tags immediately, so a recipe you just
  edited drops out of its topic filters and shows under **untagged**
  for a while - the job's sweep runs hourly. The tags come back
  on their own; nothing was lost.

The row of selected-topic chips below the dropdown carries the
active selection; each chip's × clears just that one tag, and a
"clear" link appears when
you have two or more selected.

## Photos

Each recipe can carry up to 12 photos that show as thumbnails at the
top of the detail pane, just above the servings line. Click any
thumbnail to open it full-size. In the viewer you can page between
photos with the on-screen arrows pinned to the left and right edges,
the Left/Right arrow keys, or - on a touchscreen - by swiping
left/right (pinch-to-zoom still works). Paging loops, so going past
the last photo wraps back to the first. Escape (or a click outside
the image) dismisses it.

Photos can also carry an optional **caption** (or label) - a short
note that renders in italics below the thumbnail in the strip and as
a caption beside the full-size image in the viewer. Captions also
become the photo's alt text and hover title, so screen readers and
mouse-hover tooltips pick them up. Captions are optional and don't
have to be unique - two photos on the same recipe can share the
same caption, or have none at all.

- **In the edit form**, the **Photos** field sits between the rating
  and the Cooklang source. Click **+ Add photo** to pick one or
  more files; each photo slot has small controls to move it left or
  right or
  remove it, and the **Caption** input under each photo lets you
  add or change the label. Images are downscaled to 2048 pixels on
  the long edge before upload, so a 12-megapixel phone photo doesn't
  bloat the recipe. Caption edits stay in memory until you click
  **Save** - the entire photo set (additions, removals, reorders,
  and caption changes) lands in one save with one change message,
  not one save per keystroke. A photo that was already added (earlier
  in this edit, or already on the recipe) is skipped, with a note
  under the photo grid saying so, instead
  of being added a second time. If an upload fails, an
  error line shows under the photo grid. Photo edits land in the
  History panel under the same change message as everything else in
  the save.
- **Asking Nak**: tell Nak which photos to add and it will
  attach them, optionally with a caption per photo ("attach the
  cookies photo with the caption 'finished plate'"). The photos
  must still be visible in this conversation (see
  [Attachments](./attachments.md) for that conversation's
  attachment list). Nak
  can
  also remove photos, reorder them, or set captions on photos
  already on the recipe when you ask. Each change lands its own row
  in the History
  panel with the message Nak wrote.

Captions and photos are captured by the History panel like every
other field: revert restores the exact photo set, order, and
captions that were on the recipe at the moment that version was
saved, even if you've added, removed, or relabeled photos since.

## Editing and deleting

- **Edit** from the detail pane. Changes save in place; the list
  reorders with the most-recently-edited recipe at the top.
- **Delete** from the detail pane. Confirmation is required and the
  delete is permanent - Nak doesn't keep a trash bin for recipes.
  The confirmation names the full cost: deleting a recipe also
  deletes its [Records](#records) log ("This deletes the
  recipe and its N records").

Every save you make in the app prompts you for a one-line **What
changed?** note. It's required and lands in the recipe's history so
you can scan past edits by intent rather than by content. Examples
of useful messages: `Imported from NYT Cooking`, `Doubled the
recipe`, `Fixed step 3 typo`, `Removed tahini per pantry note`.
(Saves Nak makes from chat skip the prompt: Nak writes the note
itself, as described under History below.)

## History

Every save creates a version. Each version is a frozen snapshot
of the title, source note, source URL, Cooklang, photos, and rating
at the
moment
of the save, plus the change message you wrote. Versions are kept
indefinitely - the cookbook is small and your edit log is the point.

Open the **History** panel at the bottom of any recipe's detail
pane to see the full edit log, newest first. Each row shows when
the version was saved and the change message. The latest row is
labeled **current** - what you're looking at on the page.

Click any past row to view that snapshot read-only. The recipe
above swaps to the version's content, and a banner at the top tells
you which version you're viewing. Two controls appear:

- **Back to current** returns you to the live recipe.
- **Revert to this version** rolls the recipe back: the live state
  becomes whatever the snapshot held. The revert itself is recorded
  as a new version (with its own change message), so a misclick is
  recoverable - just revert again to the version you came from.

Nak creates versions on its own too. When you ask Nak to
edit a recipe, it provides its own change message describing what
it changed and why; that message appears in the History panel
alongside your hand-written ones.

## Records

The History panel answers "what changed in the recipe?" The Records
section, right below it, answers "what happened when you cooked
it?" Each record is one dated entry in the recipe's cooking log: an
iteration ("crumb came out gummy, ferment longer next time"), an
observation, a success or failure, or an idea for a variation
("brown butter variant"). Records stick around even when the recipe
itself gets edited later - old records survive edits of the recipe.

Records live at the bottom of the detail pane. You can also ask Nak
to log a record during a cooking conversation ("log that I baked
this today and the crumb was gummy") and it lands here.

- **Adding**: click the **+** button in the Records header. A record
  is a date, Markdown notes, optional comma-separated tags, and an
  optional outcome: **Success**, **Mixed**, or **Failure**. Leave
  the outcome **Unclassified** when a bake doesn't need a verdict.
- **Rows**: newest first. Each row shows the date, the outcome
  chip, tag chips, and a one-line preview; click a row to read the
  full entry, with Edit, Export, and Delete underneath.
- **Filters**: date range, tag, and outcome narrow this recipe's
  log.
- **Search is cookbook-wide.** The search box searches every
  recipe's cooking log by meaning, not just the open recipe's. Hits
  from other recipes carry that recipe's title, and clicking one
  opens that recipe and highlights the hit in the results - so
  "failed rye bakes" becomes a multi-stop tour through your own
  notes. The search stays live as you hop between recipes; clear it
  to return to the log. While a search is live, the date and tag
  filters step aside (search
  results bypass them) and the outcome dropdown narrows the search
  instead.
- **Export**: the download button on an expanded row saves that
  record as a Markdown file. The header's download button saves the
  whole recipe plus its complete log as a ZIP. Export all ignores
  the filters and search on purpose - you always get the full log.
  Offline it packs whatever's already loaded, which can be a
  subset.
- **Offline**: records need the network to load, but a log you've
  already viewed this session stays readable offline. The add and
  edit controls grey out, the date/tag filters and the search button
  grey out (the
  search box itself stays clearable, which brings you back to the
  loaded log), and a log that hasn't loaded yet says so instead of
  looking empty.
- **Records hang off the recipe.** Deleting a recipe deletes its
  log with it - the delete confirmation says how many records it
  will take.

## Copying for another app

Three copy buttons on every detail pane:

- **Copy plain text** - a structured plain-text version (title,
  ingredients list, numbered instructions). This is what you want
  to paste into AnyList's "add multiple items" text area, or into
  any app that accepts "one ingredient per line".
- **Copy as Markdown** - the same structure rendered as Markdown,
  with headings, list bullets, a clickable source link, and cookware
  included. For pasting into a notes app (Obsidian, Notion, an
  Apple Note that renders markdown) or a GitHub issue. If you (or
  Nak) left formatting characters in the recipe text - asterisks
  for emphasis, links - they come through exactly as typed; Nak
  doesn't strip or rewrite them.
- **Copy Cooklang** - the raw source, for backup or for pasting into
  another Cooklang-aware app.

Nak doesn't send your recipes anywhere; the copy happens entirely in
your browser.

## Copying a recipe's ID

With a recipe open, a copy button (two overlapping pages) sits in
the top-right of the top bar, next to the logs toggle (the button
that opens Nak's [log drawer](./chat.md#the-log-drawer), the feed
of Nak's internal logs). It puts the
recipe's internal ID (a long unique code) on your clipboard.
Useful when some other tool needs to reference this exact recipe -
for example, an automation tool that works with your recipes
directly. The same
button
exists for [conversations](./threads.md#copying-the-conversation-id)
and [wiki articles](./wiki.md#copying-an-articles-id).

## Limits

- Recipe text is capped at 20,000 characters. A typical recipe
  runs 1-3 KB (about 1,000-3,000 characters), so the cap is
  comfortable even for long multi-stage
  breads. If you hit the ceiling, trim the prose - the ingredient
  references already carry the amounts, so trimming prose rarely
  loses information.
- Titles are capped at 160 characters.

## Related pages

- [Memory](./memory.md) - long-term notes Nak writes about you
  across conversations (different scope: a memory is something
  *about you*; a recipe is a thing you own).
- [Settings overview](./settings.md) - where the rest of your
  preferences live.
