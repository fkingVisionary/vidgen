import { ALL_MOCK, createProviders, type ProviderSet } from '@docengine/providers';
import { historyEconomicsGuide, type ShotSpec } from '@docengine/core';
import { subject } from '@docengine/storyboard/testing';
import { checkCastPlan, derivedCastPlan, type ArtDirectionOutput } from '../stage/direction.ts';
import { estimateRender, expectedNeeds } from '../stage/estimate.ts';
import type { RenderInputs } from '../stage/inputs.ts';
import { ensureMotion } from '../stage/motion.ts';
import { checkNewCast, planScenes, simpleStaging } from '../stage/plan.ts';
import type { ChoreographyOutput } from '../stage/schemas.ts';
import { renderLookOf } from '../stage/spec.ts';
import type { CastIndex, ShotInput, StageWord } from '../stage/types.ts';

/**
 * The History & Economics staging golden cases: what the animation engine
 * stages, casts and prices for the default channel profile — the simple
 * staging of every kind of shot, the art director's plan as code checks or
 * derives it, the choreographer's new cast as code checks it, the planned
 * scenes, the library images a render is expected to need, the render's
 * estimate, the motion fix and the render look. Their outputs were written to
 * history-economics-staging.json from the code as it was before the review
 * fixes of Stage 2B (e1bb416), so the test that recomputes them proves the
 * History & Economics channel, and every project in no channel, still stages
 * and prices exactly as it did. Never regenerate the JSON to make that test
 * pass: a difference is a change to the History & Economics channel's videos.
 */

const AT = '2026-12-01T00:00:00.000Z';
const guide = historyEconomicsGuide(AT);

function spec(o: Partial<ShotSpec> = {}): ShotSpec {
  return {
    purpose: 'Shows the trade (staging golden).',
    description: 'Traders haggle over a bulb in a tavern (staging golden).',
    composition: 'Wide (staging golden).',
    shotType: 'WIDE',
    camera: { angle: 'eye level', lens: null },
    movement: { motion: 'PUSH_IN', intensity: 'LOW', note: '' },
    environment: { subjectKey: null, description: 'A smoky tavern with wooden tables' },
    objects: [],
    lighting: 'Candle light at night (staging golden).',
    mood: 'Feverish (staging golden).',
    transitionIn: 'CUT',
    transitionOut: 'CUT',
    continuity: { subjectKeys: [], notes: [] },
    mustShow: [],
    mustAvoid: [],
    specifics: [],
    overlays: [],
    uncertaintyDevice: 'NONE',
    dataSpec: null,
    depiction: 'RECONSTRUCTED',
    styleOverrides: {},
    notes: [],
    ...o,
  };
}

const words: StageWord[] = Array.from({ length: 48 }, (_, i) => ({ id: `w${i}`, text: `word${i}`, startMs: 1000 + i * 400, endMs: 1000 + i * 400 + 350 }));
const detail = (role: 'PRIMARY' | 'SECONDARY' | 'BACKGROUND', action: string) => ({ role, action, interactions: [], likeness: 'PERIOD_GENERIC' as const, speaks: null });

