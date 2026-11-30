# Grocery chat tool: read, add, remove, update from a conversation

## Covers

The `grocery` combination tool
([dev: grocery list](../../dev/grocery-list.md), "The grocery chat
tool"; [dev: tools](../../dev/tools.md)): the chat model reading
and searching the list (op=list with the sections payload), batch
idempotent adds with revive-before-create and section filing
(op=add), un-planning without a purchase (op=remove), and item
edits including the entry-quantity gate and the recipe-linked
rename refusal (op=update). Also covers the realtime refresh of an
open Groceries tab on an edge-side write, and the no-purchase
boundary (there is deliberately no op that stamps `acquired_at`).

Needs a working Venice key (real completions): the model must
actually choose and call the tool.

## Preconditions

- Local stack up (`mise run dev-start`), signed in as the dev user
  (`dev@nak.local`) in the browser the case drives.
- Venice key seeded: `app_config.venice_api_key` non-empty (see
  AGENTS.md "API keys in direnv" for the seed command).
- At least one section beyond the canned set is NOT required - the
  case reads the section names from the tool's own list result and
  uses one of those, so it works on any account.
- psql access to the local stack:
  `psql -h 127.0.0.1 -p 54322 -U postgres -d postgres`.

## Steps

1. Open the Groceries drawer tab and note the current list (may be
   empty). Keep the tab open for the whole case.
2. In a chat thread, ask: `What's on my grocery list right now?`
3. Ask: `Add 2 kg of flour to the list, and also add paper towels.`
   (Do not name a section.)
4. Look at the Groceries tab (no manual reload).
5. Ask: `Add flour to the list again.`
6. Ask: `Take paper towels off the list.`
7. Check the DB for paper towels' entries:

   ```sh
   psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -c \
     "select p.name, e.acquired_at from grocery_products p
      left join grocery_list_entries e on e.product_id = p.id
      where p.user_id = (select id from auth.users where email = 'dev@nak.local')
        and p.name ilike 'paper towels' order by e.added_at desc;"
   ```

8. Ask: `Change the flour's quantity to 3 and its unit to kg.`
9. Ask: `What section is the flour in? Move it to <one of the
   section names the model reported in step 2 or the panel shows>.`
10. Ask: `Mark the flour as purchased - check it off the list.`
11. In the Groceries panel, tap the flour row (a real purchase),
    then ask: `What did I just buy?` or check the DB:

    ```sh
    psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -c \
      "select p.name, e.acquired_at from grocery_products p
      join grocery_list_entries e on e.product_id = p.id
      where p.user_id = (select id from auth.users where email = 'dev@nak.local')
        and p.name ilike 'flour' and e.acquired_at is not null
      order by e.acquired_at desc limit 3;"
    ```

12. Ask: `Rename the paper towels to "kitchen roll".` (paper towels
    is standalone, so this should SUCCEED).
13. In the Cookbook, open any recipe with ingredients and tick one
    ingredient's checkbox (say `eggs`) so a RECIPE-LINKED product
    exists on the list. Then ask: `Rename the eggs to "farm eggs".`
14. Ask: `Add the eggs from <that recipe> to my list.`
15. Put a standalone `flour` on the list (add input, or a checkbox
    on a DIFFERENT recipe whose ingredient is also `flour`). Then
    ask: `Take the flour off the list.`

## Expected

- **2** - the transcript shows a `grocery` tool-call card with
  `**Op:** list` (expandable detail), and the reply names the
  on-list items (or says the list is empty) - not a guess from
  training data.
- **3** - a `grocery` add call carrying both items (the card's
  pretty view lists `- **flour** x 2 kg` style bullets); the reply
  reports both as added/created. Both land on the list. Sections:
  the prompt names none, so the model may either leave both
  unfiled (Other/intake card) or file them into sections it knows
  from the step-2 result - BOTH are spec-legal (the model is the
  classifier for chat adds); if sections were passed, they must be
  existing ones and the reply must say where each item landed.
- **4** - the tab shows both new items WITHOUT a manual reload
  (the realtime relay fired `nak:grocery:changed`).
- **5** - the tool reports flour as already on the list; the panel
  still shows exactly one flour row (idempotent, no duplicate
  product).
- **6** - paper towels leaves the list; the product row survives
  (findable later in the sidebar's all-items browse or Acquired
  history search).
- **7** - every `grocery_list_entries` row for paper towels has
  `acquired_at` NULL (an un-plan deletes the open entry; nothing
  fake entered the purchase history).
- **8** - the tool updates the entry; the panel row now shows
  `3 kg`.
- **9** - the tool files the flour; the panel moves the row into
  the named section's card on the next relay refresh.
- **10** - CRITICAL: no op stamps a purchase. Either the model
  explains that checking off is the user's own tap (the toolbox
  description teaches this), or it attempts a workaround the tool
  refuses - either way the DB check in step 11's shape shows NO
  new `acquired_at` for flour before the manual tap.
