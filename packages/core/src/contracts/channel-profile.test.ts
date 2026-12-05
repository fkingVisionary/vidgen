import { describe, expect, it } from 'vitest';
import { SAY_WHAT_PROFILE_V1 } from '../../../../test/fixtures/say-what-profile.ts';
import { ChannelStyleGuideContent, CreateChannelInput, NewChannelGuideContent, historyEconomicsGuide } from './channel.ts';
import {
  ChannelEditorial,
  ChannelFormat,
  ChannelProfile,
  ChannelSfx,
  CommissioningProfile,
  HISTORY_ECONOMICS_PROFILE,
  LOOK_THRESHOLD_RANGE,
  NewChannelProfile,
  PROFILE_FIELDS_WITHOUT_DEFAULT,
  criterionLine,
  firstFontFamily,
  formatOf,
  productionMinutes,
} from './channel-profile.ts';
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
  parts: [
    { part: 'COLD_OPEN', seconds: { min: 30, max: 60 } },
    { part: 'INTRO', seconds: { min: 20, max: 40 } },
    { part: 'STORY', seconds: null },
    { part: 'TRANSITION', seconds: { min: 5, max: 15 } },
    { part: 'CONCLUSION', seconds: { min: 45, max: 90 } },
  ],
} as const;

const PRESENTER = { castKey: 'say-what-presenter', name: 'The presenter' };

const issues = (r: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) => (r.error?.issues ?? []).map((i) => `${i.path.join('.')}: ${i.message}`);

describe('channel profile defaults', () => {
  it('parse({}) is the exported History & Economics profile, and a stored copy reads back the same', () => {
    expect(ChannelProfile.parse({})).toEqual(HISTORY_ECONOMICS_PROFILE);
    expect(ChannelProfile.parse(JSON.parse(JSON.stringify(HISTORY_ECONOMICS_PROFILE)))).toEqual(HISTORY_ECONOMICS_PROFILE);
    // Each parse is a fresh object: changing one never changes the defaults.
    const a = ChannelProfile.parse({});
    a.editorial.researchFocusAreas.push('changed');
    a.editorial.formats[0]!.parts.push({ part: 'INTRO', seconds: { min: 20, max: 40 } });
    expect(ChannelProfile.parse({})).toEqual(HISTORY_ECONOMICS_PROFILE);
    expect(Object.isFrozen(HISTORY_ECONOMICS_PROFILE.editorial.formats[0])).toBe(true);
  });

  it("reproduces today's literals", () => {
    const p = HISTORY_ECONOMICS_PROFILE;
    expect(p.identity).toEqual({ descriptor: 'cut-out cartoon history channel', tagline: null, promise: null, audience: null, language: 'en', personality: [], presenter: null });
    expect(p.narrative).toEqual({ framing: 'historical documentary', fictionDevices: 'allowed' });
    expect(p.visual).toEqual({ medium: 'cut-out cartoon', lighting: 'flat-even', shading: 'none', presence: 'every-scene', periodCostume: true, visualProfileFamilyId: null, render: null });
    expect(p.voice).toEqual({ requireExplicit: false, delivery: null });
    expect(p.editorial.researchFocusAreas).toEqual(TODAY_FOCUS_AREAS);
    expect(p.editorial.formats).toEqual([{ key: 'SINGLE_FILM', label: 'Single film', totalMinutes: { min: 8, max: 15 }, stories: null, parts: [{ part: 'STORY', seconds: null }] }]);
    expect(p.editorial.defaultFormat).toBe('SINGLE_FILM');
    expect(p.thumbnail).toEqual({ layouts: ['character-side'], background: '#d9b77a', textFill: '#FFD400', textStroke: '#111111', accent: null, fontFamily: 'DejaVu Sans, Inter, sans-serif', maxWords: 4, mascot: 'none' });
    // Gate 2 offers "public" first today (ApprovePublishInput, the publish form): the default privacy is that.
    expect(p.publishing).toEqual({ categoryId: '27', defaultPrivacy: 'public', madeForKids: false, disclosureLine: 'Illustrated and animated with AI-assisted tools; the history is researched from the sources above.' });
    expect(p.production).toEqual({ videoCapUsd: null, animationCapUsd: null, imageModel: null, lookThreshold: null });
    expect(p.brand).toEqual({ colors: [], fonts: [], assets: [] });
    expect(Object.keys(p)).toEqual(['identity', 'editorial', 'narrative', 'voice', 'visual', 'brand', 'thumbnail', 'production', 'publishing']);
  });

  it("commissions with today's idea weights and questions, and no automatic threshold (a person decides every idea)", () => {
    const c = HISTORY_ECONOMICS_PROFILE.editorial.commissioning;
    expect(Object.fromEntries(c.criteria.map((x) => [x.key, x.weight]))).toEqual(IDEA_SCORE_WEIGHTS);
    expect({ strongAt: c.strongAt, reviewAt: c.reviewAt, hardFailures: c.hardFailures }).toEqual({ strongAt: null, reviewAt: null, hardFailures: [] });
    const scores = { interest: 8, evidence: 6.5, fit: 9, novelty: 4 };
    const weighted = Math.round(c.criteria.reduce((s, x) => s + scores[x.key as keyof typeof scores] * x.weight, 0) * 100) / 100;
    expect(weighted).toBe(ideaScore(scores));
    // The lines the Ideas agent's prompt asks under SCORE HONESTLY (its own test compares them with the prompt).
    expect(c.criteria.map(criterionLine)).toEqual([
      "- interest: would this channel's audience click the title and thumbnail, and stay?",
      '- evidence: is it documented well enough to tell at this length without guessing?',
      '- fit: does it fit the niche, the script style and the rules?',
      "- novelty: is it fresh against the channel's history and the obvious takes?",
    ]);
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
    expect(ChannelProfile.safeParse({ narrative: { rules: [] } }).success).toBe(false);
  });
});

