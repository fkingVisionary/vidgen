import { describe, expect, it } from 'vitest';
import { ChannelStyleGuideContent, historyEconomicsGuide } from './channel.ts';
import { ChannelEditorial, ChannelFormat, ChannelProfile, CommissioningProfile, HISTORY_ECONOMICS_PROFILE, formatOf } from './channel-profile.ts';
import { parseScriptStyle, withScriptStyle } from './script-style.ts';
import { IDEA_SCORE_WEIGHTS, ideaScore } from './studio.ts';

/**
 * The channel profile's defaults are the History & Economics channel as the
 * pipeline made it before profiles: the literals below are copied from the
 * code that used them (the idea scoring, the research plan, the prompts, the
 * packager's thumbnail and description, the uploader), so a default that
 * drifts from today's behaviour fails here.
 */

const TODAY_FOCUS_AREAS = [
  'What actually happened, separated from later retellings',
  'Chronology: a dated sequence of events, with uncertain dates flagged',
  'The thing being traded or valued: what it was, why it was valued, supply and rarity',
  'Economic and social context of the place and period',
  'Participants: who took part, their social background, the scale of participation',
  'Mechanisms: how trading actually worked (venues, contracts, credit, settlement)',
  'Price and quantitative evidence, and where each famous number comes from',
  'The best-known stories and anecdotes: their origin and reliability',
  'The turning point or collapse: what happened, when, and why',
  'Consequences: what changed, what did not, short and long term',
  'Interpretation: what historians and economists dispute; whether common labels (e.g. "bubble", "mania") are deserved',
  'The later narrative: how the story was retold, how myths formed, and claims of modern relevance',
];

const ANTHOLOGY = {
  key: 'ANTHOLOGY',
  label: 'Five-story anthology',
  totalMinutes: { min: 25, max: 36 },
  stories: { min: 5, max: 6, minutesEach: { min: 4, max: 7 } },
  parts: ['COLD_OPEN', 'INTRO', 'STORY', 'TRANSITION', 'CONCLUSION'],
} as const;

const issues = (r: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) => (r.error?.issues ?? []).map((i) => `${i.path.join('.')}: ${i.message}`);

describe('channel profile defaults', () => {
  it('parse({}) is the exported History & Economics profile, and a stored copy reads back the same', () => {
    expect(ChannelProfile.parse({})).toEqual(HISTORY_ECONOMICS_PROFILE);
    expect(ChannelProfile.parse(JSON.parse(JSON.stringify(HISTORY_ECONOMICS_PROFILE)))).toEqual(HISTORY_ECONOMICS_PROFILE);
    // Each parse is a fresh object: changing one never changes the defaults.
    const a = ChannelProfile.parse({});
    a.editorial.researchFocusAreas.push('changed');
    a.editorial.formats[0]!.parts.push('INTRO');
    expect(ChannelProfile.parse({})).toEqual(HISTORY_ECONOMICS_PROFILE);
    expect(Object.isFrozen(HISTORY_ECONOMICS_PROFILE.editorial.formats[0])).toBe(true);
  });

  it("reproduces today's literals", () => {
    const p = HISTORY_ECONOMICS_PROFILE;
    expect(p.identity).toEqual({ descriptor: 'cut-out cartoon history channel', tagline: null, promise: null, audience: null, language: 'en', personality: [], presenter: null });
    expect(p.narrative).toEqual({ framing: 'historical documentary', rules: [] });
    expect(p.visual).toEqual({ medium: 'cut-out cartoon', lighting: 'flat-even', shading: 'none', presence: 'every-scene', periodCostume: true, visualProfileKey: null });
    expect(p.voice).toEqual({ familyId: null, requireExplicit: false, delivery: null });
    expect(p.editorial.researchFocusAreas).toEqual(TODAY_FOCUS_AREAS);
    expect(p.editorial.formats).toEqual([{ key: 'SINGLE_FILM', label: 'Single film', totalMinutes: { min: 8, max: 15 }, stories: null, parts: ['STORY'] }]);
    expect(p.editorial.defaultFormat).toBe('SINGLE_FILM');
    expect(p.thumbnail).toEqual({ layout: 'character-side', background: '#d9b77a', textFill: '#FFD400', textStroke: '#111111', fontFamily: 'DejaVu Sans, Inter, sans-serif', maxWords: 4, mascot: 'none' });
    expect(p.publishing).toEqual({ categoryId: '27', language: 'en', defaultPrivacy: 'private', madeForKids: false, disclosureLine: 'Illustrated and animated with AI-assisted tools; the history is researched from the sources above.' });
    expect(p.production).toEqual({ videoCapUsd: null, animationCapUsd: null, imageModel: null, lookThreshold: null });
    expect(p.brand).toEqual({ colors: [], fonts: [], assets: [] });
    expect(p.quality).toEqual({ notes: [] });
  });

  it("commissions with today's idea weights, so a weighted score equals ideaScore", () => {
    const c = HISTORY_ECONOMICS_PROFILE.editorial.commissioning;
    expect(Object.fromEntries(c.criteria.map((x) => [x.key, x.weight]))).toEqual(IDEA_SCORE_WEIGHTS);
    expect({ strongAt: c.strongAt, reviewAt: c.reviewAt, hardFailures: c.hardFailures }).toEqual({ strongAt: 8.5, reviewAt: 7.5, hardFailures: [] });
    const scores = { interest: 8, evidence: 6.5, fit: 9, novelty: 4 };
    const weighted = Math.round(c.criteria.reduce((s, x) => s + scores[x.key as keyof typeof scores] * x.weight, 0) * 100) / 100;
    expect(weighted).toBe(ideaScore(scores));
  });

  it('a guide version stored before profiles reads as the defaults', () => {
    const guide = historyEconomicsGuide('2026-11-30T00:00:00.000Z');
    expect(guide.profile).toEqual(HISTORY_ECONOMICS_PROFILE);
    const { profile: _none, ...stored } = guide;
    expect(ChannelStyleGuideContent.parse(stored).profile).toEqual(HISTORY_ECONOMICS_PROFILE);
    expect(ChannelStyleGuideContent.parse({ ...stored, profile: {} }).profile).toEqual(HISTORY_ECONOMICS_PROFILE);
  });

  it('is strict: a misspelt field is an error, never a silent default', () => {
    expect(issues(ChannelProfile.safeParse({ identity: { descripter: 'x' } }))).toEqual(['identity: Unrecognized key: "descripter"']);
    expect(ChannelProfile.safeParse({ thumbnails: {} }).success).toBe(false);
    expect(ChannelProfile.safeParse({ thumbnail: { textFill: 'yellow' } }).success).toBe(false);
    expect(ChannelProfile.safeParse({ identity: { language: 'xx' } }).success).toBe(false);
  });
});

