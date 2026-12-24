import { describe, expect, it } from 'vitest';
import { RENDER_COST_REFUSALS } from './service.ts';

/**
 * A render refused for what it would cost: the Animation page and an episode's hold show the refusal as it is written,
 * to an owner on a phone. It says what the render is estimated at, which limit is in its way and what they can do, and
 * names no setting or field (it said "maxCostUsd" and "ANIMATION_MAX_COST_USD").
 */
describe('a render refused for its cost, in the words its owner reads', () => {
  it('the estimate over the most one render may cost: shorten the storyboard, or raise that limit', () => {
    expect(RENDER_COST_REFUSALS.overCeiling(4.1, 3)).toBe("This render is estimated at $4.10, more than the most one render may cost ($3): shorten the storyboard, or raise that limit in the studio's server settings");
    expect(RENDER_COST_REFUSALS.overCeiling(18.249, 15.5)).toMatch(/^This render is estimated at \$18\.25, more than the most one render may cost \(\$15\.50\): /);
  });

  it('a limit set over the most one render may cost: the limit it may be', () => {
    expect(RENDER_COST_REFUSALS.limitOverCeiling(5, 3)).toBe('The limit set for this render ($5) is more than the most one render may cost ($3): set it to $3 or less');
  });

  it('the estimate over the limit set for this render: raise it as far as it may go, or shorten the storyboard', () => {
    expect(RENDER_COST_REFUSALS.overLimit(2.4, 2, 3)).toBe('This render is estimated at $2.40, more than the limit set for it ($2): raise that limit (up to $3) or shorten the storyboard');
  });

  it('names no setting, no field and no code, and is one clause the page can join to others', () => {
    for (const said of [RENDER_COST_REFUSALS.overCeiling(4.1, 3), RENDER_COST_REFUSALS.limitOverCeiling(5, 3), RENDER_COST_REFUSALS.overLimit(2.4, 2, 3)]) {
      expect(said).not.toMatch(/maxCostUsd|[A-Z][A-Z0-9]*_[A-Z0-9_]+|\bceiling\b|[a-z][A-Z]/);
      // The estimate's reasons are joined with "; ": none has one inside, or ends on a full stop.
      expect(said).not.toMatch(/;|\.$/);
    }
  });
});
