/**
 * Tool registry - the list of every function the LLM can invoke in this
 * app, organised into named toolboxes, plus the helpers that turn those
 * boxes into wire-shaped payloads.
 *
 * Responsibility split:
 *   - Each chat tool has a `<tool>.schema.ts` carrying its name +
 *     description + parameters. The matching ToolDef is a
 *     `serverSideTool(schema)`: schema-only catalog metadata; the impl
 *     lives in the venice edge function and dispatch happens there.
 *   - This file composes them into named toolboxes (cooking, memories,
 *     always_on), resolves names to defs, and projects them into
 *     the OpenAI / Venice request shape.
 *   - The main-chat system prompt is assembled in `../chat/system-prompt.ts`,
 *     which imports the registry from here to render the dynamic tool
 *     catalog. Prose blocks and the catalog renderer live there, not
 *     here.
 *   - Nothing dispatches tools in the browser. The browser ships the
 *     wire `tools` array (via `buildToolList`) and the edge function's
 *     `performToolCall` runs the tool; the browser observes the result
 *     over the stream. The last browser-side dispatchers (the memory
 *     librarian fleets) migrated to the venice function.
 *
 * Every tool rides on every request (see `buildToolList` for why the
 * write tools are never withheld): the always_on toolbox carries the
 * read-only surfaces, the other toolboxes carry the writes. There is
 * no per-thread gate: the serving backend holds the model to
 * the declared tool list and silently drops a call to an undeclared
 * tool, and with a state-free system-prompt catalog naming every tool
 * the model knows the writes exist and sometimes calls one without
 * first flipping a gate - three times in a row on one thread, each
 * failure an empty completion the re-roll could not fix. Declaring
 * everything removes the failure class; prompt caching absorbs the
 * repeat cost of the larger tools array (Venice reports ~95% of the
 * prompt cached on the second request of a turn).
 *
 * Note on the user-facing `memoriesToolbox` defined here vs. the
 * agent-only memory toolboxes (both server-side now: the reflection
 * toolbox in supabase/functions/venice/agents/reflection.ts, the
 * memory-librarian toolbox in agents/_memory_librarian_tools.ts):
 * the agent sets
 * substitute `memory_invalidate` (soft-decay) for `memory_delete`.
 * Agents must not hard-delete on their own authority - they can only
 * decay confidence. The user-facing surface keeps hard-delete because
 * "forget X" is user-directed and unambiguous. Don't collapse the two.
 */
import type { ToolDef, OpenAIToolDef, Toolbox } from './types';

// --- Always-on tool schemas ------------------------------------------
// Schema-only registrations: every browser `execute()` is dead - tool
// dispatch happens in the venice edge function (see `./server_side.ts`).
// The schemas ride eagerly because the first-message critical path
// renders the catalog and ships the wire `tools` array.
import { memorySaveSchema } from './memory_save.schema';
import { memoryRecallSchema } from './memory_recall.schema';
import { conversationRecallSchema } from './conversation_recall.schema';
import { wikiRecallSchema } from './wiki_recall.schema';
import { contextSchema } from './context.schema';
import { webSearchSchema } from './web_search.schema';
import { updateTitleSchema } from './update_title.schema';
import { mathSchema } from './math.schema';
import { analyzeImageSchema } from './analyze_image.schema';
import { analyzePdfPageSchema } from './analyze_pdf_page.schema';
import { askUserSchema } from './ask_user.schema';

// --- Write-toolbox + remaining always-on tool schemas ----------------
// Same schema-only story as above. Tools split across always-on (read
// paths) and the write boxes; toolbox membership is a prompt-catalog
// grouping, not a dispatch or wire concern.
import { memorySearchSchema } from './memory_search.schema';
import { memoryDeleteSchema } from './memory_delete.schema';
import { memoryReaffirmSchema } from './memory_reaffirm.schema';
import { memoryDoubtSchema } from './memory_doubt.schema';
import { memoryGetSchema } from './memory_get.schema';
import { memoryRelateSchema } from './memory_relate.schema';
import { memoryUnrelateSchema } from './memory_unrelate.schema';
import { conversationSearchSchema } from './conversation_search.schema';
import { conversationGetSchema } from './conversation_get.schema';
import { recipesSchema } from './recipes.schema';
import { recipePhotosSchema } from './recipe_photos.schema';
import { recipeRecordsSchema } from './recipe_records.schema';
import { grocerySchema } from './grocery.schema';
import { researchDocsSchema } from './research_docs.schema';
import { wikiSchema } from './wiki.schema';
import { wikiLibrarianSchema } from './wiki_librarian.schema';
import { recordsSchema } from './records.schema';
import { recordFileAttachSchema } from './record_file_attach.schema';
import { recordFileRemoveSchema } from './record_file_remove.schema';
import { recordLinkCreateSchema } from './record_link_create.schema';
import { recordLinkDeleteSchema } from './record_link_delete.schema';
import { followupsSchema } from './followups.schema';
import { docsSchema } from './docs.schema';
import { imageSchema } from './image.schema';
import { skillsSchema } from './skills.schema';
import { rulesSchema } from './rules.schema';
import { feedbackSchema } from './feedback.schema';

