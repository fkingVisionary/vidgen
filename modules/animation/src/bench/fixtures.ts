import type { ContinuitySpec, ShotSpec } from '@docengine/core';
import type { AnchorCandidateSpec } from '../cast/service.ts';
import type { ShotInput, StageWord, SubjectInput } from '../stage/types.ts';

/**
 * The look bench's fixed fixtures: 20 seconds, five shots of the same shape
 * (an opener with a fictional figure among a real group, cast as single
 * people; a legend shot with a prop; a "no people" shot with a prop; an
 * unsourced document; a real role beside the fictional figure at dusk), so
 * every profile exercises the same planning, cast and staging paths.
 */

export interface BenchFixture {
  shots: ShotInput[];
  subjects: SubjectInput[];
  words: StageWord[];
  /** The period the cast plan and the asset QA judge costumes and objects against. */
  period: string;
  title: { text: string; subtitle: string };
}

const spec = (o: Partial<ShotSpec>): ShotSpec => ({
  purpose: 'Bench shot.',
  description: 'A bench shot.',
  composition: 'Wide.',
  shotType: 'WIDE',
  camera: { angle: 'eye level', lens: null },
  movement: { motion: 'PUSH_IN', intensity: 'LOW', note: '' },
  environment: { subjectKey: null, description: 'A room' },
  objects: [],
  lighting: 'flat daylight',
  mood: 'curious',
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
});

const continuity = (o: Partial<ContinuitySpec> & Pick<ContinuitySpec, 'name' | 'kind'>): ContinuitySpec => ({
  castId: null,
  castKind: null,
  basis: 'RECONSTRUCTION',
  anonymous: false,
  description: o.name,
  era: 'Haarlem, 1637',
  location: 'Haarlem',
  approximateAge: null,
  clothing: null,
  physicalDescription: null,
  visualIdentity: { palette: [], silhouette: null, props: [] },
  designDetails: [],
  rules: [],
  claimKeys: [],
  referenceAsset: { required: false, status: 'MISSING', note: '' },
  ...o,
});

const detail = (role: 'PRIMARY' | 'SECONDARY', action = 'haggles over a bulb') => ({ role, action, interactions: [], likeness: 'PERIOD_GENERIC' as const, speaks: null });

const shot = (key: string, startMs: number, endMs: number, o: Partial<ShotInput>): ShotInput => ({ key, sectionKey: 'SC01', startMs, endMs, treatment: 'CINEMATIC_RECONSTRUCTION', infoClass: 'RECONSTRUCTION', spec: spec({}), subjects: [], beatFunctions: [], beatTitle: null, sourcedImage: null, opener: false, ...o });

/** Narration words over the 20 s, ~2.5 a second, cycling through eight words. */
const words = (cycle: readonly string[]): StageWord[] => Array.from({ length: 48 }, (_, i) => ({ id: `w${i}`, text: cycle[i % cycle.length]!, startMs: 200 + i * 410, endMs: 200 + i * 410 + 330 }));

// ── History & Economics: Tulip Mania, Haarlem 1637 ─────────────────────────

