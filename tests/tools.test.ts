/**
 * Unit coverage for the tool registry and the individual tool handlers.
 *
 * These tests exercise the dispatch and argument-validation paths. They
 * don't drive a live Supabase — the handlers delegate every side effect
 * to a SupabaseService method, so we stub a fake service and assert the
 * right method was called with the right shape. Actual CRUD round-trips
 * against the live DB belong in an integration test layer (out of scope
 * for unit coverage here).
 */
import { describe, it, expect } from 'vitest';
import {
  TOOLS,
  TOOLBOXES,
  alwaysOnToolbox,
  cookingToolbox,
  groceryToolbox,
  memoriesToolbox,
  wikiToolbox,
  skillsToolbox,
  feedbackToolbox,
  buildToolList,
  toOpenAIToolDef,
  type ToolDef,
} from '../src/lib/tools';

describe('tool registry', () => {
  it('exposes every memory + conversation tool', () => {
    const names = TOOLS.map((t: ToolDef) => t.name);
    expect(names).toContain('memory_recall');
    expect(names).toContain('memory_search');
    expect(names).toContain('memory_save');
    expect(names).toContain('memory_delete');
    expect(names).toContain('conversation_recall');
    expect(names).toContain('conversation_search');
  });

  it('declares every tool on every request', () => {
    // No gating: buildToolList([]) is the full catalog the chat-loop
    // ships. The serving backend holds the model to the declared list
    // and silently drops a call to an undeclared tool, so withholding
    // a tool here would be a silent failure the model cannot see.
    const names = buildToolList([]).map((t) => t.function.name).sort();
    expect(names).toEqual(TOOLS.map((t: ToolDef) => t.name).sort());
    expect(names).toContain('memory_save');
  });

  it('declares every MCP toolbox too', () => {
    const mcp: Parameters<typeof buildToolList>[0] = [
      {
        name: 'mcp:fake',
        description: 'Fake',
        tools: [
          {
            name: 'mcp:fake:ping',
            description: 'Ping',
            shortDescription: 'ping',
            parameters: { type: 'object', properties: {}, additionalProperties: false },
            execute: async () => ({}),
          },
        ],
      },
    ];
    const names = buildToolList(mcp).map((t) => t.function.name);
    expect(names).toContain('mcp:fake:ping');
    // Static + dynamic compose under one dedup-by-name pass.
    expect(names).toContain('memory_recall');
  });

  it('TOOLBOXES exposes the canonical ordered list with always_on first', () => {
    // Order is visible to the model (system-prompt catalog). always_on
    // first so the read-only surfaces are read before the write
    // catalog. The `conversations` and `research` toolboxes were
    // dropped when their only members (conversation_search,
    // research_docs) moved into the always-on set.
    expect(TOOLBOXES[0]).toBe(alwaysOnToolbox);
    expect(TOOLBOXES.map((tb) => tb.name)).toEqual([
      'always_on',
      'cooking',
      'grocery',
      'memories',
      'wiki',
      'followups',
      'library',
      'skills',
      'rules',
      'images',
      'feedback',
    ]);
  });

  it('cookingToolbox, memoriesToolbox, and wikiToolbox are write-only subsets', () => {
    // Read surfaces (memory_search, conversation_search/get, the
    // wiki combo's search/get ops, plus the recall trio and context)
    // live in alwaysOnToolbox; each write toolbox's combo carries its
    // own read-only list/get ops. The write boxes
    // carry only the tools that mutate user data.
    expect(cookingToolbox.tools.map((t: ToolDef) => t.name)).toEqual([
      'recipes',
      'recipe_photos',
      'recipe_records',
    ]);
    expect(memoriesToolbox.tools.map((t: ToolDef) => t.name)).toEqual([
      'memory_save',
      'memory_delete',
      'memory_reaffirm',
      'memory_doubt',
      'memory_relate',
      'memory_unrelate',
    ]);
    // The wiki toolbox carries the whole chat-driven wiki write
    // surface: direct article CRUD, the librarian delegation, and the
    // record writes (records + files + links). Reads stay in
    // always-on.
    expect(wikiToolbox.tools.map((t: ToolDef) => t.name)).toEqual([
      'wiki',
      'wiki_librarian',
      'records',
      'record_file_attach',
      'record_file_remove',
      'record_link_create',
      'record_link_delete',
    ]);
  });

  it('alwaysOnToolbox carries every read-only surface and no writes', () => {
    // Tripwire for the read-tools-always-on contract. If a read tool
    // gets demoted out of the always-on set, this test names which.
    const names = alwaysOnToolbox.tools.map((t: ToolDef) => t.name);
    for (const expected of [
      'memory_recall',
      'conversation_recall',
      'wiki_recall',
      'memory_search',
      'conversation_search',
      'research_docs',
      'web_search',
      'update_title',
      'analyze_image',
      'analyze_pdf_page',
    ]) {
      expect(names).toContain(expected);
    }
    // And no writes leak into always-on. (The record writes ride the
    // recipes/recipe_records combos in the cooking toolbox; the wiki
    // record writes the wiki box; the grocery writes the grocery box.)
    for (const write of [
      'memory_save',
      'memory_delete',
      'recipes',
      'recipe_records',
      'recipe_record_create',
      'recipe_record_update',
      'recipe_record_delete',
      'wiki_librarian',
      'grocery',
      'feedback',
    ]) {
      expect(names).not.toContain(write);
    }
  });

  it('cookingToolbox description carries the record-capture trigger', () => {
    // The toolbox description IS catalog-visible (the catalog renders
    // toolbox descriptions and per-tool short descriptions, never full
    // tool descriptions), so the capture trigger rides it: the model
    // logs a record when the user reports a cook. Pinned here because
    // the browser registry's import graph does not resolve under Deno
    // - see supabase/functions/tests/recipe_record_tools.test.ts for
    // the create-description invariants.
    expect(cookingToolbox.description).toContain('reports having cooked a recipe');
    expect(cookingToolbox.description).toContain('say so in the reply');
  });

  it('feedbackToolbox description carries the report-capture trigger', () => {
    // Same catalog-visibility rationale as the cooking trigger. The
    // trigger teaching is load-bearing (abstract category distinctions
    // fail at trigger time - the skills lesson): pin the concrete
    // trigger, the structural-only negative boundary, the
    // check-before-filing dedup guard, the announce-in-reply rule,
    // and the v2 governance line (close/reopen are the model's
    // status moves; working status is the desk's).
    expect(feedbackToolbox.tools.map((t: ToolDef) => t.name)).toEqual(['feedback']);
    expect(feedbackToolbox.description).toContain('friction you hit in your own tools');
    expect(feedbackToolbox.description).toContain('check for an existing one');
    expect(feedbackToolbox.description).toContain('say so in the reply');
    expect(feedbackToolbox.description).toContain('say what you changed');
    expect(feedbackToolbox.description).toContain('Administrator account only');
  });

  it('groceryToolbox carries the combo and the un-plan boundary in its description', () => {
    // Same catalog-visibility rationale as the cooking trigger: the
    // toolbox description is the only grocery prose the catalog
    // renders, so the reach-for-it trigger (user mentions their
    // list) and the one boundary the model must not cross (never
    // record a purchase on the user's behalf) both ride it.
    expect(groceryToolbox.tools.map((t: ToolDef) => t.name)).toEqual(['grocery']);
    expect(groceryToolbox.description).toContain('grocery or shopping list');
    expect(groceryToolbox.description).toContain('never record a purchase');
  });

  it('skillsToolbox description carries the capture trigger', () => {
    // Same catalog-visibility rationale as the cooking trigger: the
    // toolbox description is the only skills prose the catalog
    // renders, so the proactive-capture instruction (recurring ask or
    // hard-won guidance -> op=save, announced in the reply) rides it.
    // The combo tool rides this toolbox only - never always-on, which
    // is why the always-on membership tripwire does not list it.
    expect(skillsToolbox.description).toContain('not yet a skill');
    expect(skillsToolbox.description).toContain('say so in the reply');
    expect(skillsToolbox.tools.map((t: ToolDef) => t.name)).toEqual(['skills']);
  });

  it('skills description param states the index rendering contract', () => {
    // Cross-feature contract, caught by the model itself in live use
    // (2026-10-30, prod thread 24af4889): the write side must tell
    // the model HOW the stored description is rendered, or it writes
    // a blend - a routing hint plus an imperative summary of what
    // the skill does. The index presents each line as data, not
    // directives; an instruction-shaped description wastes the line
    // and blurs the index's role. The param description must name
    // that contract so the shape is right at write time.
    const skillsTool = skillsToolbox.tools[0];
    const params = (skillsTool as unknown as {
      parameters: { properties: Record<string, { description: string }> };
    }).parameters;
    const descriptionParam = params.properties.description.description;
    expect(descriptionParam).toContain('WHEN this skill applies');
    expect(descriptionParam).toContain('data, not directives');
    expect(descriptionParam).toContain('never as an instruction');
    expect(descriptionParam).toContain('belongs');
    expect(descriptionParam).toContain('in body');
  });

  it('toOpenAIToolDef projects to the function-calling wire shape', () => {
    const tool = cookingToolbox.tools[0];
    const wire = toOpenAIToolDef(tool);
    expect(wire.type).toBe('function');
    expect(wire.function.name).toBe(tool.name);
    expect(wire.function.description).toBe(tool.description);
    // ...plus the injected `activity` string everybody gets.
    const params = wire.function.parameters as {
      type: string;
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(params.type).toBe('object');
    expect(params.properties.activity).toMatchObject({ type: 'string' });
    expect(params.required).toContain('activity');
  });

  it('toOpenAIToolDef injects the activity param into every tool without mutating the source', () => {
    // Every tool in the registry gets the injected `activity` string
    // at the wire-projection seam (see src/lib/tools/wire.ts).
    // The source ToolDef.parameters must NOT be mutated - otherwise
    // successive calls would accumulate duplicates, and tests that
    // read `.parameters` off the tool expecting pristine data would
    // see a shifting shape.
    for (const tool of TOOLS) {
      const wire = toOpenAIToolDef(tool);
      const params = wire.function.parameters as {
        type?: string;
        properties: Record<string, unknown>;
        required: string[];
      };
      expect(params.properties.activity).toMatchObject({ type: 'string' });
      expect(params.required).toContain('activity');
      // Source untouched.
      const source = tool.parameters as {
        properties?: Record<string, unknown>;
        required?: string[];
      };
      expect(source.properties?.activity).toBeUndefined();
      expect(source.required ?? []).not.toContain('activity');
    }
  });

  it('the projected records tool carries x-per-op-required through the wire seam', () => {
    // Chat dispatch validates against the schema the browser sends on
    // the wire (the projection), not the source object. A projection
    // refactor that dropped unknown keys would silently degrade chat
    // dispatch to handler-only validation - pin the key's survival.
    const tool = TOOLS.find((t) => t.name === 'records');
    expect(tool).toBeDefined();
    const wire = toOpenAIToolDef(tool!);
    const params = wire.function.parameters as Record<string, unknown>;
    const map = params['x-per-op-required'] as Record<string, string[]>;
    expect(map).toBeDefined();
    expect(map.create).toEqual(['article_id', 'date', 'content']);
  });
});

// The agent-only memory toolboxes' composition (soft-decay set,
// memory_invalidate in place of memory_delete, the librarian's
// no-create/no-update rules) and every tool impl's behavior are
// enforced server-side - see supabase/functions/tests/
// {reflection,memory_librarian,memory_consolidate}.test.ts. The
// browser registry is schema-only; nothing dispatches here.