describe('formats', () => {
  it('formatOf: the default format for none, the named one, and an error for an unknown key', () => {
    expect(formatOf(HISTORY_ECONOMICS_PROFILE, null).key).toBe('SINGLE_FILM');
    expect(formatOf(HISTORY_ECONOMICS_PROFILE, undefined).key).toBe('SINGLE_FILM');
    expect(formatOf(HISTORY_ECONOMICS_PROFILE, 'SINGLE_FILM').totalMinutes).toEqual({ min: 8, max: 15 });
    expect(() => formatOf(HISTORY_ECONOMICS_PROFILE, 'ANTHOLOGY')).toThrow(/no format "ANTHOLOGY".*SINGLE_FILM/);
    expect(() => formatOf(HISTORY_ECONOMICS_PROFILE, '')).toThrow(/no format ""/);
    const both = ChannelProfile.parse({ editorial: { formats: [ANTHOLOGY, HISTORY_ECONOMICS_PROFILE.editorial.formats[0]], defaultFormat: 'ANTHOLOGY' } });
    expect(formatOf(both, null).label).toBe('Five-story anthology');
    expect(formatOf(both, 'SINGLE_FILM').stories).toBeNull();
  });

  it('a format is consistent: stories for an anthology only, a STORY part, parts once, stories that fit the episode', () => {
    expect(ChannelFormat.safeParse(ANTHOLOGY).success).toBe(true);
    expect(issues(ChannelFormat.safeParse({ ...ANTHOLOGY, stories: null }))).toEqual(['stories: an anthology needs its story count and length']);
    expect(issues(ChannelFormat.safeParse({ ...HISTORY_ECONOMICS_PROFILE.editorial.formats[0], stories: ANTHOLOGY.stories }))).toEqual(['stories: a single film tells one story: stories must be null']);
    expect(issues(ChannelFormat.safeParse({ ...ANTHOLOGY, parts: ['COLD_OPEN', 'CONCLUSION'] }))).toEqual(['parts: every format has a STORY part']);
    expect(ChannelFormat.safeParse({ ...ANTHOLOGY, parts: ['STORY', 'STORY'] }).success).toBe(false);
    expect(ChannelFormat.safeParse({ ...ANTHOLOGY, parts: ['STORY', 'EPILOGUE'] }).success).toBe(false);
    expect(ChannelFormat.safeParse({ ...ANTHOLOGY, totalMinutes: { min: 36, max: 25 } }).success).toBe(false);
    // Five stories of at least 8 minutes never fit in 36 minutes; six of at most 3 never fill 25.
    expect(issues(ChannelFormat.safeParse({ ...ANTHOLOGY, stories: { min: 5, max: 6, minutesEach: { min: 8, max: 9 } } }))).toEqual(['stories: the fewest, shortest stories already run past the longest episode']);
    expect(issues(ChannelFormat.safeParse({ ...ANTHOLOGY, stories: { min: 5, max: 6, minutesEach: { min: 2, max: 3 } } }))).toEqual(['stories: even the most, longest stories cannot fill the shortest episode']);
  });

  it('the default format is one of the formats, and no format is listed twice', () => {
    expect(issues(ChannelEditorial.safeParse({ formats: [ANTHOLOGY] }))).toEqual(["defaultFormat: the default format SINGLE_FILM is not one of the channel's formats"]);
    expect(ChannelEditorial.safeParse({ formats: [ANTHOLOGY], defaultFormat: 'ANTHOLOGY' }).success).toBe(true);
    expect(issues(ChannelEditorial.safeParse({ formats: [ANTHOLOGY, ANTHOLOGY], defaultFormat: 'ANTHOLOGY' }))).toEqual(['formats: a format is listed twice']);
  });
});

