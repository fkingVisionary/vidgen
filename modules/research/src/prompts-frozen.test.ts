import { ChannelProfile, HISTORY_ECONOMICS_PROFILE } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { DEFAULT_RESEARCH_CONFIG } from './config.ts';
import { planSystemPrompt, planUserPrompt, readSystemPrompt, researchFramingOf, reviewSystemPrompt, synthesisSystemPrompt, synthesisUserPrompt, triageSystemPrompt, triageUserPrompt } from './prompts.ts';

/**
 * The research prompts of History & Economics (and of every project in no
 * channel), frozen as they were before channel profiles reached research:
 * a profile change must leave them byte for byte as they are. KI-995 changed
 * them on purpose, for every channel: how a case ended for a real person, and
 * which claims a fix of the review is for.
 */
const focus = HISTORY_ECONOMICS_PROFILE.editorial.researchFocusAreas;
const cfg = DEFAULT_RESEARCH_CONFIG;

/** As the research stage asks them for the default profile (a guide stored before profiles reads as it). */
function historyEconomicsPrompts(profile = HISTORY_ECONOMICS_PROFILE): Record<string, string> {
  const f = researchFramingOf(profile);
  return {
    planSystem: planSystemPrompt(f, cfg.maxQueriesPerQuestion),
    planUser: planUserPrompt({ title: 'TITLE', topic: 'TOPIC', description: 'DESCRIPTION', brief: ['BRIEF'], focusAreas: profile.editorial.researchFocusAreas, maxQuestions: cfg.maxQuestions }),
    triageSystem: triageSystemPrompt(f),
    triageUser: triageUserPrompt({ questions: [{ id: 'Q1', question: 'QUESTION' }], candidates: 'CANDIDATES', maxSelect: cfg.maxSourcesToRetrieve }),
    readSystem: readSystemPrompt('TOPIC', focus.map((text, i) => ({ id: `F${i + 1}`, text })), f),
    synthesisSystem: synthesisSystemPrompt(f),
    synthesisUser: synthesisUserPrompt({ title: 'TITLE', topic: 'TOPIC', questions: 'QUESTIONS', sources: 'SOURCES', evidence: 'EVIDENCE' }),
    reviewSystem: reviewSystemPrompt(),
  };
}

describe('History & Economics research prompts', () => {
  it('are byte for byte the prompts research always used', async () => {
    const all = Object.entries(historyEconomicsPrompts()).map(([name, text]) => `=== ${name} ===\n${text}\n`).join('\n');
    await expect(all).toMatchFileSnapshot('./__snapshots__/prompts.history-economics.txt');
    // A stored profile of {} reads as the defaults, and the prompts' own defaults are the same.
    expect(historyEconomicsPrompts(ChannelProfile.parse({}))).toEqual(historyEconomicsPrompts());
    expect([planSystemPrompt(), triageSystemPrompt(), readSystemPrompt('TOPIC', []), synthesisSystemPrompt()]).toEqual([
      planSystemPrompt(researchFramingOf(HISTORY_ECONOMICS_PROFILE), 4),
      triageSystemPrompt(researchFramingOf(HISTORY_ECONOMICS_PROFILE)),
      readSystemPrompt('TOPIC', [], researchFramingOf(HISTORY_ECONOMICS_PROFILE)),
      synthesisSystemPrompt(researchFramingOf(HISTORY_ECONOMICS_PROFILE)),
    ]);
  });
});
