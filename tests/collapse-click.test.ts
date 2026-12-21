// jsdom environment (see environmentMatchGlobs in vite.config.ts) -
// the guard type-narrows its target through `instanceof Element`.
import { describe, expect, it } from 'vitest';
import { clickShouldCollapse, clickShouldCollapseCard } from '../src/lib/ui/collapse-click';

function selection(isCollapsed: boolean): Pick<Selection, 'isCollapsed'> {
  return { isCollapsed };
}

// The ActivityCard's expanded-body shape, as far as the collapse
// guards see it: a self-collapsing reasoning disclosure (button +
// block-quote body) followed by per-call rows (button + detail
// panel), all inside the card body whose plain-text click collapses
// the CARD.
function cardBodyFixture() {
  const body = document.createElement('div');
  body.className = 'activity-body';

  const reasoningButton = document.createElement('button');
  reasoningButton.className = 'tool-call-row';
  const reasoningLabel = document.createElement('span');
  reasoningLabel.textContent = 'Reasoning';
  reasoningButton.appendChild(reasoningLabel);

  const reasoningBody = document.createElement('blockquote');
  reasoningBody.className = 'activity-reasoning';
  const reasoningText = document.createElement('p');
  reasoningBody.appendChild(reasoningText);

  const toolCall = document.createElement('div');
  toolCall.className = 'tool-call';
  const toolRow = document.createElement('button');
  toolRow.className = 'tool-call-row';
  toolCall.appendChild(toolRow);

  body.appendChild(reasoningButton);
  body.appendChild(reasoningBody);
  body.appendChild(toolCall);
  return { body, reasoningButton, reasoningBody, reasoningText, toolCall, toolRow };
}

describe('clickShouldCollapse', () => {
  it('collapses on a plain click inside the panel body', () => {
    const panel = document.createElement('div');
    const paragraph = document.createElement('p');
    panel.appendChild(paragraph);
    expect(clickShouldCollapse(paragraph, selection(true))).toBe(true);
  });

  it('collapses when the environment reports no selection object', () => {
    expect(clickShouldCollapse(document.createElement('div'), null)).toBe(true);
  });

  it('collapses on a non-element target when nothing is selected', () => {
    expect(clickShouldCollapse(null, selection(true))).toBe(true);
  });

  it('leaves clicks on links to navigation', () => {
    const link = document.createElement('a');
    expect(clickShouldCollapse(link, selection(true))).toBe(false);
  });

  it('leaves clicks on buttons to the button', () => {
    const button = document.createElement('button');
    expect(clickShouldCollapse(button, selection(true))).toBe(false);
  });

  it('excludes descendants of interactive elements, not just the element itself', () => {
    const link = document.createElement('a');
    const inner = document.createElement('span');
    link.appendChild(inner);
    expect(clickShouldCollapse(inner, selection(true))).toBe(false);
  });

  it('skips the click that ends a text drag-selection', () => {
    const panel = document.createElement('div');
    expect(clickShouldCollapse(panel, selection(false))).toBe(false);
  });
});

describe('clickShouldCollapseCard (ActivityCard body, reasoning disclosure exempt)', () => {
  // The disclosure is self-collapsing: its button tap EXPANDS the row
  // and its body tap collapses the ROW. Neither click may also
  // collapse the CARD - a card-level collapse on the same click races
  // the row's state change and reads as a flash where the tap lands,
  // then nothing expands.
  it('leaves a tap on the reasoning button to the button (no card collapse)', () => {
    const f = cardBodyFixture();
    expect(clickShouldCollapseCard(f.reasoningButton, selection(true))).toBe(false);
  });

  it('leaves a tap on the reasoning body to the row (not a card collapse)', () => {
    // Target is the <p> inside the block-quote: the row's own handler
    // collapses the row; the card must stay open underneath.
    const f = cardBodyFixture();
    expect(clickShouldCollapseCard(f.reasoningText, selection(true))).toBe(false);
  });

  it('leaves a tap on a tool row after the reasoning section to that row', () => {
    // The row button's own toggle expands THAT tool - the card must
    // not collapse (and nothing may expand the reasoning on this tap).
    const f = cardBodyFixture();
    expect(clickShouldCollapseCard(f.toolRow, selection(true))).toBe(false);
  });

  it('still collapses the card on a plain click in the body', () => {
    const f = cardBodyFixture();
    expect(clickShouldCollapseCard(f.body, selection(true))).toBe(true);
  });

  it('still skips the click that ends a drag-selection', () => {
    const f = cardBodyFixture();
    expect(clickShouldCollapseCard(f.body, selection(false))).toBe(false);
  });
});
