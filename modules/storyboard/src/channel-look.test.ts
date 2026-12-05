import { ARCHIVAL_PREFERENCE_LABELS, CHANNEL_VISUAL_PRESETS, ChannelProfile, HISTORY_ECONOMICS_PROFILE, NewChannelProfile, VISUAL_PROFILE_PRESETS, VISUAL_SELECTION_MODE_LABELS, VisualStyleProfileConfig, visualPreset, type VisualBeatContent } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_PROFILE } from '../../channel/src/channels/say-what.ts';
import { SAY_WHAT_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { checkOptions } from './approaches.ts';
import type { StoryboardDraft, StoryboardFacts } from './draft.ts';
import { EditError, applyEdits } from './edits.ts';
import { resolveBeats, resolveShots } from './normalize.ts';
import { planStoryboard } from './plan.ts';
import { DEFAULT_STORYBOARD_FRAMING, beatsSystemPrompt, repairSystemPrompt, shotsSystemPrompt } from './prompts.ts';
import { blockBrief } from './render.ts';
import { allowedMethods, archivalOnly, drawnInstead, excludedTreatment, routeShot } from './route.ts';
import type { BeatOutput, SubjectOutput } from './schemas.ts';
import { acmeCatalog, domainFilm, fakeShot, profileSnapshot } from './testing.ts';

/**
 * A channel's look in the storyboard: the illustrated documentary preset a
 * channel can ask for, the film the prompts say they plan (the channel
 * profile's visual.framing, "documentary" without one), and a look that never
 * uses archival material (archival NEVER): no archival-only treatment offered,
 * kept as an option or routed to archival sourcing.
 */

const illustrated = visualPreset('illustrated-documentary')!;
const history = visualPreset('cinematic-history')!.config;

describe('the illustrated documentary preset', () => {
  it('is a channel preset beside the five, never one of the library presets made at its first use', () => {
    expect(VISUAL_PROFILE_PRESETS.map((p) => p.key)).toEqual(['cinematic-history', 'corporate-investigative', 'dark-true-crime', 'clean-business-explainer', 'retro-documentary']);
    expect(CHANNEL_VISUAL_PRESETS.map((p) => p.key)).toEqual(['illustrated-documentary', 'cut-out-cartoon']);
    expect(illustrated.name).toBe('Illustrated Documentary');
    expect(visualPreset('no-such-preset')).toBeUndefined();
    expect(Object.isFrozen(illustrated.config.colour)).toBe(true);
  });

  it('is a graphic-novel illustrated look that never uses archival material and draws people too', () => {
    const c = VisualStyleProfileConfig.parse(illustrated.config);
    expect(c).toMatchObject({ realism: 'ILLUSTRATED', archival: 'NEVER', filmGrain: 'NONE', providerPreferences: {}, generation: { preferStillMotion: true } });
    const words = JSON.stringify(illustrated).toLowerCase();
    for (const w of ['graphic-novel', 'bold controlled outlines', 'cel shading', 'dramatic light', 'perspective', 'atmosphere', 'cinematic colour', 'people are drawn too', 'never a generated likeness', 'never archival material']) expect(words).toContain(w);
    expect(ARCHIVAL_PREFERENCE_LABELS.NEVER).toBe('Never archival');
    expect(VISUAL_SELECTION_MODE_LABELS.CHANNEL).toBe("the channel's visual profile");
  });

  it('tells the planning calls its look: illustrated, archival never', () => {
    const beats = beatsSystemPrompt(illustrated.config);
    expect(beats).toContain('- Realism illustrated; camera stylised (Graphic-novel framing');
    expect(beats).toContain('- Archival material: never; graphics: balanced');
    expect(beats).toContain('- Notes: Fully illustrated: places, people and objects drawn');
  });
});

describe('the cut-out cartoon preset (the look of Say What?, SW-021)', () => {
  const cartoon = visualPreset('cut-out-cartoon')!;

  it('is a flat cartoon stage that never uses archival material or generated video, and draws people too', () => {
    const c = VisualStyleProfileConfig.parse(cartoon.config);
    expect(cartoon.name).toBe('Cut-out Cartoon');
    expect(c).toMatchObject({ realism: 'ILLUSTRATED', archival: 'NEVER', filmGrain: 'NONE', graphics: 'RICH', cameraLanguage: { style: 'MINIMAL' }, providerPreferences: {}, generation: { preferStillMotion: true, maxGeneratedVideoShare: 0 } });
    const words = JSON.stringify(cartoon).toLowerCase();
    for (const w of ['giant round heads', 'stick-thin limbs', 'dot eyes', 'flat colours', 'no shading', 'wobbly black outline', 'flat even light', 'an expression (a pose)', 'insert card', 'scale', 'labelled map', 'banner', 'stamped paper', 'people are drawn too', 'never a generated likeness', 'never archival material']) expect(words).toContain(w);
    // Nothing of the first look's wording.
    for (const w of ['graphic-novel', 'cel shading', 'dramatic light', 'rim light', 'atmosphere', 'cinematic colour']) expect(words).not.toContain(w);
    expect(Object.isFrozen(cartoon.config.colour)).toBe(true);
  });

  it('tells the planning calls its look: a flat stage, archival never', () => {
    const beats = beatsSystemPrompt(cartoon.config);
    expect(beats).toContain('- Realism illustrated; camera minimal (A flat stage seen straight on');
    expect(beats).toContain('- Archival material: never; graphics: rich');
    expect(beats).toContain('- Notes: A cut-out cartoon: giant round heads');
  });
});

describe('the film the storyboard prompts plan', () => {
  it('is a documentary for History & Economics and every project without a channel framing (the golden prompts)', () => {
    expect(DEFAULT_STORYBOARD_FRAMING).toBe('documentary');
    expect(HISTORY_ECONOMICS_PROFILE.visual.framing).toBeUndefined();
    expect(beatsSystemPrompt(history, DEFAULT_STORYBOARD_FRAMING)).toBe(beatsSystemPrompt(history));
    expect(beatsSystemPrompt(history)).toMatch(/^You plan the visual beats of a documentary's storyboard over narration/);
  });

  it("is the channel profile's visual framing, and nothing else of the prompts changes", () => {
    const sayWhat = NewChannelProfile.parse(SAY_WHAT_PROFILE_V1);
    expect(sayWhat.visual.framing).toBe('illustrated true-story documentary');
    const framing = sayWhat.visual.framing!;
    const asDocumentary = (s: string) => s.replace(`an ${framing}'s storyboard`, "a documentary's storyboard");
    for (const build of [beatsSystemPrompt, shotsSystemPrompt, repairSystemPrompt]) {
      const own = build(history, framing);
      expect(own).toContain("of an illustrated true-story documentary's storyboard");
      expect(own).not.toContain("a documentary's storyboard");
      expect(asDocumentary(own)).toBe(build(history));
    }
    expect(beatsSystemPrompt(history, 'historical documentary')).toMatch(/^You plan the visual beats of a historical documentary's storyboard/);
  });

  it('is optional in a profile and, when stated, a short text', () => {
    expect(ChannelProfile.parse({}).visual).not.toHaveProperty('framing');
    expect(ChannelProfile.parse({ visual: { framing: '  illustrated documentary ' } }).visual.framing).toBe('illustrated documentary');
    expect(ChannelProfile.safeParse({ visual: { framing: '' } }).success).toBe(false);
    expect(ChannelProfile.safeParse({ visual: { framing: 'x'.repeat(81) } }).success).toBe(false);
  });
});

describe('a look that never uses archival material', () => {
  const never = { ...history, archival: 'NEVER' as const };

  it('excludes only the treatments archival sourcing alone makes', () => {
    expect(['ARCHIVAL_IMAGE', 'ARCHIVAL_VIDEO', 'NEWS_FOOTAGE'].every((t) => archivalOnly(t as 'ARCHIVAL_IMAGE'))).toBe(true);
    expect(archivalOnly('PORTRAIT')).toBe(false);
    expect(excludedTreatment('ARCHIVAL_IMAGE', never)).toBe(true);
    expect(excludedTreatment('PORTRAIT', never)).toBe(false);
    for (const archival of ['AVOID', 'WHEN_AVAILABLE', 'PREFER'] as const) expect(excludedTreatment('ARCHIVAL_IMAGE', { archival })).toBe(false);
    expect(excludedTreatment('ARCHIVAL_IMAGE', {})).toBe(false);
  });

  it('is never routed to archival sourcing while another method can make the treatment', () => {
    const anyone = { realPerson: false, fictionalSubject: false };
    expect(allowedMethods('PORTRAIT', anyone, history)).toEqual(['ARCHIVAL_SOURCING', 'GENERATIVE_IMAGE']);
    expect(allowedMethods('PORTRAIT', anyone, never)).toEqual(['GENERATIVE_IMAGE']);
    // Nothing else can make an archival image: the treatment keeps its method (it is never offered, nor kept as an option or a shot's treatment).
    expect(allowedMethods('ARCHIVAL_IMAGE', anyone, never)).toEqual(['ARCHIVAL_SOURCING']);
    expect(allowedMethods('PORTRAIT', anyone, { ...never, archival: 'AVOID' })).toEqual(['ARCHIVAL_SOURCING', 'GENERATIVE_IMAGE']);
  });

  it("draws a real person's portrait, never sourced: a figure that does not identify them", () => {
    const real = { realPerson: true, fictionalSubject: false };
    expect(allowedMethods('PORTRAIT', real, history)).toEqual(['ARCHIVAL_SOURCING']);
    expect(allowedMethods('PORTRAIT', real, never)).toEqual(['GENERATIVE_IMAGE']);
    for (const archival of ['AVOID', 'WHEN_AVAILABLE', 'PREFER'] as const) expect(allowedMethods('PORTRAIT', real, { ...never, archival })).toEqual(['ARCHIVAL_SOURCING']);
    const route = (profile: VisualStyleProfileConfig) => routeShot({ treatment: 'PORTRAIT', method: 'ARCHIVAL_SOURCING', durationMs: 4000, ...real, recommendation: null, reuseOf: null }, profile, acmeCatalog());
    expect(route(never)).toMatchObject({ method: 'GENERATIVE_IMAGE', methods: ['GENERATIVE_IMAGE'] });
    expect(route(never).reasons).toEqual(['ARCHIVAL_SOURCING cannot make PORTRAIT here: GENERATIVE_IMAGE instead', "a real person's portrait is drawn, never sourced: the visual profile never uses archival material"]);
    expect(route(history)).toMatchObject({ method: 'ARCHIVAL_SOURCING', reasons: [] });
  });

  it('draws a still for an archival image, a reconstruction for archival film and news footage', () => {
    expect(drawnInstead('ARCHIVAL_IMAGE')).toBe('GENERATED_STILL');
    expect(drawnInstead('ARCHIVAL_VIDEO')).toBe('CINEMATIC_RECONSTRUCTION');
    expect(drawnInstead('NEWS_FOOTAGE')).toBe('CINEMATIC_RECONSTRUCTION');
  });

  it('replaces an archival-only option, saying why', () => {
    const options: VisualBeatContent['options'] = { A: { treatment: 'ENVIRONMENT', concept: 'x' }, B: { treatment: 'ARCHIVAL_IMAGE', concept: 'y' }, C: { treatment: 'NEWS_FOOTAGE', concept: 'z' } };
    const notes: string[] = [];
    expect(checkOptions('VB01', options, 'DOCUMENTED', 'ARCHIVAL_IMAGE', notes, never)).toEqual({ A: options.A, B: { treatment: 'ENVIRONMENT', concept: 'y' }, C: { treatment: 'ENVIRONMENT', concept: 'z' } });
    expect(notes).toEqual([
      'VB01: option B (ARCHIVAL_IMAGE) is archival material, which the visual profile never uses; replaced by ENVIRONMENT',
      'VB01: option C (NEWS_FOOTAGE) is archival material, which the visual profile never uses; replaced by ENVIRONMENT',
    ]);
    expect(checkOptions('VB01', options, 'DOCUMENTED', 'MAP_ANIMATION', [], never).B.treatment).toBe('MAP_ANIMATION');
    // Any other look keeps them.
    expect(checkOptions('VB01', options, 'DOCUMENTED', null, [], history)).toEqual(options);
  });

  it('offers no archival-only treatment, nor suggests one, in the planning brief', () => {
    const briefs = (archival: VisualStyleProfileConfig['archival']) => {
      const { facts } = domainFilm('history', { profile: profileSnapshot({ archival }) });
      return facts.spine.blocks.map((b) => blockBrief(facts, b).split('\n').find((l) => l.startsWith('Treatments allowed'))!);
    };
    const ARCHIVAL = ['ARCHIVAL_IMAGE', 'ARCHIVAL_VIDEO', 'NEWS_FOOTAGE'];
    const parse = (l: string) => {
      const m = /^Treatments allowed over \w+ words: ([A-Z_, ]*?)(?:; the script's intent suggests (\w+))?$/.exec(l)!;
      return { treatments: m[1]!.split(', ').filter(Boolean), seed: m[2] ?? null };
    };
    const usual = briefs('WHEN_AVAILABLE').map(parse);
    expect(usual.some((x) => x.treatments.includes('ARCHIVAL_IMAGE'))).toBe(true);
    const drawn = briefs('NEVER').map(parse);
    expect(drawn.flatMap((x) => [...x.treatments, x.seed]).filter((t) => t && ARCHIVAL.includes(t))).toEqual([]);
    // Everything else is offered as before.
    expect(drawn).toEqual(usual.map((x) => ({ treatments: x.treatments.filter((t) => !ARCHIVAL.includes(t)), seed: x.seed && ARCHIVAL.includes(x.seed) ? null : x.seed })));
  });
});

/**
 * Shot by shot: what the model asks for is resolved before anything is
 * judged, so on a look that never uses archival material no shot keeps an
 * archival-only treatment or archival sourcing, and a real person's portrait
 * is drawn as a period-generic figure, a reconstruction at most (never a
 * documented likeness, which only a sourced picture gives). Every change is
 * noted. Any other look keeps what the model asked for, as before; a person's
 * edit asking for archival material on the drawn look is refused.
 */
describe('a look that never uses archival material, shot by shot', () => {
  const drawn = () => domainFilm('biography', { profile: profileSnapshot({ archival: 'NEVER' }) }).facts;
  const usual = () => domainFilm('biography').facts;
  const lind: SubjectOutput = {
    key: 'CS01',
    kind: 'CHARACTER',
    castId: 'R1',
    anonymous: false,
    name: 'Mara Lind',
    description: 'The astronomer (test).',
    era: null,
    location: null,
    approximateAge: null,
    clothing: null,
    physicalDescription: null,
    visualIdentity: { palette: [], silhouette: null, props: [] },
    designDetails: [],
    rules: [],
    claimKeys: [],
  };
  const beat = (from: string, to: string): BeatOutput => ({
    from,
    to,
    title: `Up to ${to}`,
    purpose: '',
    concept: '',
    informationCommunicated: [],
    narrativePurpose: '',
    evidenceRelationship: 'NONE',
    importance: 'NORMAL',
    complexity: 'LOW',
    archBeatIds: [],
    claimKeys: [],
    subjectKeys: [],
    continuityNotes: [],
    options: { A: { treatment: 'ENVIRONMENT', concept: '' }, B: { treatment: 'ENVIRONMENT', concept: '' }, C: { treatment: 'ENVIRONMENT', concept: '' } },
  });
  /** The model asks for an archival image, news footage, then Mara Lind (a real person) by her documented, sourced likeness. */
  const planned = (facts: StoryboardFacts) => {
    const notes: string[] = [];
    const b = resolveBeats({ beats: [beat('⟨start⟩', '1.1:end'), beat('1.1:end', '1.2:end'), beat('1.2:end', '⟨end⟩')], subjects: [lind] }, facts, notes);
    const draft: StoryboardDraft = { approach: 'C', beats: b.beats, shots: [], subjects: b.subjects, normalization: notes };
    const shots = [
      fakeShot('VB01', { from: '⟨start⟩', to: '1.1:end' }, { treatment: 'ARCHIVAL_IMAGE', method: 'ARCHIVAL_SOURCING' }),
      fakeShot('VB02', { from: '1.1:end', to: '1.2:end' }, { treatment: 'PORTRAIT', method: 'ARCHIVAL_SOURCING', subjects: [{ subjectKey: 'CS01', role: 'PRIMARY', action: '', interactions: [], likeness: 'DOCUMENTED_LIKENESS', speaks: null }], claims: [{ claimKey: 'Q1', role: 'DEPICTS' }] }),
      fakeShot('VB03', { from: '1.2:end', to: '⟨end⟩' }, { treatment: 'NEWS_FOOTAGE' }),
    ];
    const s = resolveShots(shots, draft.beats, draft, facts, notes);
    const full: StoryboardDraft = { ...draft, shots: s.shots, normalization: notes };
    return { draft: full, notes, plan: planStoryboard(full, facts) };
  };

  it('keeps no archival treatment or sourcing the model asked for: each is drawn instead, and noted', () => {
    const { draft, notes, plan } = planned(drawn());
    expect(draft.shots.map((s) => [s.treatment, s.method])).toEqual([
      ['GENERATED_STILL', null],
      ['PORTRAIT', null],
      ['CINEMATIC_RECONSTRUCTION', null],
    ]);
    expect(notes).toEqual(
      expect.arrayContaining([
        'shot 1 (VB01): ARCHIVAL_IMAGE is archival material, which the visual profile never uses; drawn instead as GENERATED_STILL',
        'shot 2 (VB02): archival sourcing is never used by the visual profile; the router chooses',
        'shot 3 (VB03): NEWS_FOOTAGE is archival material, which the visual profile never uses; drawn instead as CINEMATIC_RECONSTRUCTION',
      ]),
    );
    expect(plan.shots.filter((s) => s.method === 'ARCHIVAL_SOURCING' || (s.treatment && archivalOnly(s.treatment)))).toEqual([]);
    expect(plan.shots.map((s) => s.asset?.sourcing)).not.toContain('SOURCE');
  });

  it("draws a real person's portrait as a period-generic figure, a reconstruction at most: never by a documented likeness", () => {
    const { draft, notes, plan } = planned(drawn());
    expect(draft.shots[1]!.subjects).toEqual([{ subjectKey: 'CS01', detail: expect.objectContaining({ likeness: 'PERIOD_GENERIC' }) }]);
    expect(notes).toContain('shot 2 (VB02): CS01 (Mara Lind) is drawn as a period-generic figure that does not identify them, never a documented likeness: the visual profile never uses archival material');
    const portrait = plan.shots[1]!;
    expect(portrait).toMatchObject({ treatment: 'PORTRAIT', method: 'GENERATIVE_IMAGE', infoClass: 'RECONSTRUCTION', direction: { depiction: 'RECONSTRUCTED' } });
    expect(portrait.direction.overlays.map((o) => o.kind)).toContain('RECONSTRUCTION_LABEL');
    expect(plan.normalization).toEqual(
      expect.arrayContaining([
        `${portrait.key}: a real person's portrait is drawn, never sourced: the visual profile never uses archival material`,
        `${portrait.key}: a drawn portrait shows a real person as a figure that does not identify them, never by a documented likeness (the visual profile never uses archival material): a reconstruction, not documented`,
      ]),
    );
    expect(plan.qa.filter((f) => f.kind === 'REAL_LIKENESS')).toEqual([]);
  });

  it('keeps what the model asked for on any other look, as before', () => {
    const { draft, notes, plan } = planned(usual());
    expect(draft.shots.map((s) => [s.treatment, s.method])).toEqual([
      ['ARCHIVAL_IMAGE', 'ARCHIVAL_SOURCING'],
      ['PORTRAIT', 'ARCHIVAL_SOURCING'],
      ['NEWS_FOOTAGE', null],
    ]);
    expect(draft.shots[1]!.subjects[0]!.detail.likeness).toBe('DOCUMENTED_LIKENESS');
    expect(notes.filter((n) => /archival|period-generic/.test(n))).toEqual([]);
    expect(plan.shots[1]).toMatchObject({ method: 'ARCHIVAL_SOURCING', infoClass: 'DOCUMENTED' });
    expect(plan.qa.filter((f) => f.kind === 'REAL_LIKENESS')).toEqual([]);
  });

  it('never suggests a sourced likeness on the drawn look', () => {
    // A documented likeness a person set on the drawn look: the router still draws, and the rule says how to show her instead.
    const facts = drawn();
    const { draft } = planned(facts);
    draft.shots[1]!.subjects = [{ subjectKey: 'CS01', detail: { ...draft.shots[1]!.subjects[0]!.detail, likeness: 'DOCUMENTED_LIKENESS' } }];
    const p = planStoryboard(draft, facts);
    expect(p.qa.filter((f) => f.kind === 'REAL_LIKENESS').map((f) => f.detail)).toEqual([
      `${p.shots[1]!.key}: Mara Lind's documented likeness would be generated by GENERATIVE_IMAGE — show a real person through a silhouette or a period-generic figure (the visual profile never uses archival material, so never a sourced likeness)`,
    ]);
  });

  it("refuses a person's edit asking for archival material on the drawn look", () => {
    const facts = drawn();
    const { draft } = planned(facts);
    const [first, portrait] = draft.shots.map((s) => s.key);
    const refused = (ops: Parameters<typeof applyEdits>[1]) => {
      try {
        applyEdits(draft, ops, facts);
        return null;
      } catch (e) {
        expect(e).toBeInstanceOf(EditError);
        return (e as Error).message;
      }
    };
    expect(refused([{ op: 'setTreatment', shotKey: first!, treatment: 'ARCHIVAL_IMAGE' }])).toBe("ARCHIVAL_IMAGE is archival material, which this storyboard's visual profile never uses: choose a drawn or generated treatment (GENERATED_STILL)");
    expect(refused([{ op: 'updateShot', shotKey: first!, patch: { treatment: 'NEWS_FOOTAGE' } }])).toBe("NEWS_FOOTAGE is archival material, which this storyboard's visual profile never uses: choose a drawn or generated treatment (CINEMATIC_RECONSTRUCTION)");
    expect(refused([{ op: 'setTreatment', shotKey: portrait!, treatment: 'PORTRAIT', method: 'ARCHIVAL_SOURCING' }])).toBe("Archival sourcing is never used by this storyboard's visual profile: leave the method to the router, or choose another");
    expect(refused([{ op: 'updateShot', shotKey: portrait!, patch: { method: 'ARCHIVAL_SOURCING' } }])).toBe("Archival sourcing is never used by this storyboard's visual profile: leave the method to the router, or choose another");
    expect(refused([{ op: 'setTreatment', shotKey: first!, treatment: 'GENERATED_STILL', method: 'STILL_MOTION' }])).toBeNull();
    // Any other look takes them.
    const other = usual();
    const own = planned(other).draft;
    expect(applyEdits(own, [{ op: 'setTreatment', shotKey: own.shots[0]!.key, treatment: 'ARCHIVAL_IMAGE' }], other).draft.shots[0]!.treatment).toBe('ARCHIVAL_IMAGE');
  });
});

describe("the people rule (a channel's visual.staging asks for people in every shot, SW-031)", () => {
  it('is said to the planning calls only when asked, and nothing else of the prompts changes', () => {
    for (const build of [beatsSystemPrompt, shotsSystemPrompt, repairSystemPrompt]) {
      const off = build(history, 'illustrated true-story documentary');
      const on = build(history, 'illustrated true-story documentary', true);
      expect(build(history, 'illustrated true-story documentary', false)).toBe(off);
      expect(off).not.toContain('PEOPLE IN EVERY SHOT');
      expect(on.startsWith(off)).toBe(true);
      const added = on.slice(off.length);
      expect(added).toMatch(/^\n\nPEOPLE IN EVERY SHOT \(the channel's rule\)\n/);
      for (const w of ['at least one person from the story', 'No empty streets', 'townsfolk staring at the shoes left at a shrine', 'a pamphlet seller telling the tale to a crowd', 'a clerk at a ledger', 'the action field empty', 'resting on the floor or a table, or held', 'no floating words']) expect(added).toContain(w);
    }
  });

  it("is Say What?'s since its scenes (guide v6), not its first profile's and not History & Economics'", () => {
    expect(ChannelProfile.parse(SAY_WHAT_PROFILE).visual.staging?.peopleInEveryShot).toBe(true);
    expect(NewChannelProfile.parse(SAY_WHAT_PROFILE_V1).visual.staging).toBeUndefined();
    expect(HISTORY_ECONOMICS_PROFILE.visual.staging).toBeUndefined();
  });
});
