import { SAY_WHAT_PROFILE } from '@docengine/channel';
import { NewChannelProfile } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { DEFAULT_RESEARCH_CONFIG, RESEARCH_FLOORS, scaleResearchConfig } from './config.ts';
import { DUTCH_GOLDEN_AGE_DOMAINS, ECONOMICS_DOMAINS, PREFERRED_DOMAINS, RECENT_RECORD_DOMAINS, preferredDomains } from './domains.ts';
import { eraKeyOf, isDefaultFraming, planSystemPrompt, recentEvidenceGuide, planUserPrompt, readSystemPrompt, researchFramingOf, synthesisSystemPrompt, triageSystemPrompt } from './prompts.ts';
import { GeneralSynthesisOutput, NO_ECONOMICS, SynthesisOutput } from './schemas.ts';

const sayWhat = NewChannelProfile.parse(SAY_WHAT_PROFILE_V1);
const f = researchFramingOf(sayWhat);

describe("research for another channel's profile", () => {
  it('names its kind of film and speaks of any true story, not of historians and economists', () => {
    expect(f).toEqual({ framing: 'illustrated true-story documentary', lens: 'general' });
    const prompts = [planSystemPrompt(f, 2), triageSystemPrompt(f), readSystemPrompt('TOPIC', [{ id: 'F1', text: 'FOCUS' }], f), synthesisSystemPrompt(f)];
    for (const p of prompts) {
      expect(p).not.toMatch(/historical documentary|historian|economist|Mackay|finance explainers/);
    }
    expect(prompts[0]).toMatch(/^You are the lead researcher for a premium illustrated true-story documentary studio\./);
    expect(prompts[0]).toContain('Popular retellings of extraordinary true stories are often exaggerated');
    expect(prompts[0]).toContain('Designing search queries (2 per question, each meaningfully different)');
    expect(prompts[2]).toMatch(/^You are a research analyst for a illustrated true-story documentary about: TOPIC/);
    expect(prompts[3]).toMatch(/^You are the research editor of a premium illustrated true-story documentary studio\./);
  });

  it('asks a general dossier for no price evidence and no bubble assessment: they stay empty', () => {
    const synthesis = synthesisSystemPrompt(f);
    expect(synthesis).not.toMatch(/priceEvidence|bubbleAssessment|"bubble"/);
    expect(synthesis).toContain('- keyFigures, myths (popular version vs. what the evidence shows, and where the popular version comes from), interpretations (competing explanations and who holds them), narrativeHistory');
    expect(Object.keys(GeneralSynthesisOutput.shape)).toEqual(Object.keys(SynthesisOutput.shape).filter((k) => k !== 'priceEvidence' && k !== 'bubbleAssessment'));
    // The dossier keeps its shape: the economics sections are there, empty.
    expect(SynthesisOutput.pick({ priceEvidence: true, bubbleAssessment: true }).parse(NO_ECONOMICS)).toEqual({ priceEvidence: [], bubbleAssessment: { summary: '', argumentsFor: [], argumentsAgainst: [], claimKeys: [] } });
    // Economic history asks for both, as always.
    expect(synthesisSystemPrompt()).toContain('priceEvidence (each recorded price with context and reliability)');
    expect(synthesisSystemPrompt()).toContain('bubbleAssessment (whether common labels');
  });

  it('prefers economics sources only for economic history', () => {
    expect(preferredDomains('economic-history')).toBe(PREFERRED_DOMAINS);
    const general = preferredDomains('general');
    expect(general.filter((d) => ECONOMICS_DOMAINS.includes(d))).toEqual([]);
    expect(general).toEqual(PREFERRED_DOMAINS.filter((d) => !ECONOMICS_DOMAINS.includes(d)));
    expect(general).toEqual(expect.arrayContaining(['jstor.org', 'archive.org', 'smithsonianmag.com']));
    expect(ECONOMICS_DOMAINS.every((d) => PREFERRED_DOMAINS.includes(d))).toBe(true);
  });
});