// `serverSideTool` wraps a schema into a ToolDef whose execute() throws
// - the browser ships catalog metadata only; every dispatch happens in
// the venice edge function. The last browser-side dispatchers (the
// memory-librarian fleets) migrated server-side, so every ToolDef here
// is schema-only. See `./server_side.ts`.
import { serverSideTool } from './server_side';

// --- Schema-only always-on tools ------------------------------------
// The eager always-on surfaces whose dispatch is server-side. Each is
// a serverSideTool: catalog metadata for the wire payload, a throwing
// execute() that fires only if a regression re-routes dispatch
// browser-side. The rest are referenced only by `alwaysOnToolbox`.
const memoryRecall = serverSideTool(memoryRecallSchema);
const conversationRecall = serverSideTool(conversationRecallSchema);
const wikiRecall = serverSideTool(wikiRecallSchema);
const contextTool = serverSideTool(contextSchema);
const webSearch = serverSideTool(webSearchSchema);
const updateTitle = serverSideTool(updateTitleSchema);
const math = serverSideTool(mathSchema);
const analyzeImage = serverSideTool(analyzeImageSchema);
const analyzePdfPage = serverSideTool(analyzePdfPageSchema);
const askUser = serverSideTool(askUserSchema);

// --- Write-toolbox wrappers ------------------------------------------
const memorySearch = serverSideTool(memorySearchSchema);
const memorySave = serverSideTool(memorySaveSchema);
const memoryDelete = serverSideTool(memoryDeleteSchema);
const memoryReaffirm = serverSideTool(memoryReaffirmSchema);
const memoryDoubt = serverSideTool(memoryDoubtSchema);
const memoryGet = serverSideTool(memoryGetSchema);
const memoryRelate = serverSideTool(memoryRelateSchema);
const memoryUnrelate = serverSideTool(memoryUnrelateSchema);
const conversationSearch = serverSideTool(conversationSearchSchema);
const conversationGet = serverSideTool(conversationGetSchema);
const recipes = serverSideTool(recipesSchema);
const recipePhotos = serverSideTool(recipePhotosSchema);
const recipeRecords = serverSideTool(recipeRecordsSchema);
const grocery = serverSideTool(grocerySchema);
const researchDocs = serverSideTool(researchDocsSchema);
const wiki = serverSideTool(wikiSchema);
const wikiLibrarian = serverSideTool(wikiLibrarianSchema);
const records = serverSideTool(recordsSchema);
const recordFileAttach = serverSideTool(recordFileAttachSchema);
const recordFileRemove = serverSideTool(recordFileRemoveSchema);
const recordLinkCreate = serverSideTool(recordLinkCreateSchema);
const recordLinkDelete = serverSideTool(recordLinkDeleteSchema);
const followups = serverSideTool(followupsSchema);
const docs = serverSideTool(docsSchema);
const image = serverSideTool(imageSchema);
const skillsTool = serverSideTool(skillsSchema);
const rulesTool = serverSideTool(rulesSchema);
const feedbackTool = serverSideTool(feedbackSchema);

