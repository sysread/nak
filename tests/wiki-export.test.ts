/**
 * Unit coverage for the pure wiki-export Markdown/ZIP builders. The
 * download wrappers (DOM + object URLs) are browser-only and not tested
 * here; these cover the string/byte assembly the wrappers hand off.
 */
import { describe, it, expect } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import type { WikiArticle, WikiRecord } from '../src/lib/supabase';
import {
  buildRecordMarkdown,
  buildArticleMarkdown,
  buildMarkdownToc,
  buildArticleZip,
  articleSlug,
} from '../src/lib/wiki-export';

function makeRecord(over: Partial<WikiRecord> = {}): WikiRecord {
  return {
    id: 'rec-1234abcd-0000-0000-0000-000000000000',
    article_id: 'art-1',
    date: '2026-06-17',
    content: 'Baked a loaf',
    tags: [],
    source_conversation_id: null,
    created_at: '2026-06-17T00:00:00Z',
    updated_at: '2026-06-17T00:00:00Z',
    fileCount: 0,
    ...over,
  };
}

function makeArticle(over: Partial<WikiArticle> = {}): WikiArticle {
  return {
    id: 'art-1',
    title: 'Sourdough project',
    content: 'A long-running bake log.',
    favorite: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-06-17T00:00:00Z',
    ...over,
  };
}

describe('buildRecordMarkdown', () => {
  it('prepends date + tags front matter', () => {
    const md = buildRecordMarkdown(makeRecord({ tags: ['bread', 'hydration'] }));
    expect(md).toContain('date: 2026-06-17');
    expect(md).toContain('tags: [bread, hydration]');
    expect(md).toContain('Baked a loaf');
  });
  it('omits the tags line when there are none', () => {
    expect(buildRecordMarkdown(makeRecord({ tags: [] }))).not.toContain('tags:');
  });
});

describe('buildArticleMarkdown', () => {
  it('prepends an H1 title when the body has none', () => {
    expect(buildArticleMarkdown(makeArticle())).toMatch(/^# Sourdough project/);
  });
  it('leaves an existing leading H1 alone', () => {
    const md = buildArticleMarkdown(makeArticle({ content: '# Custom\n\nbody' }));
    expect(md.startsWith('# Custom')).toBe(true);
  });
});

describe('buildMarkdownToc', () => {
  it('is empty when the body has fewer than two headings', () => {
    expect(buildMarkdownToc('No headings here.')).toBe('');
    expect(buildMarkdownToc('# Solo\n\nbody')).toBe('');
  });
  it('renders a Contents block with one anchor link per heading', () => {
    const toc = buildMarkdownToc('# Intro\n\nlead\n\n## Setup\n\nsteps\n\n### Water\n\nml\n\n## Baking\n\ntime');
    expect(toc).toContain('## Contents');
    expect(toc).toContain('- [Intro](#intro)');
    expect(toc).toContain('- [Setup](#setup)');
    expect(toc).toContain('- [Baking](#baking)');
  });
  it('nests children one indent level deeper than their parent', () => {
    const toc = buildMarkdownToc('## Setup\n\nsteps\n\n### Water\n\nml');
    const setupLine = toc.split('\n').findIndex((l) => l === '- [Setup](#setup)');
    const waterLine = toc.split('\n').findIndex((l) => l === '  - [Water](#water)');
    expect(setupLine).toBeGreaterThan(-1);
    expect(waterLine).toBe(setupLine + 1);
  });
  it('uniquifies colliding heading slugs the same way extractHeadings does', () => {
    const toc = buildMarkdownToc('## Intro\n\na\n\n## Intro\n\nb');
    expect(toc).toContain('- [Intro](#intro)');
    expect(toc).toContain('- [Intro](#intro-2)');
  });
});

describe('buildArticleMarkdown with ToC', () => {
  it('sits the Contents block between the prepended title and the body', () => {
    const md = buildArticleMarkdown(
      makeArticle({ content: 'Intro prose.\n\n## Setup\n\nsteps\n\n## Baking\n\ntime' }),
    );
    const title = md.indexOf('# Sourdough project');
    const toc = md.indexOf('## Contents');
    const body = md.indexOf('Intro prose.');
    expect(title).toBe(0);
    expect(toc).toBeGreaterThan(title);
    expect(body).toBeGreaterThan(toc);
  });
  it('sits the Contents block under a body-owned H1, before the body text', () => {
    const md = buildArticleMarkdown(
      makeArticle({ content: '# Custom\n\nlead\n\n## Setup\n\nsteps\n\n## Baking\n\ntime' }),
    );
    expect(md.startsWith('# Custom\n\n## Contents')).toBe(true);
    expect(md).toContain('lead');
    expect(md.indexOf('## Contents')).toBeLessThan(md.indexOf('lead'));
  });
  it('omits the ToC for a heading-less article, preserving the prior shape', () => {
    expect(buildArticleMarkdown(makeArticle())).toBe('# Sourdough project\n\nA long-running bake log.\n');
  });
});

describe('articleSlug', () => {
  it('slugs the title', () => {
    expect(articleSlug(makeArticle({ title: 'Sourdough Project!' }))).toBe('sourdough-project');
  });
});

describe('buildArticleZip', () => {
  it('packs article.md plus one file per record under records/', () => {
    const zip = buildArticleZip(makeArticle(), [
      makeRecord({ id: 'a', date: '2026-06-17', content: 'First bake' }),
      makeRecord({ id: 'b', date: '2026-06-18', content: 'Second bake' }),
    ]);
    const entries = unzipSync(zip);
    const names = Object.keys(entries).sort();
    expect(names).toContain('article.md');
    expect(names.filter((n) => n.startsWith('records/')).length).toBe(2);
    expect(strFromU8(entries['article.md'])).toContain('Sourdough project');
  });
  it('carries the same title + ToC + body projection the copy/download use', () => {
    const zip = buildArticleZip(
      makeArticle({ content: 'Intro prose.\n\n## Setup\n\nsteps\n\n## Baking\n\ntime' }),
      [],
    );
    const md = strFromU8(unzipSync(zip)['article.md']);
    expect(md).toContain('## Contents');
    expect(md).toContain('- [Setup](#setup)');
  });
  it('disambiguates colliding record filenames so none are dropped', () => {
    // Same date + identical-slugging content would collide on one name.
    const zip = buildArticleZip(makeArticle(), [
      makeRecord({ id: 'a', date: '2026-06-17', content: 'Bake' }),
      makeRecord({ id: 'b', date: '2026-06-17', content: 'Bake' }),
    ]);
    const recordFiles = Object.keys(unzipSync(zip)).filter((n) => n.startsWith('records/'));
    expect(recordFiles.length).toBe(2);
    expect(new Set(recordFiles).size).toBe(2);
  });
});