export const BENCH_SUBJECTS: SubjectInput[] = [
  { key: 'CS01', spec: continuity({ name: 'Thijs', kind: 'CHARACTER', castKind: 'FICTIONAL_COMPOSITE', basis: 'FICTION', description: 'a young florist buying on credit', clothing: 'a green doublet, a white falling collar, brown breeches, a brown felt hat', physicalDescription: 'lanky, a long nose, a wispy moustache', approximateAge: 'about twenty' }) },
  { key: 'CS02', spec: continuity({ name: 'The florists of the tavern colleges', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED', description: 'bulb traders meeting in tavern back rooms', clothing: 'black coats, white ruffs, black wide-brimmed hats' }) },
  { key: 'CS03', spec: continuity({ name: 'The auctioneer', kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'RECONSTRUCTION', anonymous: true, description: 'an auctioneer with a gavel', clothing: 'a dark red coat, a white collar, a black cap', physicalDescription: 'stout, bald, a grey beard' }) },
];

export const BENCH_SHOTS: ShotInput[] = [
  shot('SH001', 0, 5000, { spec: spec({ description: 'Thijs haggles with florists over a bulb in a tavern back room.', environment: { subjectKey: null, description: 'A tavern back room with a long wooden table' }, lighting: 'candlelight' }), subjects: [{ subjectKey: 'CS01', detail: detail('PRIMARY') }, { subjectKey: 'CS02', detail: detail('SECONDARY') }], opener: true }),
  shot('SH002', 5000, 9000, { treatment: 'TEXT_ON_SCREEN', spec: spec({ description: 'The legend of the sailor who ate a Semper Augustus bulb.', uncertaintyDevice: 'LABELLED_LEGEND', environment: { subjectKey: null, description: 'A merchant ship deck in the harbour' }, objects: [{ name: 'tulip bulb', basis: 'PERIOD_GENERIC', claimKeys: [] }] }) }),
  shot('SH003', 9000, 13000, { spec: spec({ description: 'The empty canal: nobody came to the auction.', uncertaintyDevice: 'ABSENCE', environment: { subjectKey: null, description: 'A still town canal between brick houses' }, lighting: 'moonlit night', objects: [{ name: 'wooden chair', basis: 'PERIOD_GENERIC', claimKeys: [] }] }) }),
  shot('SH004', 13000, 16000, { treatment: 'DOCUMENT_ANIMATION', spec: spec({ description: 'A promissory note for a bulb.', environment: { subjectKey: null, description: 'A tavern table' } }) }),
  shot('SH005', 16000, 20000, { spec: spec({ description: 'The auctioneer and Thijs in an empty auction room.', environment: { subjectKey: null, description: 'An auction room with rows of empty chairs' }, lighting: 'dusk' }), subjects: [{ subjectKey: 'CS03', detail: detail('PRIMARY') }, { subjectKey: 'CS01', detail: detail('SECONDARY') }] }),
];

/** Narration words over the 20 s, ~2.5 a second. */
export const BENCH_WORDS: StageWord[] = words(['in', 'the', 'winter', 'of', '1637', 'bulbs', 'changed', 'hands']);

export const HISTORY_ECONOMICS_FIXTURE: BenchFixture = { shots: BENCH_SHOTS, subjects: BENCH_SUBJECTS, words: BENCH_WORDS, period: 'Haarlem, 1637', title: { text: 'Tulip Mania', subtitle: 'look benchmark' } };

// ── Say What?: the Dancing Plague, Strasbourg 1518 ─────────────────────────
// Fictional or anonymous figures only (no real person's name or likeness); the presenter never appears. A single
// figure's description has no group word ("council", "townsfolk": it would be cast as several people), and no
// costume says "dark" (a light word, taken out of sprite prompts).

const strasbourg = (o: Partial<ContinuitySpec> & Pick<ContinuitySpec, 'name' | 'kind'>): ContinuitySpec => continuity({ era: 'Strasbourg, 1518', location: 'Strasbourg', ...o });

export const SAY_WHAT_BENCH_SUBJECTS: SubjectInput[] = [
  {
    key: 'CS01',
    spec: strasbourg({ name: 'The seamstress', kind: 'CHARACTER', castKind: 'FICTIONAL_COMPOSITE', basis: 'FICTION', description: 'an invented young seamstress of Strasbourg, swept up in the dancing', clothing: 'a white linen coif, a laced navy-blue bodice over a white linen shirt, a long russet woollen skirt, a linen apron', physicalDescription: 'slight, freckled, a long auburn plait', approximateAge: 'about twenty' }),
  },
  { key: 'CS02', spec: strasbourg({ name: 'The dancers of Strasbourg', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED', description: 'townsfolk who could not stop dancing in the summer of 1518', clothing: 'women in linen coifs, laced bodices and woollen skirts; men in doublets, hose and flat caps' }) },
  {
    key: 'CS03',
    spec: strasbourg({ name: 'The town musician', kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'RECONSTRUCTION', anonymous: true, description: 'a musician hired by the town to play for the dancing, a fiddle in his hands and a drum at his hip', clothing: 'a parti-coloured doublet, one half red and one half yellow, black hose, a black flat cap', physicalDescription: 'wiry, a long face, a short black beard' }),
  },
];

export const SAY_WHAT_BENCH_SHOTS: ShotInput[] = [
  shot('SH001', 0, 5000, {
    spec: spec({ description: 'The seamstress dances among the townsfolk in the crowded square in the July heat.', environment: { subjectKey: null, description: 'A town square of half-timbered houses in the July heat' }, lighting: 'harsh midday light' }),
    subjects: [{ subjectKey: 'CS01', detail: detail('PRIMARY', 'dances and cannot stop') }, { subjectKey: 'CS02', detail: detail('SECONDARY', 'dance around her') }],
    opener: true,
  }),
  shot('SH002', 5000, 9000, { treatment: 'TEXT_ON_SCREEN', spec: spec({ description: 'The later tale that fifteen dancers died each day.', uncertaintyDevice: 'LABELLED_LEGEND', environment: { subjectKey: null, description: 'A narrow street between half-timbered houses' }, lighting: 'dawn', objects: [{ name: 'lost wooden clog', basis: 'PERIOD_GENERIC', claimKeys: [] }] }) }),
  shot('SH003', 9000, 13000, {
    spec: spec({ description: "The empty chapel of the saint's shrine: a pair of small red shoes left on the altar step.", uncertaintyDevice: 'ABSENCE', environment: { subjectKey: null, description: "The empty chapel of a saint's shrine" }, lighting: 'night, lit by votive candles', objects: [{ name: 'pair of small red shoes', basis: 'PERIOD_GENERIC', claimKeys: [] }] }),
  }),
  shot('SH004', 13000, 16000, { treatment: 'DOCUMENT_ANIMATION', spec: spec({ description: "A physician's handwritten opinion that the cause is \"hot blood\".", environment: { subjectKey: null, description: "A physician's study" } }) }),
  shot('SH005', 16000, 20000, {
    spec: spec({
      description: 'The town musician plays on a wooden stage at dusk while the seamstress dances.',
      environment: { subjectKey: null, description: 'A wooden stage in the town square' },
      lighting: 'dusk',
      objects: [
        { name: 'drum', basis: 'PERIOD_GENERIC', claimKeys: [] },
        { name: 'fiddle', basis: 'PERIOD_GENERIC', claimKeys: [] },
      ],
    }),
    subjects: [{ subjectKey: 'CS03', detail: detail('PRIMARY', 'plays the fiddle') }, { subjectKey: 'CS01', detail: detail('SECONDARY', 'dances') }],
  }),
];

export const SAY_WHAT_BENCH_WORDS: StageWord[] = words(['in', 'the', 'summer', 'of', '1518', 'strasbourg', 'kept', 'dancing']);

export const SAY_WHAT_FIXTURE: BenchFixture = { shots: SAY_WHAT_BENCH_SHOTS, subjects: SAY_WHAT_BENCH_SUBJECTS, words: SAY_WHAT_BENCH_WORDS, period: 'Strasbourg, 1518', title: { text: 'The Dancing Plague', subtitle: 'look benchmark' } };

/**
 * The style-anchor candidates the Say What? bench paints while the channel has
 * no approved anchors: an invented townsman (never a real person, never the
 * presenter) and a street of the period, neither of them in the fixture.
 */
export const SAY_WHAT_ANCHOR_CANDIDATES: { character: Extract<AnchorCandidateSpec, { role: 'character' }>; set: Extract<AnchorCandidateSpec, { role: 'set' }> } = {
  character: {
    role: 'character',
    key: 'anchor-townsman',
    name: 'Anchor candidate: a townsman',
    description: 'an invented townsman of Strasbourg in 1518, a craftsman of middle age',
    costume: 'a russet woollen doublet over a white linen shirt, deep green hose, a black flat cap, brown leather shoes',
    features: 'a short brown beard, a broad friendly face',
  },
  set: { role: 'set', key: 'anchor-street', name: 'Anchor candidate: a street', description: 'A Strasbourg street in 1518: half-timbered houses with steep red-tiled roofs, a cobbled lane, the cathedral spire beyond; light: warm late-afternoon sun' },
};