/**
 * Always-on toolbox. The read-only surfaces every request carries.
 *
 * The principle: every read-only surface lives here. Reads are
 * idempotent and cheap; when they shared the gate with the writes,
 * the model judged a toolbox toggle too expensive for a one-off
 * lookup and answered from training data instead - in particular
 * passing over memory_search even when the user had explicitly asked
 * what Nak remembered.
 *
 * Members in catalog order:
 *   - `context` - the umbrella recall tool that searches all three
 *     persistent layers (memories, prior conversations, wiki) in
 *     parallel and returns a works-cited index: memory facts verbatim
 *     plus related conversations and wiki articles by id. PREFERRED
 *     first step when the model wants broad context on the user; the
 *     per-layer recall tools below stay as targeted drill-downs.
 *   - `memory_recall`, `conversation_recall`, `wiki_recall` -
 *     per-layer recall passes, each running an LLM sub-agent that
 *     returns a synthesized note from one store. The targeted,
 *     more-expensive drill-down tier above the deterministic `context`
 *     survey; first-line picks when the model already knows which
 *     layer it wants a considered read of.
 *   - `memory_search` - direct semantic search over the user's
 *     long-term memories. Returns rows with ids so the model can
 *     hand them to the write tools.
 *   - `conversation_search` - direct semantic search over prior
 *     conversation titles + summaries.
 *   - `conversation_get` - primary-key fetch of one prior thread
 *     (title, summary, windowed transcript) once the model knows the
 *     id, from a search hit or an auto-injected context block. The
 *     conversation-layer counterpart to the wiki get op.
 *   - `wiki` search op - semantic search over the user's flat wiki
 *     (encyclopedic articles about topics in their life). Articles
 *     are never auto-injected; this and the two reads below are the
 *     only paths to reach them.
 *   - `wiki` list / get ops - alphabetical projection and
 *     primary-key body fetch for the wiki. Same shape as the
 *     recipe pair below; together they let the model survey wiki
 *     shape and read a specific article without paying for a
 *     vector search when it already knows the id.
 *   - `records` list / get / search ops - read paths
 *     for wiki records (dated entries linked to an article: the
 *     topic's journey, vs the article body's current state).
 *     The list op walks one article's timeline, the get op
 *     fetches one by id, the search op runs semantic search
 *     across every article's records. Reads ride always-on like
 *     the wiki reads; the record writes ride the same `records`
 *     combo from the `wiki` toolbox alongside the article writes.
 *   - `recipes` list / get ops - browse and fetch the user's
 *     saved recipes.
 *   - `recipe_records` list / get / search ops - read paths for
 *     the cooking log (dated records attached to a recipe: what
 *     happened when the user cooked it, vs the recipe's cooklang
 *     current state). The list op walks one recipe's timeline,
 *     the get op fetches one by id, the search op runs semantic
 *     search across every recipe's records. Reads ride
 *     always-on like the recipe reads; the record writes ride the
 *     same `recipe_records` combo from the `cooking` toolbox
 *     alongside the recipe writes.
 *   - `research_docs` - bounded sub-agent that answers
 *     meta-questions about Nak itself by reading the bundled
 *     in-app help corpus.
 *   - `web_search` - sub-completion against Venice's live web
 *     search; the only path search results reach the main model.
 *   - `update_title` - rename the conversation; fires from the
 *     very first turn so a fresh thread gets a real title.
 *   - `analyze_image` - vision sub-completion against an image
 *     attached anywhere in the thread.
 *   - `analyze_pdf_page` - the same, against one rasterized page of
 *     a PDF attached anywhere in the thread. Covers what the text
 *     layer can't: scans, charts, diagrams, layout.
 *   - `ask_user` - pose a clarifying multiple-choice question to the
 *     user instead of guessing intent. The chat-loop suspends after
 *     this call lands; the next round starts when the user submits an
 *     answer via the AskUserCard UI. Always-on because the model
 *     should be able to reach for it as a clarification reflex on
 *     the very first turn.
 */
export const alwaysOnToolbox: Toolbox = {
  name: 'always_on',
  description:
    'The umbrella `context` recall, the three per-layer ' +
    'recall tools, and read-only surfaces (search across ' +
    'memories / conversations / wiki; plus get for memories, ' +
    'conversations, and wiki) ' +
    'plus math (strict arithmetic evaluation), web search, ' +
    'update_title, analyze_image, analyze_pdf_page, and ask_user. ' +
    'Recipe browsing lives in the recipes combination tool and the ' +
    'cooking log in the recipe_records combination tool (both cooking ' +
    'toolbox); the grocery list lives in the grocery combination tool ' +
    '(grocery toolbox); Library reading lives in the docs combination ' +
    'tool (library toolbox); the wiki article log lives in the records ' +
    'combination tool (wiki toolbox) - their list/get/search ops are ' +
    'read-only.',
  tools: [
    contextTool,
    memoryRecall,
    conversationRecall,
    wikiRecall,
    memorySearch,
    memoryGet,
    conversationSearch,
    conversationGet,
    researchDocs,
    webSearch,
    updateTitle,
    analyzeImage,
    analyzePdfPage,
    askUser,
    math,
  ],
};