describe('research for a channel with an era policy (ERA-1, SW-036: Say What? now)', () => {
  const now = researchFramingOf(NewChannelProfile.parse(SAY_WHAT_PROFILE));
  const prompts = (x: typeof f) => [planSystemPrompt(x, 2), triageSystemPrompt(x), readSystemPrompt('TOPIC', [{ id: 'F1', text: 'FOCUS' }], x), synthesisSystemPrompt(x)];

  it('carries the policy; the profile before it (and every other channel) carries none and keeps its keys', () => {
    expect(now).toEqual({ ...f, era: { mix: 'mixed', recentYears: 50, maxBandShare: 0.6 } });
    expect(isDefaultFraming(now)).toBe(false);
    expect(eraKeyOf(now)).toBe('\nera mixed 50');
    expect(eraKeyOf(f)).toBe('');
  });

  it('every prompt says where a recent story is recorded and holds it to the same evidence; otherwise each is as it was', () => {
    const before = prompts(f);
    const after = prompts(now);
    const line =
      "Stories may be modern or historic: the channel tells both. For a story from the last 50 years the primary record is court filings and judgments, official inquiry and accident reports, regulators' and agencies' releases, company filings, published data, peer-reviewed papers, and the first reporting by a named outlet on a stated date. A recent story is held to the same evidence as an old one: named, dated and sourced; never rumour, social media posts or unattributed reports; and never a laugh at a living private person.";
    for (const [i, p] of after.entries()) {
      expect(p).toContain(line);
      expect(p.replace(`\n\n${line}`, '')).toBe(before[i]);
    }
  });

  it('favours the record of recent stories and the financial press, not History & Economics\' Dutch archives; without a policy, as always', () => {
    const era = now.era!;
    const domains = preferredDomains('general', era);
    expect(domains).toEqual(expect.arrayContaining([...RECENT_RECORD_DOMAINS, 'ft.com', 'wsj.com', 'bloomberg.com', 'economist.com', 'jstor.org', 'archive.org']));
    expect(domains.filter((d) => DUTCH_GOLDEN_AGE_DOMAINS.includes(d))).toEqual([]);
    expect(new Set(domains).size).toBe(domains.length);
    expect(domains.length).toBeLessThanOrEqual(300);
    expect(preferredDomains('general', undefined)).toEqual(preferredDomains('general'));
    expect(preferredDomains('economic-history', null)).toBe(PREFERRED_DOMAINS);
    expect(DUTCH_GOLDEN_AGE_DOMAINS.every((d) => PREFERRED_DOMAINS.includes(d))).toBe(true);
  });
});

describe('research for each era policy (a general per-channel setting)', () => {
  const withEra = (era: unknown) => researchFramingOf(NewChannelProfile.parse({ ...SAY_WHAT_PROFILE, editorial: { ...SAY_WHAT_PROFILE.editorial!, commissioning: { ...SAY_WHAT_PROFILE.editorial!.commissioning!, era } } }));

  it("history only: the channel's times and the same evidence, the archives favoured as for a channel without a policy", () => {
    const f = withEra({ mix: 'historic', years: { from: null, to: 1899 } });
    expect(recentEvidenceGuide(f.era!, 2026)).toBe(
      'The channel tells historic stories only, up to 1899. A recent story is held to the same evidence as an old one: named, dated and sourced; never rumour, social media posts or unattributed reports; and never a laugh at a living private person.',
    );
    expect(planSystemPrompt(f, 2)).toContain('The channel tells historic stories only, up to 1899.');
    expect(preferredDomains('general', f.era)).toEqual(preferredDomains('general'));
    expect(eraKeyOf(f)).toBe('\nera historic 50 ..1899');
  });

  it('modern only: its times, where a recent story is recorded, the record of recent stories favoured', () => {
    const f = withEra({ mix: 'modern' });
    expect(recentEvidenceGuide(f.era!, 2026)).toMatch(/^The channel tells modern stories only, from 1976 to today, very recent ones included\. For a story from the last 50 years the primary record is court filings/);
    expect(preferredDomains('general', f.era)).toEqual(expect.arrayContaining([...RECENT_RECORD_DOMAINS]));
    expect(eraKeyOf(f)).toBe('\nera modern 50');
  });
});

