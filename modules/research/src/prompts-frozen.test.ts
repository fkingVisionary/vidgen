import { HISTORY_ECONOMICS_PROFILE } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { planSystemPrompt, planUserPrompt, readSystemPrompt, reviewSystemPrompt, synthesisSystemPrompt, synthesisUserPrompt, triageSystemPrompt, triageUserPrompt } from './prompts.ts';

/**
 * The research prompts of History & Economics (and of every project in no
 * channel), frozen as they were before channel profiles reached research:
 * a profile change must leave them byte for byte as they are.
 */
const focus = HISTORY_ECONOMICS_PROFILE.editorial.researchFocusAreas;

function historyEconomicsPrompts(): Record<string, string> {
  return {
    planSystem: planSystemPrompt(),
    planUser: planUserPrompt({ title: 'TITLE', topic: 'TOPIC', description: 'DESCRIPTION', brief: ['BRIEF'], focusAreas: focus, maxQuestions: 12 }),
    triageSystem: triageSystemPrompt(),
    triageUser: triageUserPrompt({ questions: [{ id: 'Q1', question: 'QUESTION' }], candidates: 'CANDIDATES', maxSelect: 45 }),
    readSystem: readSystemPrompt('TOPIC', focus.map((text, i) => ({ id: `F${i + 1}`, text }))),
    synthesisSystem: synthesisSystemPrompt(),
    synthesisUser: synthesisUserPrompt({ title: 'TITLE', topic: 'TOPIC', questions: 'QUESTIONS', sources: 'SOURCES', evidence: 'EVIDENCE' }),
    reviewSystem: reviewSystemPrompt(),
  };
}

describe('History & Economics research prompts', () => {
  it('are byte for byte the prompts research always used', async () => {
    const all = Object.entries(historyEconomicsPrompts()).map(([name, text]) => `=== ${name} ===\n${text}\n`).join('\n');
    await expect(all).toMatchFileSnapshot('./__snapshots__/prompts.history-economics.txt');
  });
});