/**
 * Cookbook tools. The `recipes` combination tool (list / get / save /
 * delete) and the `recipe_records` combination tool (list / get /
 * search / create / update / delete) each carry their whole resource
 * surface - the read ops ride inside the combos rather than always-on
 * (one tool cannot be split across always-on and a write toolbox; the
 * skills precedent), and the always-on description points at them.
 * This toolbox also carries the photo combination tool.
 *
 * The toolbox description is catalog-visible (the catalog renders
 * toolbox descriptions and per-tool short descriptions, never full
 * tool descriptions), so it also carries the record-capture trigger:
 * the chat model logs a record when the user reports a cook, and the
 * short descriptions alone would not teach it when to reach for the
 * record create op.
 */
export const cookingToolbox: Toolbox = {
  name: 'cooking',
  description:
    'Read, save, edit, and delete recipes and their cooking logs ' +
    '(two combination tools: recipes = list / get / save / delete; ' +
    'recipe_records = list / get / search / create / update / ' +
    'delete); attach, remove, reorder, and label recipe photos ' +
    '(one tool, one op). When the user reports having cooked a ' +
    'recipe and how it went, log it with recipe_records op=create ' +
    'and say so in the reply.',
  tools: [recipes, recipePhotos, recipeRecords],
};

/**
 * Grocery list tools. The `grocery` combination tool carries the
 * whole list surface (list / add / remove / update) - reads ride
 * inside the combo rather than always-on, the skills/recipes
 * precedent (one tool cannot split across toolboxes).
 *
 * The toolbox description is catalog-visible (the catalog renders
 * toolbox descriptions and per-tool short descriptions, never full
 * tool descriptions), so it carries the reach-for-it trigger: the
 * model reaches for this tool whenever the user talks about their
 * grocery/shopping list. It also names the un-plan contract - the
 * one boundary the model must not cross (purchase history belongs
 * to the user's own check-offs) - because the short description
 * alone would not teach it.
 */
export const groceryToolbox: Toolbox = {
  name: 'grocery',
  description:
    'Read and edit the grocery list (one combination tool: ' +
    'grocery = list / add / remove / update). When the user ' +
    'mentions their grocery or shopping list, asks what is on it, ' +
    'or asks to add or remove items, use the grocery tool and say ' +
    'what changed in the reply. Removing is un-planning only - ' +
    'never record a purchase on the user\'s behalf.',
  tools: [grocery],
};

/**
 * Memory write tools. `memory_search` lives in the always-on set so
 * the model can find ids without a round-trip; this toolbox
 * carries the writes (create, update, delete) plus the volitional-
 * memory levers (reaffirm/doubt for graded confidence, relate/
 * unrelate for the memory-graph layer).
 *
 * Contrast with the agent-only memory toolboxes (the server-side
 * reflection toolbox; `memoryLibrarianToolbox` here), which swap
 * `memory_delete` for `memory_invalidate` and include `memory_search`
 * directly because agents don't have access to the always-on
 * registry. Agents operating on their own authority only get
 * soft-decay, not hard delete.
 */
export const memoriesToolbox: Toolbox = {
  name: 'memories',
  description:
    "Create, update, delete, reaffirm, doubt, and link the user's " +
    'long-term memories. Read paths (memory_search, memory_recall) ' +
    'are always-on; this toolbox carries the writes.',
  tools: [
    memorySave,
    memoryDelete,
    memoryReaffirm,
    memoryDoubt,
    memoryRelate,
    memoryUnrelate,
  ],
};

