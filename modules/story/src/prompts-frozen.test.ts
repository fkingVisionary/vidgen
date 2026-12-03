import { describe, expect, it } from 'vitest';
import { anglesSystemPrompt, architectRevisionSystemPrompt, architectSystemPrompt, criticSystemPrompt, miningSystemPrompt, opportunitiesSystemPrompt, reviewSystemPrompt, selectionSystemPrompt, storyEditorSystemPrompt } from './prompts.ts';

/**
 * The story prompts of History & Economics (and of every project in no
 * channel), frozen as they were before channel profiles reached the story
 * stages: a profile change must leave them byte for byte as they are.
 */
const target = { minSec: 600, maxSec: 900, targetSec: 750 };

describe('History & Economics story prompts', () => {
  it('are byte for byte the prompts the story stages always used', async () => {
    const prompts: Record<string, string> = {
      mining: miningSystemPrompt(),
      critic: criticSystemPrompt(),
      selection: selectionSystemPrompt(target),
      architect: architectSystemPrompt(target),
      architectRevision: architectRevisionSystemPrompt(target),
      storyEditor: storyEditorSystemPrompt(target),
      review: reviewSystemPrompt(target),
      opportunities: opportunitiesSystemPrompt(target),
      angles: anglesSystemPrompt(target, 3),
    };
    const all = Object.entries(prompts).map(([name, text]) => `=== ${name} ===\n${text}\n`).join('\n');
    await expect(all).toMatchFileSnapshot('./__snapshots__/prompts.history-economics.txt');
  });
});