const PIETER = subject('CS01', { name: 'Pieter Graanhout', kind: 'CHARACTER', castKind: 'FICTIONAL_COMPOSITE', basis: 'FICTION', era: 'Haarlem, 1637', clothing: 'a brown coat', physicalDescription: 'a plump trader with a red nose' });
const CATS = subject('CS02', { name: 'Jacob Cats', kind: 'CHARACTER', castKind: 'REAL_PERSON', basis: 'DOCUMENTED', era: 'the 1630s', clothing: 'a black coat', approximateAge: 'about fifty' });
const FLORISTS = subject('CS03', { name: 'The florists', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED', era: 'Haarlem, 1637', clothing: 'plain wool coats' });
const NOTARY = subject('CS04', { name: 'A notary', kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'DOCUMENTED', anonymous: true, era: 'Haarlem, 1637' });
const TAVERN = subject('CS05', { name: 'The tavern', kind: 'LOCATION', basis: 'DOCUMENTED' });
const subjects = [PIETER, CATS, FLORISTS, NOTARY, TAVERN];

const shot = (key: string, i: number, o: Partial<ShotInput>): ShotInput => ({
  key,
  sectionKey: i < 4 ? 'SC01' : 'SC02',
  startMs: 1000 + i * 2400,
  endMs: 1000 + (i + 1) * 2400,
  treatment: 'CINEMATIC_RECONSTRUCTION',
  infoClass: 'RECONSTRUCTION',
  spec: spec(),
  subjects: [],
  beatFunctions: [],
  beatTitle: null,
  sourcedImage: null,
  ...o,
});

const shots: ShotInput[] = [
  shot('SH001', 0, { subjects: [{ subjectKey: 'CS01', detail: detail('PRIMARY', 'haggles') }, { subjectKey: 'CS02', detail: detail('SECONDARY', 'watches') }], spec: spec({ objects: [{ name: 'a clay pipe', basis: 'PERIOD_GENERIC', claimKeys: [] }] }) }),
  shot('SH002', 1, { treatment: 'DOCUMENT_ANIMATION', infoClass: 'DOCUMENTED', spec: spec({ uncertaintyDevice: 'ABSENCE', description: 'An empty canal (staging golden).', environment: { subjectKey: null, description: 'A still canal between brick houses' }, objects: [{ name: 'a sealed letter', basis: 'PERIOD_GENERIC', claimKeys: [] }] }), subjects: [{ subjectKey: 'CS01', detail: detail('PRIMARY', 'is absent') }] }),
  shot('SH003', 2, { treatment: 'CHARACTER_VISUAL', subjects: [{ subjectKey: 'CS03', detail: detail('PRIMARY', 'trade bulbs') }, { subjectKey: 'CS04', detail: detail('SECONDARY', 'writes a contract') }] }),
  shot('SH004', 3, { treatment: 'ENVIRONMENT', infoClass: 'DOCUMENTED', spec: spec({ description: 'The tavern after closing (staging golden).', lighting: 'Daylight', objects: [{ name: 'a sign reading "OPEN"', basis: 'INVENTED', claimKeys: [] }, { name: 'a tulip bulb', basis: 'PERIOD_GENERIC', claimKeys: [] }] }) }),
  shot('SH005', 4, { treatment: 'MAP_ANIMATION', infoClass: 'DOCUMENTED', spec: spec({ dataSpec: { kind: 'MAP', title: 'Haarlem to Amsterdam', items: [{ label: 'Haarlem', place: 'Haarlem', claimKey: 'C1', figure: null, date: null }, { label: 'Amsterdam', place: 'Amsterdam', claimKey: 'C2', figure: null, date: null }] } as unknown as ShotSpec['dataSpec'] }) }),
  shot('SH006', 5, { treatment: 'PORTRAIT', infoClass: 'DOCUMENTED', subjects: [{ subjectKey: 'CS02', detail: detail('PRIMARY', 'looks on') }, { subjectKey: 'CS01', detail: detail('BACKGROUND', 'passes by') }] }),
  shot('SH007', 6, { treatment: 'ARCHIVAL_IMAGE', infoClass: 'DOCUMENTED', sourcedImage: null, subjects: [{ subjectKey: 'CS04', detail: detail('PRIMARY', 'signs') }] }),
  shot('SH008', 7, { treatment: 'TEXT_ON_SCREEN', infoClass: 'FRAMING', opener: false, spec: spec({ overlays: [{ kind: 'QUOTE', text: 'Golden quote', reason: 'test', claimKeys: [], auto: false }] }) }),
];

const cast: CastIndex = {
  characters: [{ key: 'pieter-graanhout', name: 'Pieter Graanhout', description: 'a plump trader', basis: 'FICTION', nameLabel: false, poses: ['point'] }],
  props: [{ key: 'tulip-bulb', name: 'Tulip bulb', description: 'a brown bulb' }],
  sets: [{ key: 'set-a-smoky-tavern-with-wooden-tables', name: 'Tavern', description: 'a tavern interior' }],
};
const emptyCast: CastIndex = { characters: [], props: [], sets: [] };

/** An art director's answer with something for every check (a group, a named generic figure, a reuse that is not approved, text, a fixture, an abstract set). */
const direction: ArtDirectionOutput = {
  period: 'Haarlem, 1637',
  characters: [
    { key: 'pieter-graanhout', name: 'Pieter Graanhout', subjectKey: 'CS01', alsoPlays: [], basis: 'FICTION', reuse: true, description: 'a plump trader', costume: 'a brown coat', features: 'a red nose', role: 'the guide', genericFigure: null },
    { key: 'jacob-cats', name: 'Jacob Cats', subjectKey: 'CS02', alsoPlays: [], basis: 'REAL_LABELLED', reuse: false, description: 'the poet', costume: 'a black coat', features: 'a grey beard', role: 'the moralist', genericFigure: 'Jacob Cats in a black coat' },
    { key: 'the-florists', name: 'The florists', subjectKey: 'CS03', alsoPlays: [], basis: 'GENERIC', reuse: false, description: 'a group of bulb traders', costume: 'plain wool coats', features: 'caps', role: 'traders', genericFigure: null },
    { key: 'old-notary', name: 'Old notary', subjectKey: 'CS04', alsoPlays: [], basis: 'GENERIC', reuse: true, description: 'a notary', costume: 'a black gown', features: 'spectacles', role: 'the notary', genericFigure: null },
    { key: 'sign-painter', name: 'Sign painter', subjectKey: null, alsoPlays: [], basis: 'GENERIC', reuse: false, description: 'a painter of signs with lettering', costume: 'an apron', features: 'a brush', role: 'extra', genericFigure: null },
  ],
  props: [
    { key: 'clay-pipe', name: 'Clay pipe', description: 'a long clay pipe', reuse: false, sizeVsPerson: 0.12 },
    { key: 'tulip-bulb', name: 'Tulip bulb', description: 'a brown bulb', reuse: true, sizeVsPerson: 2 },
    { key: 'price-list', name: 'Price list', description: 'a list with written prices', reuse: false, sizeVsPerson: 0.1 },
    { key: 'tavern-window', name: 'Tavern window', description: 'a leaded window', reuse: false, sizeVsPerson: 0.5 },
  ],
  sets: [
    { key: 'set-tavern', name: 'Tavern', description: 'a smoky tavern at night', reuse: false, shots: ['SH001', 'SH003', 'SH999'] },
    { key: 'set-page-scan', name: 'Page scan', description: 'a scan of a page', reuse: false, shots: ['SH002'] },
  ],
  unseen: [],
  notes: ['golden note'],
};

/** A choreography answer with something for every rule of the stage (unknown cast, a real person beside fiction, pops, a card, a prop of a place). */
const choreography: ChoreographyOutput = {
  scenes: [
    {
      shotKey: 'SH001',
      set: 'set-tavern',
      colour: '#123456',
      actors: [
        { id: 'a1', character: 'pieter-graanhout', subjectKey: 'CS01', x: 0.4, height: 0.6, flip: false, enter: { at: 'w0', from: 'left' }, exit: null, poses: [{ at: 'w1', pose: 'point' }, { at: 'w2', pose: 'shrug' }], talk: [{ from: 'w0', to: 'w4' }], hops: ['w3'], sizeGag: false },
        { id: 'a2', character: 'jacob-cats', subjectKey: 'CS02', x: 0.55, height: 0.6, flip: true, enter: { at: 'w1', from: 'right' }, exit: { at: 'w5', to: 'right' }, poses: [], talk: [], hops: [], sizeGag: false },
        { id: 'a3', character: 'nobody', subjectKey: null, x: 0.7, height: 0.6, flip: false, enter: { at: 'w0', from: 'none' }, exit: null, poses: [], talk: [], hops: [], sizeGag: false },
      ],
      props: [
        { id: 'p1', prop: 'clay-pipe', height: 0.1, keys: [{ at: 'w2', x: 0.3, y: 0.4, rotation: 0 }, { at: 'w4', x: 0.5, y: 0.8, rotation: 90 }], arc: 40, landing: 'bounce', placement: 'moves' },
        { id: 'p2', prop: 'tavern-window', height: 0.3, keys: [{ at: 'w2', x: 0.5, y: 0.5, rotation: 0 }], arc: 0, landing: 'none', placement: 'rests' },
      ],
      pops: [
        { at: 'w2', until: 'w4', text: '!', x: 0.5, y: 0.3, size: 120, colour: null, rotation: 5 },
        { at: 'w3', until: null, text: 'Invented', x: 0.2, y: 0.2, size: 80, colour: '#ff0000', rotation: 0 },
      ],
      shapes: [{ id: 's1', kind: 'rect', x: 0.5, y: 0.5, w: 0.8, h: 0.6, fill: '#ffffff', at: null, until: null }],
      camera: [
        { at: 'w0', zoom: 1, x: 0, y: 0, ease: 'snap' },
        { at: 'w3', zoom: 1.3, x: 0.1, y: 0, ease: 'smooth' },
      ],
    },
    {
      shotKey: 'SH002',
      set: null,
      colour: null,
      actors: [{ id: 'a1', character: 'pieter-graanhout', subjectKey: 'CS01', x: 0.5, height: 0.6, flip: false, enter: { at: 'w6', from: 'left' }, exit: null, poses: [], talk: [], hops: [], sizeGag: false }],
      props: [],
      pops: [],
      shapes: [],
      camera: [],
    },
  ],
  newCast: {
    characters: [
      { key: 'jacob-cats', name: 'Jacob Cats', description: 'the poet', role: 'moralist', basis: 'RECONSTRUCTION', genericFigure: null, subjectKey: 'CS02', costume: 'a black coat', features: 'a beard' },
      { key: 'bulb-buyers', name: 'The bulb buyers', description: 'a crowd of buyers', role: 'buyers', basis: 'GENERIC', genericFigure: null, subjectKey: null, costume: 'coats', features: 'hats' },
      { key: 'town-crier', name: 'Town crier', description: 'a crier', role: 'crier', basis: 'GENERIC', genericFigure: null, subjectKey: null, costume: 'a red coat', features: 'a bell' },
    ],
    poses: [
      { character: 'pieter-graanhout', pose: 'shrug', description: 'shrugs' },
      { character: 'pieter-graanhout', pose: 'point', description: null },
      { character: 'town-crier', pose: 'ring', description: 'rings a bell with "OYEZ" written on it' },
      { character: 'ghost', pose: 'wave', description: null },
      { character: 'town-crier', pose: 'neutral', description: null },
    ],
    props: [
      { key: 'bell', name: 'Bell', description: 'a brass hand bell' },
      { key: 'notice', name: 'Notice', description: 'a notice with lettering' },
    ],
    sets: [{ key: 'set-market', name: 'Market', description: 'a market square at noon' }],
  },
};

const pricedProviders = (): Pick<ProviderSet, 'ai' | 'image'> =>
  ({
    ai: { info: { kind: 'AI', name: 'golden-ai', mock: false, rates: [{ provider: 'golden-ai', model: 'golden-model', unit: 'INPUT_TOKENS', usdPerUnit: 0.000003 }, { provider: 'golden-ai', model: 'golden-model', unit: 'OUTPUT_TOKENS', usdPerUnit: 0.000015 }] } },
    image: {
      info: { kind: 'IMAGE', name: 'golden-image', mock: false, rates: [] },
      defaults: { model: 'golden-image-model' },
      estimateCostUsd: (r: { width: number; height: number; model?: string }) => ((r.model ?? 'golden-image-model') === 'golden-image-model' ? { usd: Math.round(((r.width * r.height) / 1e6) * 0.0011 * 1e6) / 1e6, source: 'golden' } : { usd: null, source: 'no price (golden)' }),
    },
  }) as unknown as Pick<ProviderSet, 'ai' | 'image'>;

const inputsOf = (c: CastIndex): RenderInputs => ({ shots, subjects, words, cast: c, guide: { channelId: 'channel', channelSlug: 'history-economics', guideId: 'guide', version: 1, content: guide }, storyboard: null, sourced: new Map(), notes: [] }) as unknown as RenderInputs;

/** Every case: a name and what it builds for the default profile (JSON). */
export function stagingCases(): Record<string, string> {
  const out: Record<string, string> = {};
  const j = (v: unknown) => JSON.stringify(v);
  const plan = derivedCastPlan({ shots, subjects, cast, period: 'Haarlem, 1637' });
  out['derivedCastPlan'] = j(plan);
  out['derivedCastPlan/empty-library'] = j(derivedCastPlan({ shots, subjects, cast: emptyCast, period: 'Haarlem, 1637' }));
  out['checkCastPlan'] = j(checkCastPlan(direction, { shots, subjects, cast }));
  for (const [name, g] of [
    ['he', guide],
    ['default', null],
  ] as const) {
    for (const s of shots) {
      out[`simpleStaging/${s.key}/no-plan/${name}`] = j(simpleStaging(s, { subjects, words, cast, plan: null, guide: g }));
      out[`simpleStaging/${s.key}/plan/${name}`] = j(simpleStaging(s, { subjects, words, cast, plan, guide: g }));
      out[`simpleStaging/${s.key}/empty-library/${name}`] = j(simpleStaging(s, { subjects, words, cast: emptyCast, plan: null, guide: g }));
    }
  }
  for (const [name, p] of [
    ['no-plan', null],
    ['plan', plan],
  ] as const) {
    const notes: string[] = [];
    const req = checkNewCast(choreography.newCast, { subjects, cast, plan: p, guide }, notes);
    out[`checkNewCast/${name}`] = j({ characters: [...req.characters], poses: [...req.poses], props: [...req.props], sets: [...req.sets], groups: [...req.groups], notes });
    out[`planScenes/${name}`] = j(planScenes({ shots, subjects, words, guide, cast, plan: p }, [choreography, null]));
  }
  out['planScenes/no-output'] = j(planScenes({ shots, subjects, words, guide, cast: emptyCast, plan: null }, [null]));
  out['expectedNeeds/he'] = j(expectedNeeds(inputsOf(cast)));
  out['expectedNeeds/empty-library'] = j(expectedNeeds(inputsOf(emptyCast)));
  out['expectedNeeds/no-guide'] = j(expectedNeeds({ shots, subjects, words, cast: emptyCast }));
  out['estimateRender/priced'] = j(estimateRender(inputsOf(emptyCast), pricedProviders(), 'Golden'));
  out['estimateRender/priced/model'] = j(estimateRender(inputsOf(cast), pricedProviders(), 'Golden', { model: 'golden-model', qaModel: 'golden-model' }));
  out['estimateRender/mock'] = j(estimateRender(inputsOf(emptyCast), createProviders(ALL_MOCK), 'Golden'));
  // The motion fix (R6): a long still scene gets camera punch-ins, else idle hops.
  const still = simpleStaging(shots[0]!, { subjects, words, cast, plan: null, guide }).params;
  const quiet = { ...still, actors: still.actors.map((a) => ({ ...a, talk: [] })), camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' as const }] } };
  out['ensureMotion/quiet'] = j(ensureMotion(quiet, 2400, 600));
  out['ensureMotion/crowded-camera'] = j(ensureMotion({ ...quiet, camera: { keys: Array.from({ length: 40 }, (_, i) => ({ atMs: i * 10, zoom: 1, x: 0, y: 0, ease: 'snap' as const })) } }, 9000, 1500));
  out['renderLookOf'] = j(renderLookOf(guide));
  return out;
}