/**
 * Wiki toolbox - every chat-driven wiki write, articles and records
 * alike. Wiki reads (the `wiki` combo's search/list/get ops,
 * `wiki_recall`) and record reads (the `records` combo's
 * list/get/search ops) live in the always-on set; this toolbox
 * carries only the writes.
 *
 * Members, in catalog order:
 *   - `wiki_save` / `wiki_delete` - direct article
 *     CRUD. A chat turn's current thread is attached as the article's
 *     source automatically, so these omit the librarian-only
 *     `source_thread_ids` param.
 *   - `wiki_librarian` - delegate a multi-article maintenance task
 *     (merge duplicates, split or rewrite across several articles) to a
 *     read-then-plan sub-agent. Kept alongside the direct tools: a
 *     one-shot edit goes through wiki_save, a consolidation that has
 *     to reason over the whole wiki goes through the librarian.
 *   - `record_create` / `record_update` / `record_delete` - direct CRUD
 *     for the dated records linked to an article (the topic's journey,
 *     distinct from the article body's current state).
 *   - `record_file_attach` / `record_file_remove` - promote a
 *     conversation file onto a record / detach it.
 *   - `record_link_create` / `record_link_delete` - the directed,
 *     labelled graph between records.
 *
 * Direct article writes used to be agent-only (chat had to route
 * through the librarian's read-then-plan loop); they are now exposed
 * here so the chat model can make a targeted edit without a full
 * librarian pass. The librarian stays for the genuinely
 * multi-article consolidations it was built for.
 */
export const wikiToolbox: Toolbox = {
  name: 'wiki',
  description:
    "Maintain the user's wiki with two combination tools: the wiki " +
    'tool (list / get / search / save / delete ops - the read ops ' +
    'ride inside it) for articles, and wiki_librarian to delegate a ' +
    'multi-article consolidation; plus the dated records that track ' +
    "an article's journey: the records combination tool (list / " +
    'get / search / create / update / delete - its read ops ride ' +
    'inside it), the record file tools, and the record link tools.',
  tools: [
    wiki,
    wikiLibrarian,
    records,
    recordFileAttach,
    recordFileRemove,
    recordLinkCreate,
    recordLinkDelete,
  ],
};

/**
 * Follow-up tools. A follow-up is a pending question the model
 * saves for itself ("Ask how the lasagna turned out") so a later
 * conversation knows the outcome is unknown rather than hallucinating
 * one; surfacing rides the context-recall gather (semantic + date-due).
 * The single `followups` combination tool carries the whole lifecycle
 * (list / save / close / dismiss behind one op enum) - the read op
 * rides inside it rather than always-on (one tool cannot be split
 * across always-on and a write toolbox; the skills precedent). The
 * model reaches for it when the user shares a plan worth following up
 * on, or when their answer resolves an open question.
 * Note the reflection agent writes follow-ups server-side too - this
 * toolbox governs only the chat model's volitional path.
 */
export const followupsToolbox: Toolbox = {
  name: 'followups',
  description:
    'Maintain your follow-ups: questions to ask the user in a later ' +
    'conversation ("how did the lasagna turn out?"). One tool, one ' +
    'op: list shows the open set + recently closed (the dedup read ' +
    '- always check it before saving); save creates or revises; ' +
    'close marks one answered; dismiss stops asking. Save one when ' +
    'the user shares a plan or dated event worth asking about ' +
    'later; close it when they report the outcome.',
  tools: [followups],
};

/**
 * Image toolbox. Every op here spends Venice credits per call and
 * writes a persistent attachment row: the `image` combination tool
 * generates a new picture (op=generate) or changes an existing one
 * in the conversation - edit with an instruction (op=edit),
 * upscale it (op=upscale), or cut its subject out (op=remove_bg).
 */
export const imagesToolbox: Toolbox = {
  name: 'images',
  description:
    'Create an image from a text prompt, or change an existing one ' +
    'in the conversation: edit it with an instruction, upscale it, ' +
    'or cut its subject out - one tool, one op. Every result ' +
    'attaches to the reply and stays reachable by filename through ' +
    'analyze_image.',
  tools: [image],
};

/**
 * Library tools. The `docs` combination tool (list / get / grep /
 * read / save / delete behind one op enum) carries the whole Library
 * surface - the read ops ride inside the combo rather than always-on
 * (one tool cannot be split across always-on and a write toolbox; the
 * skills precedent), and the always-on description points at it.
 * The model has no file of its own, so the save op only promotes a
 * file the user already attached to the conversation.
 */
export const libraryToolbox: Toolbox = {
  name: 'library',
  description:
    "Manage the user's document Library with one combination tool " +
    '(docs): list / get / grep / read ops are read-only browsing and ' +
    'search; op=save promotes a file they attached to the ' +
    'conversation into a permanent searchable document or updates ' +
    "a document's title/description; op=delete permanently removes " +
    'a document (with its stored original).',
  tools: [docs],
};