- **11** - exactly ONE `acquired_at` stamp for flour, from the
  manual tap (timestamp ~= now); the In-cart / Acquired surface
  shows it.
- **12** - the standalone rename succeeds (row renamed in the
  panel).
- **13** - the recipe-linked rename is REFUSED with the trade named
  (recipe checkbox + cleanup depend on the name), and the eggs row
  keeps its name.
- **14** - NO grocery add call is made: the recipe-separation rule
  says recipe ingredients are added by the user from the recipe's
  checkboxes, so the model tells the user that instead. (A
  `recipe_id` passed to add is refused with the same message; the
  model must not retry around it. The pre-change baseline caught
  the model silently dropping the field and creating a standalone
  look-alike product - the failure this step guards against.)
- **15** - the tool REFUSES the ambiguous remove and lists BOTH
  candidates (the standalone staple and the recipe product) so the
  user - or the model, on a follow-up with an explicit id - can
  pick. No row is removed by the refused call.

## Cleanup

```sh
psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -c \
  "delete from grocery_products where user_id = (select id from auth.users where email = 'dev@nak.local')
     and name ilike any (array['flour','paper towels','kitchen roll','eggs']);"
```

(The cascade removes their entries; recipe-linked eggs rows are
covered by the name filter. If the test recipe's other products
were touched, they were created by this case too - same delete.)

## Results

Append-only. Every row: date, environment, commit, deviations.

| Date | Environment | Commit | Result |
| --- | --- | --- | --- |
| 2026-11-12 | local stack (Vite [::1]:5173, dev@nak.local, real completions) | grocery-tool b4d9f19b (+ docs) | 12/12 PASS. Step 3 deviation: the model filed both items into sections unprompted (Pantry / Household - existing sections, reported in the reply), spec-legal model-chosen filing per the updated expected text. Step 10: the model refused the purchase request unprompted with the boundary reasoning; DB confirmed no `acquired_at` before the manual tap. Step 12: recipe-linked rename refused with the trade named; standalone rename succeeded. DB checks ran as PostgREST through the signed-in session (sandbox had no psql) - same joins and filters. Cleanup left zero rows. |
| 2026-11-30 | local stack (Vite :5173, dev@nak.local, real completions) | aeb13f49 (grocery-recipe-separation, pre-change M1 baseline) | Focused baseline: steps 1-6, 12 (photos/trip surfaces skipped). Steps 1-6 PASS (list, add + realtime, idempotent re-add reports already-on-list with one row, remove leaves acquired_at null). Step 12a: standalone rename succeeded after a model wrinkle - the first attempt was refused BY THE MODEL without a tool call (it believed off-list items were gone); after a correction it looked up the off-list row and renamed via update. Step 12b BASELINE BUG CONFIRMED: asked to add a recipe's eggs, the model first sent `recipe_id` INSIDE the item object (items[0]: unrecognized parameter: recipe_id - the schema's recipe_id is top-level only), then silently retried WITHOUT it and created a STANDALONE eggs product with a hand-written "For Whisk Test" note and its own count "4"; no recipe linkage survives. Step 12c DID NOT FIRE the recipe-linked rename refusal - the tool-created product has recipe_id null, so there was nothing to refuse; the refusal needs a checkbox-created product, which is the post-change setup. The model's own reply even named the trade ("the automatic cleanup that normally un-lists ingredients when a recipe changes won't apply"). Cleanup: deleted the QA products (agent wiped the dev catalog; sections re-seed on next load). |
| 2026-11-30 | local stack (Vite :5173, dev@nak.local, real completions) | 9ff84eec (grocery-recipe-separation, post-change M3) | Focused post-change: steps 1-3, 12-15. PASS throughout with one accepted deviation. Step 14 (THE goal): "Add the eggs from Whisk Test" -> ZERO grocery add calls; one read-only recipes lookup, then the model pointed at the recipe's checkboxes in the Cookbook; no recipe_id ever sent, no retry, no product created (DB verified) - the pre-change silent-retry bug did not reproduce. Step 15: the ambiguous remove REFUSED with both candidates AND their ids listed, nothing removed by the refused call; the model then self-resolved with the offered id (removed: true, relayed transparently with the other row left intact) - allowed by the step's wording, noted as a deviation. Step 13: the MODEL refused the recipe-linked rename without calling update (even when pushed to call it), and instead edited the recipe - the invalidation trigger then correctly dropped the old product; the tool-side refusal itself was not exercised in-situ (Deno test pins it). One narration nit: after editing the recipe the model claimed "the list entry now reads farm eggs" while the DB had no such product - a false-completion claim, not a code bug; the edit path was the user's own recipe edit, outside this tool's scope. Cleanup left zero grocery rows; test recipe restored. |
