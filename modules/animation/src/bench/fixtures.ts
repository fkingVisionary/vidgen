import type { ContinuitySpec, DeliveryEmotion, DeliveryEnergy, ScriptBlockClass, ShotSpec } from '@docengine/core';
import type { AnchorCandidateSpec } from '../cast/service.ts';
import type { ActorOutput, ChoreographyOutput } from '../stage/schemas.ts';
import type { ShotInput, StageWord, SubjectInput } from '../stage/types.ts';

/**
 * The look bench's fixed fixtures: 20 seconds, five shots of the same shape
 * (an opener with a fictional figure among a real group, cast as single
 * people; a legend shot with a prop; a "no people" shot with a prop; an
 * unsourced document; a real role beside the fictional figure at dusk), so
 * every profile exercises the same planning, cast and staging paths. The Say
 * What? fixture also carries a direction (see BenchFixture.direction): a real
 * video's scenes are a choreographer's, with a pose for what each person
 * does, and the simple staging alone would show none of it.
 */

export interface BenchFixture {
  shots: ShotInput[];
  subjects: SubjectInput[];
  words: StageWord[];
  /** The period the cast plan and the asset QA judge costumes and objects against. */
  period: string;
  title: { text: string; subtitle: string };
  /**
   * The fixture's direction: what a choreographer would return for its shots
   * (poses, pops, a thought bubble, an insert card, camera beats), fixed so
   * every run stages the same scenes. It goes through the planner exactly as
   * a choreographer's answer does (its poses are checked requests, painted by
   * the pose painter; code enforces every rule on it). Absent: the simple
   * staging of every shot.
   */
  direction?: ChoreographyOutput;
  /**
   * The fixture's narration: one line per shot, in shot order, in its channel's voice and style (about 65 words, some
   * 25 s spoken). A channel's sample (sample/) is narrated from it with the channel's own voice and timed on what the
   * voice returns; the look bench never reads it (it renders without a voice: KI-241).
   */
  narration?: FixtureLine[];
}