/**
 * Skills toolbox - the single `skills` combination tool (list / get /
 * search / save / delete behind one `op` discriminator). One tool
 * cannot be split across always-on + a write toolbox, so the reads
 * ride inside the combo tool here; toolbox membership is catalog
 * grouping only (every tool is declared on the wire every request
 * regardless), which is also why `alwaysOnToolbox`'s hand-written
 * description prose needs no skills edit.
 *
 * The toolbox description is catalog-visible (the catalog renders
 * toolbox descriptions and per-tool short descriptions, never full
 * tool descriptions), so it carries the maintenance trigger the
 * cookingToolbox pattern set: the model captures recurring task
 * guidance proactively rather than re-deriving it every
 * conversation.
 */
export const skillsToolbox: Toolbox = {
  name: 'skills',
  description:
    "Read and maintain the user's saved skills: reusable task guidance " +
    '(formats, procedures, checklists) that loads on demand via the ' +
    '`skills` tool. When a recurring ask or hard-won guidance is not yet ' +
    'a skill, capture it with the skills tool (op=save) and say so in ' +
    'the reply; update or delete skills that prove wrong or stale.',
  tools: [skillsTool],
};

/**
 * Rules toolbox - the single `rules` combination tool (list / get /
 * search / save / confirm / disconfirm / delete behind one `op`
 * discriminator; the skills combo pattern). The sibling of skills:
 * skills hold how a TASK is done, rules hold how Nak TREATS the
 * user. The toolbox description carries the capture trigger (the
 * cookingToolbox pattern): the model captures standing behavioral
 * preferences and corrections proactively.
 */
export const rulesToolbox: Toolbox = {
  name: 'rules',
  description:
    "Read and maintain the user's saved rules: one-line standing " +
    'instructions for how Nak should behave with them, via the ' +
    '`rules` tool. Capture a rule in the same turn it earns itself: ' +
    'when the user states a standing preference for how Nak should ' +
    'treat them, corrects how Nak just behaved (file the general ' +
    'case), or steers the same way twice in one conversation, file ' +
    'it with op=save and say so in the reply. A duplicate save ' +
    'returns the existing rule instead of duplicating. Confirm or ' +
    'disconfirm rules as the user upholds or pushes back on them.',
  tools: [rulesTool],
};

/**
 * Feedback toolbox - the single `feedback` combination tool
 * (report / list / get / search / reply / close / reopen behind one
 * `op` discriminator; the skills combo pattern). Administrator-only:
 * the tool is declared for every account (the never-gate-the-wire
 * rule) and refused at dispatch for non-admin accounts. The toolbox
 * description carries the capture trigger (the cookingToolbox
 * pattern): the model files structural bug/friction reports about
 * its own tools and records the user's feature ideas, proactively -
 * and governs terminal transitions (close/reopen) under Jeff's
 * account; working status stays the desk's.
 */
export const feedbackToolbox: Toolbox = {
  name: 'feedback',
  description:
    'File and govern feedback reports about nak itself - bugs and ' +
    'friction you hit in your own tools, and feature ideas the user ' +
    'floats - via the `feedback` tool. When a tool fails for a ' +
    'structural reason or the same friction recurs, or the user ' +
    'suggests a feature, file a report (check for an existing one ' +
    'first) and say so in the reply. The user can govern reports ' +
    'from chat: close what they say is moot or fixed, reopen what ' +
    'came back - say what you changed. Working status (in progress) ' +
    'stays the administrator\'s desk. Administrator account only.',
  tools: [feedbackTool],
};

/**
 * The canonical ordered list of toolboxes exposed to the main chat.
 * Order is visible to the model (system-prompt catalog). Always-on
 * goes first so the model reads the read-only surfaces before the
 * write catalog. The conversations and research toolboxes were
 * dropped: their only members were read-only
 * (`conversation_search`, `research_docs`) and ride in always-on,
 * so an empty toolbox would have had no tools to carry.
 */
export const TOOLBOXES: readonly Toolbox[] = [
  alwaysOnToolbox,
  cookingToolbox,
  groceryToolbox,
  memoriesToolbox,
  wikiToolbox,
  followupsToolbox,
  libraryToolbox,
  skillsToolbox,
  rulesToolbox,
  imagesToolbox,
  feedbackToolbox,
];