describe('commissioning', () => {
  const criterion = (key: string, weight: number) => ({ key, label: key, weight, guidance: `How good is the ${key}?` });

  it('takes weights that sum to 1 (within 0.001), with unique keys', () => {
    // The six weighted criteria of a broad curiosity channel.
    const six = [criterion('curiosity', 0.2), criterion('narrative-depth', 0.2), criterion('evidence', 0.2), criterion('visual-potential', 0.15), criterion('originality', 0.15), criterion('runtime', 0.1)];
    expect(CommissioningProfile.safeParse({ criteria: six }).success).toBe(true);
    expect(CommissioningProfile.safeParse({ criteria: [criterion('a', 0.5), criterion('b', 0.4995)] }).success).toBe(true);
    expect(issues(CommissioningProfile.safeParse({ criteria: [criterion('a', 0.5), criterion('b', 0.49)] }))).toEqual(['criteria: criterion weights sum to 0.99, not 1']);
    expect(issues(CommissioningProfile.safeParse({ criteria: [criterion('a', 0.5), criterion('a', 0.5)] }))).toEqual(['criteria: criterion keys repeat']);
    expect(CommissioningProfile.safeParse({ criteria: [] }).success).toBe(false);
    expect(CommissioningProfile.safeParse({ criteria: [criterion('Not A Key', 1)] }).success).toBe(false);
  });

  it('reviews below the strong score, both on the 0–10 scale', () => {
    expect(CommissioningProfile.safeParse({ strongAt: 9, reviewAt: 7 }).success).toBe(true);
    expect(issues(CommissioningProfile.safeParse({ strongAt: 7.5, reviewAt: 7.5 }))).toEqual(['reviewAt: reviewAt must be below strongAt']);
    expect(CommissioningProfile.safeParse({ strongAt: 11 }).success).toBe(false);
    expect(CommissioningProfile.safeParse({ reviewAt: -1 }).success).toBe(false);
  });
});

describe('script style keys', () => {
  it('an unknown style is an error where it is read; none is a documentary', () => {
    expect(parseScriptStyle(null).key).toBe('DOCUMENTARY');
    expect(parseScriptStyle(undefined).key).toBe('DOCUMENTARY');
    expect(parseScriptStyle('ANIMATED_EXPLAINER').key).toBe('ANIMATED_EXPLAINER');
    expect(() => parseScriptStyle('NOT_A_STYLE')).toThrow(/Unknown script style "NOT_A_STYLE"/);
    expect(() => parseScriptStyle('')).toThrow(/Unknown script style/);
    expect(() => withScriptStyle('SYSTEM', 'NOT_A_STYLE' as 'DOCUMENTARY', 'script')).toThrow(/Unknown script style/);
    expect(ChannelStyleGuideContent.safeParse({ ...historyEconomicsGuide('2026-11-30T00:00:00.000Z'), scriptStyle: 'NOT_A_STYLE' }).success).toBe(false);
  });
});