/** One line of a fixture's narration: what is said over a shot, and how (the rest of its delivery is the script's default). */
export interface FixtureLine {
  shotKey: string;
  text: string;
  emotion: DeliveryEmotion;
  energy: DeliveryEnergy;
  /** What kind of statement it is (a later legend is UNCERTAIN): the voice's performance reads it as a script block's. */
  infoClass: ScriptBlockClass;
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

/** Tulip Mania in 68 words, one line per shot (the sailor is a later legend, and said so). */
export const BENCH_NARRATION: FixtureLine[] = [
  { shotKey: 'SH001', text: 'Haarlem, winter 1637. In tavern back rooms, florists are trading tulip bulbs they have never even seen.', emotion: 'CURIOUS', energy: 'MEDIUM', infoClass: 'DOCUMENTED' },
  { shotKey: 'SH002', text: 'Legend says a sailor once ate a priceless bulb, thinking it was an onion. Nobody can prove it.', emotion: 'CURIOUS', energy: 'MEDIUM', infoClass: 'UNCERTAIN' },
  { shotKey: 'SH003', text: 'Then, in February, the buyers simply stop turning up.', emotion: 'TENSE', energy: 'LOW', infoClass: 'DOCUMENTED' },
  { shotKey: 'SH004', text: "What's left are promises: notes for bulbs, at prices no one will pay.", emotion: 'REFLECTIVE', energy: 'MEDIUM', infoClass: 'DOCUMENTED' },
  { shotKey: 'SH005', text: 'The auctioneer calls. The room stays empty. The tulip craze is over.', emotion: 'SOMBER', energy: 'LOW', infoClass: 'RECONSTRUCTION' },
];

export const HISTORY_ECONOMICS_FIXTURE: BenchFixture = { shots: BENCH_SHOTS, subjects: BENCH_SUBJECTS, words: BENCH_WORDS, period: 'Haarlem, 1637', title: { text: 'Tulip Mania', subtitle: 'look benchmark' }, narration: BENCH_NARRATION };

// ── Say What?: the Dancing Plague, Strasbourg 1518 ─────────────────────────
// Fictional or anonymous figures only (no real person's name or likeness); the presenter never appears. A single
// figure's description has no group word ("council", "townsfolk": it would be cast as several people), and no
// costume says "dark" (a light word, taken out of sprite prompts). A group's clothing is one person's outfit (each
// member is drawn in it), and each place is described as a storyboard would (what stands in it), so a set is painted
// from its own description and not from the style anchor.

const strasbourg = (o: Partial<ContinuitySpec> & Pick<ContinuitySpec, 'name' | 'kind'>): ContinuitySpec => continuity({ era: 'Strasbourg, 1518', location: 'Strasbourg', ...o });

export const SAY_WHAT_BENCH_SUBJECTS: SubjectInput[] = [
  {
    key: 'CS01',
    spec: strasbourg({ name: 'The seamstress', kind: 'CHARACTER', castKind: 'FICTIONAL_COMPOSITE', basis: 'FICTION', description: 'an invented young seamstress of Strasbourg, swept up in the dancing', clothing: 'a white linen coif, a laced navy-blue bodice over a white linen shirt, a long russet woollen skirt, a linen apron', physicalDescription: 'slight, freckled, a long auburn plait', approximateAge: 'about twenty' }),
  },
  {
    key: 'CS02',
    spec: strasbourg({ name: 'The dancers of Strasbourg', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED', description: 'townsfolk who could not stop dancing in the summer of 1518', clothing: 'a loose linen shirt, a laced leather jerkin, woollen hose, a flat cap, worn leather shoes', physicalDescription: 'worn out from days of dancing, hair plastered to the forehead' }),
  },
  {
    key: 'CS03',
    spec: strasbourg({ name: 'The town musician', kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'RECONSTRUCTION', anonymous: true, description: 'a musician hired by the town to play for the dancing, a fiddle in his hands and a drum at his hip', clothing: 'a parti-coloured doublet, one half red and one half yellow, black hose, a black flat cap', physicalDescription: 'wiry, a long face, a short black beard' }),
  },
  {
    key: 'CS04',
    spec: strasbourg({ name: 'The physician', kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'RECONSTRUCTION', anonymous: true, description: 'a town physician of Strasbourg, asked what ails the dancers', clothing: "a long black scholar's gown with wide sleeves, a white linen collar, a flat black doctor's cap, black shoes", physicalDescription: 'elderly, thin, a long grey beard, round spectacles' }),
  },
  // The later tale is told by someone to listeners, and the shoes are handed out by someone (SW-031: people in every shot).
  {
    key: 'CS05',
    spec: strasbourg({ name: 'The pamphlet seller', kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'RECONSTRUCTION', anonymous: true, era: 'Strasbourg, some years after 1518', description: 'a pedlar who, years later, tells the tale of the dancing at a market, a rolled pamphlet waved in one hand', clothing: 'a patched brown woollen coat over a white linen shirt, green hose, a floppy red cap, a leather satchel at his hip', physicalDescription: 'round, red-cheeked, a bushy ginger beard, a big grin', approximateAge: 'about forty' }),
  },
  {
    key: 'CS06',
    spec: strasbourg({ name: 'The listeners at the market', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'RECONSTRUCTION', era: 'Strasbourg, some years after 1518', description: 'townsfolk of a later year who stop at the market to hear the tale of the dancing', clothing: 'a plain linen shirt, a brown woollen jerkin, grey woollen hose, a felt hat, leather shoes', physicalDescription: 'curious, wide-eyed' }),
  },
  {
    key: 'CS07',
    spec: strasbourg({ name: 'The shrine priest', kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'RECONSTRUCTION', anonymous: true, description: "a priest at the saint's shrine who hands the worn-out dancers small red shoes", clothing: 'a long white linen surplice over a black cassock, a black skullcap', physicalDescription: 'round-faced, clean-shaven, kind tired eyes', approximateAge: 'about fifty' }),
  },
];

export const SAY_WHAT_BENCH_SHOTS: ShotInput[] = [
  shot('SH001', 0, 5000, {
    spec: spec({
      description: 'The seamstress dances among the townsfolk in the crowded square in the July heat.',
      environment: { subjectKey: null, description: 'A town square of half-timbered houses in the July heat, a wide cobbled square with a stone fountain in the middle and market stalls with striped awnings along one side' },
      lighting: 'harsh midday light',
    }),
    subjects: [{ subjectKey: 'CS01', detail: detail('PRIMARY', 'dances and cannot stop') }, { subjectKey: 'CS02', detail: detail('SECONDARY', 'dance around her') }],
    opener: true,
  }),
  shot('SH002', 5000, 9000, {
    // The later tale, told by someone to listeners (SW-031): not an empty street with a clog and pops.
    spec: spec({
      description: 'Years later, a pamphlet seller tells the tale of the dancing to listeners at a market.',
      uncertaintyDevice: 'LABELLED_LEGEND',
      overlays: [{ kind: 'RECONSTRUCTION_LABEL', text: 'A later tale', reason: 'the legend is labelled as one', claimKeys: [], auto: false }],
      environment: { subjectKey: null, description: 'A market corner of a later year, a trestle table under a striped awning at the edge of a cobbled square, half-timbered houses behind' },
      lighting: 'morning light',
    }),
    subjects: [{ subjectKey: 'CS05', detail: detail('PRIMARY', 'tells the tale with his arms flung wide') }, { subjectKey: 'CS06', detail: detail('SECONDARY', 'listen open-mouthed') }],
  }),
  shot('SH003', 9000, 13000, {
    // The worn-out dancers at the saint's shrine as the red shoes are handed out (SW-031): not an empty chapel.
    spec: spec({
      description: "The worn-out dancers at the saint's shrine as a priest hands out small red shoes.",
      environment: { subjectKey: null, description: "The chapel of a saint's shrine, a small stone chapel with a vaulted ceiling and a carved wooden altar on a wide stone step, racks of votive candles and a narrow arched window" },
      lighting: 'night, lit by votive candles',
      objects: [{ name: 'pair of small red shoes', basis: 'PERIOD_GENERIC', claimKeys: [] }],
    }),
    subjects: [{ subjectKey: 'CS07', detail: detail('PRIMARY', 'hands out small red shoes') }, { subjectKey: 'CS02', detail: detail('SECONDARY', 'slump, worn out, and take the shoes') }],
  }),
  shot('SH004', 13000, 16000, {
    treatment: 'DOCUMENT_ANIMATION',
    spec: spec({
      description: "A physician's handwritten opinion that the cause is \"hot blood\".",
      environment: { subjectKey: null, description: "A physician's study, a small wood-panelled room with a heavy oak desk of glass flasks and a brass balance, shelves of leather-bound books and a tall-backed chair" },
    }),
    subjects: [{ subjectKey: 'CS04', detail: detail('PRIMARY', 'holds up a sheet of paper and squints at it, one finger raised') }],
  }),
  shot('SH005', 16000, 20000, {
    spec: spec({
      description: 'The town musician plays on a wooden stage at dusk while the seamstress dances.',
      environment: { subjectKey: null, description: 'A wooden stage in the town square, a low platform of rough planks on barrels with bunting strung between two poles and the half-timbered houses of the square behind' },
      lighting: 'dusk',
      objects: [
        { name: 'drum', basis: 'PERIOD_GENERIC', claimKeys: [] },
        { name: 'fiddle', basis: 'PERIOD_GENERIC', claimKeys: [] },
      ],
    }),
    subjects: [{ subjectKey: 'CS03', detail: detail('PRIMARY', 'plays the fiddle') }, { subjectKey: 'CS01', detail: detail('SECONDARY', 'dances') }],
  }),
];

/** The words are: in the summer of 1518 strasbourg kept dancing (w4 "1518", w5 "strasbourg", w7 "dancing", and every eighth after). */
export const SAY_WHAT_BENCH_WORDS: StageWord[] = words(['in', 'the', 'summer', 'of', '1518', 'strasbourg', 'kept', 'dancing']);

const actor = (id: string, character: string, subjectKey: string, x: number, enter: [string, 'left' | 'right'], poses: [string, string][], hops: string[], talk: [string, string][] = []): ActorOutput => ({
  id,
  character,
  subjectKey,
  x,
  height: 0.58,
  flip: false,
  enter: { at: enter[0], from: enter[1] },
  exit: null,
  poses: poses.map(([at, pose]) => ({ at, pose })),
  talk: talk.map(([from, to]) => ({ from, to })),
  hops,
  sizeGag: false,
});
const beat = (at: string, zoom: number, x = 0, y = 0, ease: 'snap' | 'smooth' = 'snap') => ({ at, zoom, x, y, ease });

/** The cast keys the fixture's plan derives (the art director's stand-in: one single person per character, a group as its members). */
const SEAMSTRESS = 'the-seamstress';
const DANCERS = ['the-dancers-of-strasbourg-1', 'the-dancers-of-strasbourg-2', 'the-dancers-of-strasbourg-3'] as const;
const MUSICIAN = 'the-town-musician';
const PHYSICIAN = 'the-physician';
const SELLER = 'the-pamphlet-seller';
const LISTENERS = ['the-listeners-at-the-market-1', 'the-listeners-at-the-market-2', 'the-listeners-at-the-market-3'] as const;
const PRIEST = 'the-shrine-priest';

/**
 * The Say What? fixture's direction (the cut-out cartoon without a guide, its
 * scenes since SW-031): every shot shows the story's people doing what the
 * narration says, each pose a request the pose painter paints, and no word
 * floats on the picture (no pops, no card, no thought bubble with words). The
 * later tale is told by a pamphlet seller to listeners who gasp at it, then
 * doubt it; the worn-out dancers stand at the saint's shrine as the priest
 * holds out the red shoes (held, in his pose); the physician holds up his
 * paper, then shrugs; the musician saws at his fiddle while the seamstress
 * dances, then wilts. The fictional seamstress stands apart from the people of
 * the record.
 */
export const SAY_WHAT_BENCH_DIRECTION: ChoreographyOutput = {
  scenes: [
    {
      shotKey: 'SH001',
      set: 'set-a-town-square-of-half-timbered-houses',
      colour: null,
      actors: [
        actor('seamstress', SEAMSTRESS, 'CS01', 0.16, ['w0', 'left'], [['w0', 'dancing'], ['w8', 'exhausted']], ['w2', 'w4', 'w6']),
        actor('dancer-1', DANCERS[0], 'CS02', 0.5, ['w1', 'right'], [['w1', 'dancing']], ['w3', 'w7']),
        actor('dancer-2', DANCERS[1], 'CS02', 0.68, ['w2', 'right'], [['w2', 'dancing']], ['w5', 'w9']),
        actor('dancer-3', DANCERS[2], 'CS02', 0.85, ['w3', 'right'], [['w3', 'dancing']], ['w6', 'w10']),
      ],
      props: [],
      // The place and the date are the narration's (no words on the picture): "Strasbourg, 1518."
      pops: [],
      shapes: [],
      camera: [beat('w5', 1.15), beat('w9', 1)],
    },
    {
      // The later tale, told: the pamphlet seller tells it, the listeners gasp at the fifteen a day, one doubts it.
      shotKey: 'SH002',
      set: 'set-a-market-corner-of-a-later',
      colour: null,
      actors: [
        actor('seller', SELLER, 'CS05', 0.3, ['w12', 'left'], [['w12', 'telling-tale'], ['w17', 'arms-wide']], ['w15'], [['w12', 'w20']]),
        actor('listener-1', LISTENERS[0], 'CS06', 0.5, ['w12', 'right'], [['w12', 'listening'], ['w17', 'gasping']], ['w17']),
        actor('listener-2', LISTENERS[1], 'CS06', 0.68, ['w13', 'right'], [['w13', 'listening'], ['w17', 'gasping']], []),
        actor('listener-3', LISTENERS[2], 'CS06', 0.86, ['w13', 'right'], [['w13', 'listening'], ['w20', 'doubtful']], ['w20']),
      ],
      props: [],
      pops: [],
      shapes: [],
      camera: [beat('w16', 1.1, 0, 0, 'smooth')],
    },
    {
      // The worn-out dancers at the shrine as the red shoes are handed out: the priest holds a pair out (drawn in his
      // pose, so it is held, never stuck on a wall or a sill), and the nearest dancer reaches for it.
      shotKey: 'SH003',
      set: 'set-the-chapel-of-a-saint-s-shrine',
      colour: null,
      actors: [
        actor('priest', PRIEST, 'CS07', 0.3, ['w22', 'left'], [['w22', 'holding-out-shoes'], ['w28', 'blessing']], []),
        actor('dancer-1', DANCERS[0], 'CS02', 0.5, ['w22', 'right'], [['w22', 'worn-out'], ['w26', 'taking-shoes']], []),
        actor('dancer-2', DANCERS[1], 'CS02', 0.68, ['w23', 'right'], [['w23', 'worn-out']], []),
        actor('dancer-3', DANCERS[2], 'CS02', 0.86, ['w23', 'right'], [['w23', 'worn-out']], []),
      ],
      props: [],
      pops: [],
      shapes: [],
      camera: [beat('w23', 1.1, 0, 0, 'smooth'), beat('w28', 1.2, 0, 0.05, 'smooth')],
    },
    {
      // A document shot is a person holding the paper (a pose drawn holding it), never a loose sheet.
      shotKey: 'SH004',
      set: 'set-a-physician-s-study',
      colour: null,
      // His base drawing stays the first pose (what a pose that cannot be had falls back to): the paper comes up a beat in.
      actors: [actor('physician', PHYSICIAN, 'CS04', 0.4, ['w31', 'left'], [['w32', 'holding-paper'], ['w36', 'shrugging']], ['w37'], [['w32', 'w35']])],
      props: [],
      // His verdict is the narration's ("hot blood"): no words in a bubble.
      pops: [],
      shapes: [],
      camera: [beat('w34', 1.2, -0.04, 0)],
    },
    {
      shotKey: 'SH005',
      set: 'set-a-wooden-stage-in-the-town',
      colour: null,
      actors: [
        actor('musician', MUSICIAN, 'CS03', 0.32, ['w39', 'left'], [['w39', 'playing-fiddle'], ['w45', 'wiping-brow']], ['w41', 'w43']),
        actor('seamstress', SEAMSTRESS, 'CS01', 0.68, ['w39', 'right'], [['w39', 'dancing'], ['w44', 'exhausted']], ['w40', 'w42']),
      ],
      props: [],
      pops: [],
      shapes: [],
      camera: [beat('w42', 1.15), beat('w46', 1)],
    },
  ],
  newCast: {
    characters: [],
    poses: [
      { character: SEAMSTRESS, pose: 'dancing', description: 'mid-dance, one knee up, both arms flung in the air, her plait flying, a dazed open-mouthed face' },
      { character: SEAMSTRESS, pose: 'exhausted', description: 'still dancing but drooping, arms hanging, head lolling, eyes half shut, drops of sweat flying off her' },
      { character: DANCERS[0], pose: 'dancing', description: 'mid-dance, hopping on one foot, both arms flung up, a dazed wide-eyed face' },
      { character: DANCERS[1], pose: 'dancing', description: 'mid-dance, spinning with arms out wide, his cap flying off, a helpless grin' },
      { character: DANCERS[2], pose: 'dancing', description: 'mid-dance, knees bent, fists pumping, eyes shut, mouth wide open' },
      { character: PHYSICIAN, pose: 'holding-paper', description: 'holding a small sheet of paper up in both hands, squinting at it through his spectacles, one eyebrow raised' },
      { character: PHYSICIAN, pose: 'shrugging', description: 'shrugging with both palms turned up, the sheet of paper in one hand, a baffled face' },
      { character: MUSICIAN, pose: 'playing-fiddle', description: 'sawing at a fiddle tucked under his chin, one foot tapping, a small drum at his hip, eyes shut' },
      { character: MUSICIAN, pose: 'wiping-brow', description: 'the fiddle lowered in one hand, mopping his brow with his sleeve, worn out, cheeks puffed' },
      { character: SELLER, pose: 'telling-tale', description: 'telling a tale, leaning in, one hand cupped by his mouth, the other waving a rolled pamphlet, eyebrows up' },
      { character: SELLER, pose: 'arms-wide', description: 'arms flung wide to show how big the tale is, the rolled pamphlet in one hand, mouth wide open' },
      { character: LISTENERS[0], pose: 'listening', description: 'leaning in to listen, hands clasped at the chest, eyes wide' },
      { character: LISTENERS[0], pose: 'gasping', description: 'gasping, both hands to the cheeks, mouth a big O' },
      { character: LISTENERS[1], pose: 'listening', description: 'listening on tiptoe, one hand cupped behind an ear' },
      { character: LISTENERS[1], pose: 'gasping', description: 'gasping, leaning back, one hand over the mouth, eyes popping' },
      { character: LISTENERS[2], pose: 'listening', description: 'listening with the head tilted, chin in one hand' },
      { character: LISTENERS[2], pose: 'doubtful', description: 'arms folded, one eyebrow raised, a doubtful frown' },
      { character: PRIEST, pose: 'holding-out-shoes', description: 'holding out a pair of small red shoes in both hands, a kind tired smile' },
      { character: PRIEST, pose: 'blessing', description: 'one hand raised in a blessing, the other holding a pair of small red shoes, eyes half shut' },
      { character: DANCERS[0], pose: 'worn-out', description: 'slumped with exhaustion, arms hanging, feet still twitching, eyes half shut' },
      { character: DANCERS[0], pose: 'taking-shoes', description: 'reaching out with both hands for a pair of small red shoes, worn out, a hopeful face' },
      { character: DANCERS[1], pose: 'worn-out', description: 'swaying on the spot, head drooping, one shoe hanging off a foot' },
      { character: DANCERS[2], pose: 'worn-out', description: 'leaning on his knees, out of breath, cap askew' },
    ],
    props: [],
    sets: [],
  },
};

/**
 * The Dancing Plague in 65 words, in the channel's voice (conversational, evidence-led, a little cheeky): one line per
 * shot, in the shots' order. The shrine comes before the doctors on screen, so the narration says "in the end" and
 * "but first"; the fifteen deaths a day are a later tale, and said so.
 */
export const SAY_WHAT_NARRATION: FixtureLine[] = [
  { shotKey: 'SH001', text: "Strasbourg, 1518. A woman starts dancing in the street, and she can't stop. Within weeks, dozens join her.", emotion: 'CURIOUS', energy: 'HIGH', infoClass: 'DOCUMENTED' },
  { shotKey: 'SH002', text: "Later tales said fifteen died a day. The records? They don't say so.", emotion: 'CURIOUS', energy: 'MEDIUM', infoClass: 'UNCERTAIN' },
  { shotKey: 'SH003', text: "In the end, the dancers were led to a saint's shrine and given red shoes.", emotion: 'REFLECTIVE', energy: 'LOW', infoClass: 'DOCUMENTED' },
  { shotKey: 'SH004', text: "But first, the doctors' verdict: hot blood.", emotion: 'NEUTRAL', energy: 'MEDIUM', infoClass: 'DOCUMENTED' },
  { shotKey: 'SH005', text: 'The cure? More dancing. The town hired musicians and built a stage.', emotion: 'EXCITED', energy: 'HIGH', infoClass: 'DOCUMENTED' },
];

export const SAY_WHAT_FIXTURE: BenchFixture = { shots: SAY_WHAT_BENCH_SHOTS, subjects: SAY_WHAT_BENCH_SUBJECTS, words: SAY_WHAT_BENCH_WORDS, period: 'Strasbourg, 1518', title: { text: 'The Dancing Plague', subtitle: 'look benchmark' }, direction: SAY_WHAT_BENCH_DIRECTION, narration: SAY_WHAT_NARRATION };

/**
 * The fixture as the owner's first sample had it (before SW-031): the later
 * tale a lost clog alone on an insert card under "THE LEGEND SAYS…", and the
 * shrine an empty chapel with the red shoes on its step under a "?". The
 * guides before v6, which projects pinned to them keep, still draw these
 * devices: their tests run on it. Never what the channel's sample or bench
 * stages now.
 */
const pop = (at: string, text: string, x: number, y: number, size: number, rotation: number, colour: string | null = null) => ({ at, until: null, text, x, y, size, colour, rotation });
const FIRST_SAMPLE_SHOTS: Record<string, ShotInput> = {
  SH002: shot('SH002', 5000, 9000, {
    treatment: 'TEXT_ON_SCREEN',
    spec: spec({
      description: 'The later tale that fifteen dancers died each day.',
      uncertaintyDevice: 'LABELLED_LEGEND',
      environment: { subjectKey: null, description: 'A narrow street between half-timbered houses, overhanging upper storeys above a cobbled lane and shuttered shop fronts' },
      lighting: 'dawn',
      objects: [{ name: 'lost wooden clog', basis: 'PERIOD_GENERIC', claimKeys: [] }],
    }),
  }),
  SH003: shot('SH003', 9000, 13000, {
    spec: spec({
      description: "The empty chapel of the saint's shrine: a pair of small red shoes left on the altar step.",
      uncertaintyDevice: 'ABSENCE',
      environment: { subjectKey: null, description: "The empty chapel of a saint's shrine, a small stone chapel with a vaulted ceiling and a carved wooden altar on a wide stone step, racks of votive candles and a narrow arched window" },
      lighting: 'night, lit by votive candles',
      objects: [{ name: 'pair of small red shoes', basis: 'PERIOD_GENERIC', claimKeys: [] }],
    }),
  }),
};
const FIRST_SAMPLE_SCENES: Record<string, ChoreographyOutput['scenes'][number]> = {
  SH002: {
    shotKey: 'SH002',
    set: null,
    colour: '#f6c453',
    actors: [],
    props: [{ id: 'clog', prop: 'lost-wooden-clog', height: 0.2, keys: [{ at: 'w12', x: 0.5, y: 0.5, rotation: 0 }], arc: 0, landing: 'none', placement: 'rests' }],
    pops: [pop('w12', 'THE LEGEND SAYS…', 0.5, 0.16, 88, -4), pop('w17', '15 A DAY?', 0.5, 0.72, 96, 3, '#ffffff'), pop('w20', '?', 0.82, 0.36, 150, 10, '#ffffff')],
    shapes: [],
    camera: [beat('w16', 1.1, 0, 0, 'smooth')],
  },
  SH003: {
    shotKey: 'SH003',
    set: 'set-the-empty-chapel-of-a-saint-s',
    colour: null,
    actors: [],
    props: [{ id: 'shoes', prop: 'pair-of-small-red-shoes', height: 0.1, keys: [{ at: 'w22', x: 0.5, y: 0.8, rotation: 0 }], arc: 0, landing: 'none', placement: 'rests' }],
    pops: [pop('w24', '?', 0.66, 0.3, 150, 0)],
    shapes: [],
    camera: [beat('w23', 1.1, 0, 0, 'smooth'), beat('w28', 1.25, 0, 0.05, 'smooth')],
  },
};
const firstSampleScenes = SAY_WHAT_BENCH_DIRECTION.scenes.map((s) => FIRST_SAMPLE_SCENES[s.shotKey] ?? s);
const firstSampleCast = new Set(firstSampleScenes.flatMap((s) => s.actors.map((a) => a.character)));
export const SAY_WHAT_FIRST_SAMPLE_FIXTURE: BenchFixture = {
  ...SAY_WHAT_FIXTURE,
  shots: SAY_WHAT_BENCH_SHOTS.map((s) => FIRST_SAMPLE_SHOTS[s.key] ?? s),
  direction: { scenes: firstSampleScenes, newCast: { ...SAY_WHAT_BENCH_DIRECTION.newCast, poses: SAY_WHAT_BENCH_DIRECTION.newCast.poses.filter((p) => firstSampleCast.has(p.character) && firstSampleScenes.some((s) => s.actors.some((a) => a.character === p.character && a.poses.some((x) => x.pose === p.pose)))) } },
};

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