describe('the research configuration scales with the production', () => {
  it('a film of 15 minutes or more (History & Economics 8–15, every project in no channel) gets the defaults in full', () => {
    expect(scaleResearchConfig(DEFAULT_RESEARCH_CONFIG, { min: 8, max: 15 })).toBe(DEFAULT_RESEARCH_CONFIG);
    expect(scaleResearchConfig(DEFAULT_RESEARCH_CONFIG, { min: 25, max: 36 })).toBe(DEFAULT_RESEARCH_CONFIG);
  });

  it('a 4–7 minute story is researched lighter: fewer queries, sources, fetches and model calls, a lower ceiling, the gate alike', () => {
    const light = scaleResearchConfig(DEFAULT_RESEARCH_CONFIG, { min: 4, max: 7 });
    expect(light).toEqual({
      ...DEFAULT_RESEARCH_CONFIG,
      maxQuestions: 6,
      maxQueriesPerQuestion: 2,
      resultsPerQuery: 5,
      maxSourcesToRetrieve: 21,
      maxOpenAccessLookups: 5,
      maxCostUsd: 18.67,
      gate: { ...DEFAULT_RESEARCH_CONFIG.gate, minClaims: 12, minKeyClaims: 5, minCitedSources: 6, minHighTierSources: 2, minDomains: 4 },
    });
    // Searches: at most 6 × 2 instead of 12 × 4; one read (a model call) per source: at most 21 instead of 45.
    expect(light.maxQuestions * light.maxQueriesPerQuestion).toBe(12);
    expect(DEFAULT_RESEARCH_CONFIG.maxQuestions * DEFAULT_RESEARCH_CONFIG.maxQueriesPerQuestion).toBe(48);
    // What does not scale: shares, concurrency, document limits, efforts.
    for (const k of ['searchConcurrency', 'readConcurrency', 'maxPerDomain', 'maxDocumentChars', 'minDocumentChars', 'effort'] as const) expect(light[k]).toEqual(DEFAULT_RESEARCH_CONFIG[k]);
    expect(light.gate.generalWebShare).toEqual(DEFAULT_RESEARCH_CONFIG.gate.generalWebShare);
    expect(light.gate.minSourceTypes).toBe(DEFAULT_RESEARCH_CONFIG.gate.minSourceTypes);
  });

  it('never below its floors, never above the base, and monotonic in the minutes', () => {
    const tiny = scaleResearchConfig(DEFAULT_RESEARCH_CONFIG, { min: 0.5, max: 1 });
    expect(tiny).toMatchObject({ ...RESEARCH_FLOORS, gate: { ...DEFAULT_RESEARCH_CONFIG.gate, ...RESEARCH_FLOORS.gate } });
    // A base already below a floor (a configured ceiling, a test's small gate) is never raised.
    const small = { ...DEFAULT_RESEARCH_CONFIG, maxSourcesToRetrieve: 10, maxCostUsd: 5, gate: { ...DEFAULT_RESEARCH_CONFIG.gate, minClaims: 3 } };
    expect(scaleResearchConfig(small, { min: 4, max: 7 })).toMatchObject({ maxSourcesToRetrieve: 10, maxCostUsd: 5, gate: { minClaims: 3 } });
    let last = scaleResearchConfig(DEFAULT_RESEARCH_CONFIG, { min: 1, max: 1 });
    for (let max = 2; max <= 16; max++) {
      const next = scaleResearchConfig(DEFAULT_RESEARCH_CONFIG, { min: 1, max });
      for (const k of ['maxQuestions', 'maxQueriesPerQuestion', 'resultsPerQuery', 'maxSourcesToRetrieve', 'maxOpenAccessLookups', 'maxCostUsd'] as const) expect(next[k]).toBeGreaterThanOrEqual(last[k]);
      last = next;
    }
  });

  it('plans fewer questions for a lighter run, and the default plan as always', () => {
    const user = (maxQuestions: number) => planUserPrompt({ title: 'T', topic: 'T', description: null, brief: [], focusAreas: ['A'], maxQuestions });
    expect(user(12)).toMatch(/Produce a research plan of 8–12 questions/);
    expect(user(6)).toMatch(/Produce a research plan of 4–6 questions/);
  });
});