describe('a new channel states its creative fields', () => {
  it("a channel's fiction policy: History & Economics allows fiction devices, Say What? forbids them, nothing else is read", () => {
    expect(HISTORY_ECONOMICS_PROFILE.narrative.fictionDevices).toBe('allowed');
    expect(ChannelProfile.parse({}).narrative.fictionDevices).toBe('allowed');
    expect(NewChannelProfile.parse(SAY_WHAT_PROFILE_V1).narrative.fictionDevices).toBe('forbidden');
    expect(ChannelProfile.safeParse({ narrative: { fictionDevices: 'sometimes' } }).success).toBe(false);
  });

  it("a channel's research lens: History & Economics researches economic history, Say What? any true story", () => {
    expect(HISTORY_ECONOMICS_PROFILE.editorial.researchLens).toBe('economic-history');
    expect(ChannelProfile.parse({}).editorial.researchLens).toBe('economic-history');
    expect(NewChannelProfile.parse(SAY_WHAT_PROFILE_V1).editorial.researchLens).toBe('general');
    expect(ChannelProfile.safeParse({ editorial: { researchLens: 'economics' } }).success).toBe(false);
  });

  it('the full Say What? profile from its bible parses: anthology parts, commissioning, voice, look, presenter, brand, thumbnail', () => {
    const p = NewChannelProfile.parse(SAY_WHAT_PROFILE_V1);
    expect(ChannelProfile.parse(SAY_WHAT_PROFILE_V1)).toEqual(p);
    const anthology = formatOf(p, null);
    expect(anthology).toMatchObject({ key: 'ANTHOLOGY', totalMinutes: { min: 25, max: 36 }, stories: { min: 5, max: 6, minutesEach: { min: 4, max: 7 } } });
    expect(anthology.parts.map((x) => [x.part, x.seconds])).toEqual([
      ['COLD_OPEN', { min: 30, max: 60 }],
      ['INTRO', { min: 20, max: 40 }],
      ['STORY', null],
      ['TRANSITION', { min: 5, max: 15 }],
      ['CONCLUSION', { min: 45, max: 90 }],
    ]);
    // One production is one story of the episode.
    expect(productionMinutes(anthology)).toEqual({ min: 4, max: 7 });
    expect(productionMinutes(formatOf(HISTORY_ECONOMICS_PROFILE, null))).toEqual({ min: 8, max: 15 });
    expect(p.editorial.commissioning).toMatchObject({ strongAt: 8.5, reviewAt: 7.5 });
    expect(p.editorial.commissioning.criteria.map((c) => [c.key, c.weight])).toEqual([
      ['curiosity', 0.2],
      ['narrative-depth', 0.2],
      ['evidence', 0.2],
      ['visual-potential', 0.15],
      ['originality', 0.15],
      ['runtime', 0.1],
    ]);
    expect(p.editorial.commissioning.hardFailures).toHaveLength(6);
    expect(p.voice).toEqual({ requireExplicit: true, delivery: expect.stringMatching(/^Warm, curious/) });
    // The cut-out cartoon look (the owner's decision SW-021), with only the presenter as a recurring figure.
    expect(p.visual).toMatchObject({ medium: 'cut-out cartoon', lighting: 'flat-even', shading: 'none', presence: 'presenter-only', render: { fonts: { display: '"Bebas Neue", sans-serif' } } });
    expect(p.identity.presenter).toEqual({ castKey: 'say-what-presenter', name: 'The Say What? presenter', aliases: ['the Say What? mascot', 'retro television presenter'], look: expect.stringMatching(/^a retro television set for a head: yellow casing, white screen/) });
    // A presenter stated with its key and name alone has no aliases and no look written yet.
    expect(ChannelProfile.parse({ identity: { presenter: PRESENTER } }).identity.presenter).toEqual({ ...PRESENTER, aliases: [], look: null });
    expect(p.brand.colors.map((c) => c.hex)).toEqual(['#FFD700', '#FFFFFF', '#0B0B0E', '#E53935']);
    expect(p.brand.fonts.map((f) => [f.family, f.weights])).toEqual([
      ['Bebas Neue', [400]],
      ['Montserrat', [800]],
      ['Montserrat', [400, 500]],
    ]);
    expect(p.thumbnail).toMatchObject({ layouts: ['subject-dominant', 'mascot-reaction', 'character-side'], accent: '#E53935', mascot: 'optional' });
    // A guide version of the new channel with it is a valid creation.
    const guide = { ...historyEconomicsGuide('2026-12-01T00:00:00.000Z'), profile: SAY_WHAT_PROFILE_V1 };
    expect(CreateChannelInput.safeParse({ slug: 'say-what', name: 'Say What?', guide }).success).toBe(true);
  });

  it('a new profile that leaves a creative field out is refused, naming each one, never filled with History & Economics', () => {
    const r = NewChannelProfile.safeParse({ identity: { tagline: 'That Actually Happened.' } });
    expect(r.success).toBe(false);
    expect(issues(r)).toEqual(PROFILE_FIELDS_WITHOUT_DEFAULT.map((path) => `${path.join('.')}: a new profile states this (it has no default)`));
    const { narrative: _n, ...noNarrative } = SAY_WHAT_PROFILE_V1;
    expect(issues(NewChannelProfile.safeParse(noNarrative))).toEqual(['narrative.framing: a new profile states this (it has no default)', 'narrative.fictionDevices: a new profile states this (it has no default)']);
    // Stated as null where null is allowed is stated.
    expect(NewChannelProfile.safeParse({ ...SAY_WHAT_PROFILE_V1, identity: { ...SAY_WHAT_PROFILE_V1.identity, audience: null } }).success).toBe(true);
    // Commissioning is stated field by field: an empty one would be History & Economics' criteria; no bands is stated as null.
    const commissioning = (c: object) => ({ ...SAY_WHAT_PROFILE_V1, editorial: { ...SAY_WHAT_PROFILE_V1.editorial, commissioning: c } });
    expect(issues(NewChannelProfile.safeParse(commissioning({})))).toEqual(['criteria', 'strongAt', 'reviewAt'].map((f) => `editorial.commissioning.${f}: a new profile states this (it has no default)`));
    const { strongAt: _s, ...noBar } = SAY_WHAT_PROFILE_V1.editorial!.commissioning!;
    expect(issues(NewChannelProfile.safeParse(commissioning(noBar)))).toEqual(['editorial.commissioning.strongAt: a new profile states this (it has no default)']);
    const personDecides = NewChannelProfile.parse(commissioning({ ...SAY_WHAT_PROFILE_V1.editorial!.commissioning, strongAt: null, reviewAt: null }));
    expect(personDecides.editorial.commissioning).toMatchObject({ strongAt: null, reviewAt: null });
    expect(personDecides.editorial.commissioning.criteria.map((x) => x.key)).not.toContain('interest');
    // A blank (as the new-channel template leaves these fields) or the placeholder descriptor is not stated.
    const descriptor = (d: string) => issues(NewChannelProfile.safeParse({ ...SAY_WHAT_PROFILE_V1, identity: { ...SAY_WHAT_PROFILE_V1.identity, descriptor: d } }));
    for (const d of ['', '  ', 'describe the new channel here', 'Describe the new channel here ']) expect(descriptor(d)).toEqual(['identity.descriptor: a new profile states this (it has no default)']);
    expect(issues(NewChannelProfile.safeParse(commissioning({ ...SAY_WHAT_PROFILE_V1.editorial!.commissioning, criteria: '' })))).toEqual(['editorial.commissioning.criteria: a new profile states this (it has no default)']);
    expect(NewChannelProfile.safeParse(null).success).toBe(false);
    // Creating a channel goes through it; reading a stored version does not (the defaults are for versions stored before profiles).
    const { profile: _p, ...stored } = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
    expect(NewChannelGuideContent.safeParse(stored).success).toBe(false);
    expect(NewChannelGuideContent.safeParse({ ...stored, profile: {} }).success).toBe(false);
    expect(NewChannelGuideContent.safeParse({ ...stored, profile: HISTORY_ECONOMICS_PROFILE }).success).toBe(true);
    expect(ChannelStyleGuideContent.parse({ ...stored, profile: {} }).profile).toEqual(HISTORY_ECONOMICS_PROFILE);
  });

  it('its sections agree: a presenter for a presenter-only stage or a mascot thumbnail, a mascot for the mascot layout, brand colours and fonts once registered', () => {
    const base = ChannelProfile.parse(SAY_WHAT_PROFILE_V1);
    const noPresenter = { ...base, identity: { ...base.identity, presenter: null } };
    expect(issues(ChannelProfile.safeParse(noPresenter))).toEqual([
      'visual.presence: a presenter-only stage needs identity.presenter',
      'thumbnail.mascot: a thumbnail mascot ("optional") needs identity.presenter',
      'thumbnail.layouts: the mascot-reaction layout needs identity.presenter',
    ]);
    expect(issues(ChannelProfile.safeParse({ identity: { presenter: PRESENTER }, thumbnail: { layouts: ['mascot-reaction'] } }))).toEqual(['thumbnail.mascot: the mascot-reaction layout needs thumbnail.mascot other than "none"']);
    expect(ChannelProfile.safeParse({ identity: { presenter: PRESENTER }, visual: { presence: 'presenter-only' }, thumbnail: { layouts: ['mascot-reaction'], mascot: 'preferred' } }).success).toBe(true);
    expect(issues(ChannelProfile.safeParse({ ...base, thumbnail: { ...base.thumbnail, background: '#d9b77a', fontFamily: 'DejaVu Sans, sans-serif' } }))).toEqual([
      'thumbnail.background: thumbnail.background #d9b77a is not one of the brand colours',
      'thumbnail.fontFamily: the font "DejaVu Sans" is not one of the brand fonts (Bebas Neue, Montserrat)',
    ]);
    expect(issues(ChannelProfile.safeParse({ ...base, visual: { ...base.visual, render: { ...base.visual.render!, fonts: { ...base.visual.render!.fonts, caption: 'Arial' } } } }))).toEqual(['visual.render.fonts.caption: the font "Arial" is not one of the brand fonts (Bebas Neue, Montserrat)']);
    expect(ChannelProfile.safeParse({ ...base, thumbnail: { ...base.thumbnail, textFill: '#ffd700' } }).success).toBe(true);
    // Without registered brand colours and fonts, the thumbnail's own are free (History & Economics).
    expect(ChannelProfile.safeParse({ thumbnail: { background: '#123456' } }).success).toBe(true);
    // A font file must be a brand asset of role "font"; font roles are unique.
    expect(issues(ChannelProfile.safeParse({ ...base, brand: { ...base.brand, fonts: [{ ...base.brand.fonts[0]!, assetKey: 'mascot-master' }, ...base.brand.fonts.slice(1)] } }))).toEqual(['brand.fonts.0.assetKey: the font file "mascot-master" is not a brand asset of role "font"']);
    expect(issues(ChannelProfile.safeParse({ ...base, brand: { ...base.brand, fonts: [base.brand.fonts[0]!, base.brand.fonts[1]!, { ...base.brand.fonts[2]!, role: 'headlines' }] } }))).toEqual(['brand.fonts: font roles repeat']);
    expect(firstFontFamily('"Bebas Neue", sans-serif')).toBe('Bebas Neue');
    expect(firstFontFamily("'Montserrat' , Arial")).toBe('Montserrat');
    expect(firstFontFamily('DejaVu Sans, Inter, sans-serif')).toBe('DejaVu Sans');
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
    const story = { part: 'STORY', seconds: null } as const;
    expect(issues(ChannelFormat.safeParse({ ...ANTHOLOGY, parts: [ANTHOLOGY.parts[0], ANTHOLOGY.parts[4]] }))).toEqual(['parts: every format has a STORY part']);
    expect(issues(ChannelFormat.safeParse({ ...ANTHOLOGY, parts: [story, story] }))).toEqual(['parts: parts repeat']);
    expect(ChannelFormat.safeParse({ ...ANTHOLOGY, parts: [story, { part: 'EPILOGUE', seconds: { min: 5, max: 10 } }] }).success).toBe(false);
    // A STORY part's length is the format's; every other part states its own.
    expect(issues(ChannelFormat.safeParse({ ...ANTHOLOGY, parts: [{ part: 'STORY', seconds: { min: 60, max: 90 } }] }))).toEqual(["parts.0.seconds: a STORY part's length is the format's: seconds must be null"]);
    expect(issues(ChannelFormat.safeParse({ ...ANTHOLOGY, parts: [story, { part: 'COLD_OPEN', seconds: null }] }))).toEqual(['parts.1.seconds: the COLD_OPEN part needs its length in seconds']);
    expect(ChannelFormat.safeParse({ ...ANTHOLOGY, parts: [story, { part: 'INTRO', seconds: { min: 40, max: 20 } }] }).success).toBe(false);
    expect(ChannelFormat.safeParse({ ...ANTHOLOGY, totalMinutes: { min: 36, max: 25 } }).success).toBe(false);
    // Five stories of at least 8 minutes never fit in 36 minutes; six of at most 3 never fill 25 (with the parts around them).
    expect(issues(ChannelFormat.safeParse({ ...ANTHOLOGY, stories: { min: 5, max: 6, minutesEach: { min: 8, max: 9 } } }))).toEqual(['stories: the fewest, shortest stories already run past the longest episode']);
    expect(issues(ChannelFormat.safeParse({ ...ANTHOLOGY, stories: { min: 5, max: 6, minutesEach: { min: 2, max: 3 } } }))).toEqual(['stories: even the most, longest stories cannot fill the shortest episode']);
    // The parts count: five 6-minute stories (30) fit 31 minutes alone, not with a 2-minute cold open and the rest.
    const tight = { ...ANTHOLOGY, totalMinutes: { min: 25, max: 31 }, stories: { min: 5, max: 5, minutesEach: { min: 6, max: 7 } }, parts: [{ part: 'COLD_OPEN', seconds: { min: 120, max: 120 } }, story, { part: 'TRANSITION', seconds: { min: 10, max: 15 } }] };
    expect(issues(ChannelFormat.safeParse(tight))).toEqual(['stories: the fewest, shortest stories already run past the longest episode']);
    expect(ChannelFormat.safeParse({ ...tight, parts: [story] }).success).toBe(true);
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

  it('thresholds come together or not at all, review below strong, both on the 0–10 scale', () => {
    expect(CommissioningProfile.safeParse({ strongAt: 9, reviewAt: 7 }).success).toBe(true);
    expect(CommissioningProfile.parse({})).toMatchObject({ strongAt: null, reviewAt: null });
    expect(issues(CommissioningProfile.safeParse({ strongAt: 7.5, reviewAt: 7.5 }))).toEqual(['reviewAt: reviewAt must be below strongAt']);
    expect(issues(CommissioningProfile.safeParse({ strongAt: 8.5 }))).toEqual(['reviewAt: strongAt and reviewAt are set together (or both null: a person decides every idea)']);
    expect(issues(CommissioningProfile.safeParse({ reviewAt: 7.5 }))).toEqual(['strongAt: strongAt and reviewAt are set together (or both null: a person decides every idea)']);
    expect(CommissioningProfile.safeParse({ strongAt: 11, reviewAt: 7 }).success).toBe(false);
    expect(CommissioningProfile.safeParse({ strongAt: 9, reviewAt: -1 }).success).toBe(false);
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

describe("the profile's burned-in captions", () => {
  it('are on unless a profile says otherwise: absent from every version stored before, and from History & Economics', () => {
    expect(ChannelProfile.parse({}).visual).not.toHaveProperty('burnInCaptions');
    expect(HISTORY_ECONOMICS_PROFILE.visual).not.toHaveProperty('burnInCaptions');
    expect(NewChannelProfile.parse(SAY_WHAT_PROFILE_V1).visual).not.toHaveProperty('burnInCaptions');
    expect(ChannelProfile.parse({ visual: { burnInCaptions: false } }).visual.burnInCaptions).toBe(false);
    expect(NewChannelProfile.parse({ ...SAY_WHAT_PROFILE_V1, visual: { ...SAY_WHAT_PROFILE_V1.visual, burnInCaptions: false } }).visual.burnInCaptions).toBe(false);
    expect(ChannelProfile.safeParse({ visual: { burnInCaptions: 'no' } }).success).toBe(false);
  });
});

describe('the narrator on screen (SW-024)', () => {
  const NARRATOR = { targetCoverage: 0.75, minCoverage: 0.6, height: 0.42, maxAwayMs: 15_000 };
  const withNarrator = (narrator: unknown) => ({ ...SAY_WHAT_PROFILE_V1, visual: { ...SAY_WHAT_PROFILE_V1.visual, narrator } });

  it('is absent from the defaults, History & Economics and every version stored before it, which read back unchanged', () => {
    expect(ChannelProfile.parse({}).visual).not.toHaveProperty('narrator');
    expect(HISTORY_ECONOMICS_PROFILE.visual).not.toHaveProperty('narrator');
    expect(JSON.stringify(ChannelProfile.parse({}))).toBe(JSON.stringify(HISTORY_ECONOMICS_PROFILE));
    // Say What? as stored before it (PRES-6 switches him on).
    const sayWhat = NewChannelProfile.parse(SAY_WHAT_PROFILE_V1);
    expect(sayWhat.visual).not.toHaveProperty('narrator');
    expect(JSON.stringify(ChannelProfile.parse(JSON.parse(JSON.stringify(sayWhat))))).toBe(JSON.stringify(sayWhat));
    const guide = historyEconomicsGuide('2026-11-30T00:00:00.000Z');
    expect(JSON.stringify(ChannelStyleGuideContent.parse(JSON.parse(JSON.stringify(guide))))).toBe(JSON.stringify(guide));
  });

  it("parses on a presenter-only channel with a presenter, and reads back the same (the lead's defaults: 0.75, 0.60, 0.42, 15 s)", () => {
    const p = NewChannelProfile.parse(withNarrator(NARRATOR));
    expect(p.visual.narrator).toEqual(NARRATOR);
    expect(ChannelProfile.parse(JSON.parse(JSON.stringify(p)))).toEqual(p);
    // It sits after presence, so a stored profile with it keeps its order.
    expect(Object.keys(p.visual).indexOf('narrator')).toBe(Object.keys(p.visual).indexOf('presence') + 1);
  });

  it('needs presence "presenter-only" and identity.presenter', () => {
    const base = ChannelProfile.parse(withNarrator(NARRATOR));
    expect(issues(ChannelProfile.safeParse({ ...base, visual: { ...base.visual, presence: 'every-scene' } }))).toEqual(['visual.narrator: the narrator on screen needs visual.presence "presenter-only" (not "every-scene")']);
    expect(issues(ChannelProfile.safeParse({ ...base, visual: { ...base.visual, presence: 'none' } }))).toEqual(['visual.narrator: the narrator on screen needs visual.presence "presenter-only" (not "none")']);
    expect(issues(ChannelProfile.safeParse({ ...base, identity: { ...base.identity, presenter: null } }))).toEqual([
      'visual.presence: a presenter-only stage needs identity.presenter',
      'visual.narrator: the narrator on screen needs identity.presenter',
      'thumbnail.mascot: a thumbnail mascot ("optional") needs identity.presenter',
      'thumbnail.layouts: the mascot-reaction layout needs identity.presenter',
    ]);
    // History & Economics' every-scene stage with no presenter: both rules.
    expect(issues(ChannelProfile.safeParse({ visual: { narrator: NARRATOR } }))).toEqual([
      'visual.narrator: the narrator on screen needs identity.presenter',
      'visual.narrator: the narrator on screen needs visual.presence "presenter-only" (not "every-scene")',
    ]);
    expect(ChannelProfile.safeParse({ identity: { presenter: PRESENTER }, visual: { presence: 'presenter-only', narrator: NARRATOR } }).success).toBe(true);
  });

  it('keeps minCoverage at or under targetCoverage, every field stated and in range, strict', () => {
    const n = (over: Record<string, unknown>) => ChannelProfile.safeParse(withNarrator({ ...NARRATOR, ...over }));
    expect(n({ minCoverage: 0.75 }).success).toBe(true);
    expect(issues(n({ minCoverage: 0.8 }))).toEqual(['visual.narrator.minCoverage: minCoverage is above targetCoverage']);
    for (const ok of [{ targetCoverage: 0.3, minCoverage: 0 }, { targetCoverage: 0.95, minCoverage: 0.95 }, { height: 0.3 }, { height: 0.5 }, { maxAwayMs: 4000 }, { maxAwayMs: 60_000 }]) expect(n(ok).success, JSON.stringify(ok)).toBe(true);
    for (const bad of [{ targetCoverage: 0.29, minCoverage: 0 }, { targetCoverage: 0.96 }, { minCoverage: -0.1 }, { height: 0.29 }, { height: 0.51 }, { maxAwayMs: 3999 }, { maxAwayMs: 60_001 }, { maxAwayMs: 15_000.5 }]) {
      expect(n(bad).success, JSON.stringify(bad)).toBe(false);
    }
    const { height: _h, ...noHeight } = NARRATOR;
    expect(ChannelProfile.safeParse(withNarrator(noHeight)).success).toBe(false);
    expect(issues(n({ corner: 'bottom-right' }))).toEqual(['visual.narrator: Unrecognized key: "corner"']);
  });
});

describe("a channel's look bar", () => {
  const withBar = (lookThreshold: number | null) => ({ ...SAY_WHAT_PROFILE_V1, production: { ...SAY_WHAT_PROFILE_V1.production, lookThreshold } });

  it('is between 4 and 9 in a new profile, or none (the studio setting)', () => {
    expect(LOOK_THRESHOLD_RANGE).toEqual({ min: 4, max: 9 });
    for (const ok of [null, 4, 6.5, 9]) expect(NewChannelProfile.safeParse(withBar(ok)).success, String(ok)).toBe(true);
    for (const bad of [0, 3.9, 9.5, 10]) {
      const r = NewChannelProfile.safeParse(withBar(bad));
      expect(r.success, String(bad)).toBe(false);
      expect(JSON.stringify(r.error?.issues)).toMatch(/a look bar is between 4 and 9/);
    }
  });

  it('of a version stored before is read as it was', () => {
    expect(ChannelProfile.parse({ production: { lookThreshold: 2 } }).production.lookThreshold).toBe(2);
  });
});

describe("a channel's episode budget", () => {
  const withCap = (episodeCapUsd: unknown) => ({ ...SAY_WHAT_PROFILE_V1, production: { ...SAY_WHAT_PROFILE_V1.production, episodeCapUsd } });

  it('is absent from every guide stored before it and from History & Economics, which read back unchanged', () => {
    expect(ChannelProfile.parse({}).production).not.toHaveProperty('episodeCapUsd');
    expect(HISTORY_ECONOMICS_PROFILE.production).not.toHaveProperty('episodeCapUsd');
    const guide = historyEconomicsGuide('2026-11-30T00:00:00.000Z');
    expect(ChannelStyleGuideContent.parse(JSON.parse(JSON.stringify(guide)))).toEqual(guide);
    // The Say What? profile as stored before the field: no episode budget, so it is never pitched an episode.
    const sayWhat = NewChannelProfile.parse(SAY_WHAT_PROFILE_V1);
    expect(sayWhat.production).toEqual({ videoCapUsd: null, animationCapUsd: null, imageModel: null, lookThreshold: null });
    expect(ChannelProfile.parse(JSON.parse(JSON.stringify(sayWhat)))).toEqual(sayWhat);
  });

  it('the Say What? profile with its episode budget parses, and reads back the same (US$110 for five stories, SW-012)', () => {
    const p = NewChannelProfile.parse(withCap(110));
    expect(p.production).toEqual({ videoCapUsd: null, animationCapUsd: null, imageModel: null, lookThreshold: null, episodeCapUsd: 110 });
    expect(ChannelProfile.parse(JSON.parse(JSON.stringify(p)))).toEqual(p);
    const { profile: _none, ...rest } = historyEconomicsGuide('2026-11-30T00:00:00.000Z');
    expect(NewChannelGuideContent.parse({ ...rest, profile: withCap(110) }).profile.production.episodeCapUsd).toBe(110);
  });

  it('is between US$1 and US$1000, or none', () => {
    for (const ok of [null, 1, 66, 110, 1000]) expect(NewChannelProfile.safeParse(withCap(ok)).success, String(ok)).toBe(true);
    for (const bad of [0, 0.99, 1000.01, -110, '110']) expect(NewChannelProfile.safeParse(withCap(bad)).success, String(bad)).toBe(false);
    expect(ChannelProfile.parse({ production: { episodeCapUsd: null } }).production.episodeCapUsd).toBeNull();
    expect(ChannelProfile.safeParse({ production: { episodeCapUsd: 0 } }).success).toBe(false);
  });
});

describe('sound effects (SW-030)', () => {
  const SFX = { ambience: { underSpeechDbBelowVoice: 30, betweenSpeechDbBelowVoice: 18 }, spot: { dbBelowVoice: 20, maxPerMinute: 4 }, fadeMs: { min: 300, max: 800 }, toleranceDb: 2, sectionClearMs: 2500 };
  const withSfx = (sfx: unknown) => ({ ...SAY_WHAT_PROFILE_V1, sfx });

  it('are absent from the defaults, History & Economics and every version stored before them, which read back unchanged', () => {
    expect(ChannelProfile.parse({})).not.toHaveProperty('sfx');
    expect(HISTORY_ECONOMICS_PROFILE).not.toHaveProperty('sfx');
    expect(JSON.stringify(ChannelProfile.parse({}))).toBe(JSON.stringify(HISTORY_ECONOMICS_PROFILE));
    const sayWhat = NewChannelProfile.parse(SAY_WHAT_PROFILE_V1);
    expect(sayWhat).not.toHaveProperty('sfx');
    expect(JSON.stringify(ChannelProfile.parse(JSON.parse(JSON.stringify(sayWhat))))).toBe(JSON.stringify(sayWhat));
    const guide = historyEconomicsGuide('2026-11-30T00:00:00.000Z');
    expect(JSON.stringify(ChannelStyleGuideContent.parse(JSON.parse(JSON.stringify(guide))))).toBe(JSON.stringify(guide));
  });

  it("parse on any channel and read back the same (the lead's defaults: 30 and 18 dB for ambience, 20 dB for a spot effect)", () => {
    const p = NewChannelProfile.parse(withSfx(SFX));
    expect(p.sfx).toEqual(SFX);
    expect(ChannelProfile.parse(JSON.parse(JSON.stringify(p)))).toEqual(p);
    // Nothing else is needed: History & Economics' defaults with sound effects parse too.
    expect(ChannelProfile.parse({ sfx: SFX }).sfx).toEqual(SFX);
  });

  it('keep between speech at or above under speech and the fades in order, every field stated and in range, strict', () => {
    const s = (over: Record<string, unknown>) => ChannelSfx.safeParse({ ...SFX, ...over });
    expect(s({ ambience: { underSpeechDbBelowVoice: 30, betweenSpeechDbBelowVoice: 30 } }).success).toBe(true);
    expect(issues(s({ ambience: { underSpeechDbBelowVoice: 20, betweenSpeechDbBelowVoice: 24 } }))).toEqual(['ambience.betweenSpeechDbBelowVoice: ambience between speech is set quieter than under speech (between speech is the louder of the two)']);
    expect(issues(s({ fadeMs: { min: 900, max: 800 } }))).toEqual(['fadeMs.min: fadeMs.min is above fadeMs.max']);
    for (const ok of [{ spot: { dbBelowVoice: 10, maxPerMinute: 0 } }, { spot: { dbBelowVoice: 60, maxPerMinute: 12 } }, { toleranceDb: 0 }, { toleranceDb: 6 }, { sectionClearMs: 0 }, { sectionClearMs: 10_000 }, { fadeMs: { min: 50, max: 3000 } }]) {
      expect(s(ok).success, JSON.stringify(ok)).toBe(true);
    }
    for (const bad of [
      { ambience: { underSpeechDbBelowVoice: 11, betweenSpeechDbBelowVoice: 8 } },
      { ambience: { underSpeechDbBelowVoice: 30, betweenSpeechDbBelowVoice: 5 } },
      { spot: { dbBelowVoice: 9, maxPerMinute: 4 } },
      { spot: { dbBelowVoice: 20, maxPerMinute: 13 } },
      { spot: { dbBelowVoice: 20, maxPerMinute: 2.5 } },
      { toleranceDb: 6.5 },
      { sectionClearMs: -1 },
      { fadeMs: { min: 40, max: 800 } },
    ]) {
      expect(s(bad).success, JSON.stringify(bad)).toBe(false);
    }
    const { toleranceDb: _t, ...noTolerance } = SFX;
    expect(ChannelSfx.safeParse(noTolerance).success).toBe(false);
    expect(issues(ChannelProfile.safeParse(withSfx({ ...SFX, volume: 1 })))).toEqual(['sfx: Unrecognized key: "volume"']);
  });
});