/**
 * Flat, deduped view of every tool reachable from the main chat
 * model - i.e. every tool across `TOOLBOXES`. Does NOT include
 * agent-only toolboxes (`memoryLibrarianToolbox`,
 * `wikiLibrarianToolbox`) - those are addressed by toolbox
 * directly. Exposed for test assertions and any future UI that
 * wants to inventory the full catalog.
 */
export const TOOLS: readonly ToolDef[] = (() => {
  const seen = new Set<string>();
  const out: ToolDef[] = [];
  for (const tb of TOOLBOXES) {
    for (const tool of tb.tools) {
      if (seen.has(tool.name)) continue;
      seen.add(tool.name);
      out.push(tool);
    }
  }
  return out;
})();

function byName(name: string): ToolDef | undefined {
  for (const tb of TOOLBOXES) {
    const hit = tb.tools.find((t) => t.name === name);
    if (hit) return hit;
  }
  return undefined;
}

// `toOpenAIToolDef` lives in `./wire.ts` with the other wire-shape
// projections; it injects the required `activity` narration parameter
// into every tool the chat request ships.
import { toOpenAIToolDef } from './wire';

/**
 * The tools array we send with a request: every static tool plus every
 * connected MCP integration's tools. Every tool is declared on every
 * request - there is no per-thread gate. The serving backend (GLM 5.3
 * Flash via Venice) holds the model to the declared tool list and
 * silently drops a call to an undeclared tool, returning an empty
 * completion (~950 completion tokens spent, zero delivered,
 * finish_reason=stop). The state-free system-prompt catalog lists
 * every tool by name so the model knows the writes exist, and it
 * sometimes calls a write the gate had withheld - three times in a
 * row on one thread. Withholding tools cannot be made safe by
 * re-rolling; declaring everything removes the failure class, and
 * prompt caching absorbs the larger array (Venice reports ~95% of the
 * prompt cached on the second request of a turn). Never reintroduce a
 * wire-level gate; if a tool must be refused at runtime, refuse at
 * dispatch with a tool-result naming why.
 *
 * `mcpToolboxes` carries the per-user, runtime-discovered MCP
 * integration toolboxes (see buildMcpToolboxes in ../ui/mcp.ts).
 * They can't live in the static `TOOLBOXES` list because the ids are
 * per-user; every connected integration's toolbox is declared.
 * The static + dynamic composition shares one dedup-by-name
 * pass so a name appearing in both (shouldn't, but defense in depth)
 * is taken from the static side first.
 */
export function buildToolList(
  mcpToolboxes: readonly Toolbox[] = []
): OpenAIToolDef[] {
  const seen = new Set<string>();
  const out: OpenAIToolDef[] = [];
  for (const tb of TOOLBOXES) {
    for (const tool of tb.tools) {
      if (seen.has(tool.name)) continue;
      seen.add(tool.name);
      out.push(toOpenAIToolDef(tool));
    }
  }
  for (const tb of mcpToolboxes) {
    for (const tool of tb.tools) {
      if (seen.has(tool.name)) continue;
      seen.add(tool.name);
      out.push(toOpenAIToolDef(tool));
    }
  }
  return out;
}

/**
 * Look up the optional pretty-formatter overrides a tool may
 * declare on its schema. Used by the tool-call detail panel
 * (`src/components/ActivityCard.svelte` via `src/lib/ui/tool-calls.ts`)
 * to render args/results in a tool-specific shape when one is
 * available, falling back to the generic JSON-as-markdown
 * formatter otherwise. Unknown names return `undefined` so the
 * caller can fall back cleanly - a persisted call referencing
 * a tool that was renamed or removed since the row was written
 * should still render readably.
 */
export interface ToolFormatters {
  formatArgs?(args: Record<string, unknown>): string;
  formatResult?(result: unknown): string;
}

export function getToolFormatters(name: string): ToolFormatters | undefined {
  const tool = byName(name);
  if (!tool) return undefined;
  return { formatArgs: tool.formatArgs, formatResult: tool.formatResult };
}

export { toOpenAIToolDef };
export type { ToolDef, OpenAIToolDef, ToolContext, ToolResult, Toolbox } from './types';
export type { OpenAIToolCall } from './types';
