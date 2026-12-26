import { REVIEW_LEFT_OPEN, runtimeTarget, type ClaimVerdict, type Presentation } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildArchitecture, toArchitectOutput, type FindingKind, type SelectedUnit } from './architecture.ts';
import { EvidenceBase } from './evidence.ts';
import { computeArchitectureReport } from './quality.ts';
import { ArchitectOutput, type ArchitectSequence } from './schemas.ts';
import { fakeEvidenceInput, withWords } from './testing.ts';

/**
 * KI-996: whole plans through the whole gate. Three true-crime shapes the channel tells, written as a good planner
 * writes them: present tense, headings in Title Case, "Dawn" and "Late May 1855" in the settings, numbers in words in
 * the evidence and in digits in the plan. Each must pass, and one lie at a time put into each must still be refused.
 *
 * Every person, place and event here is INVENTED for the test: none of it is research.
 */

type ClaimRow = readonly [key: string, verdict: ClaimVerdict, statement: string, quote: string, importance?: 'KEY' | 'SUPPORTING'];

function dossier(id: string, summary: string, rows: readonly ClaimRow[], people: readonly { name: string; role: string; claimKeys: string[] }[]): EvidenceBase {
  const base = fakeEvidenceInput();
  const nothing = { summary: '', claimKeys: [] };
  return new EvidenceBase({
    dossierId: `dossier-${id}`,
    dossierVersion: 1,
    summary,
    content: {
      ...base.content,
      timeline: [],
      keyFigures: people.map((p) => ({ ...p, description: p.role })),
      priceEvidence: [],
      myths: [],
      interpretations: [],
      bubbleAssessment: { ...nothing, argumentsFor: [], argumentsAgainst: [] },
      narrativeHistory: { ...nothing, milestones: [] },
      openQuestions: [],
      missingEvidence: [],
    },
    sources: [{ id: 'src-R', title: 'Court record (invented)', sourceType: 'PRIMARY', author: null, publishedDate: null, domain: 'example.org', retrieved: true, duplicateOfId: null }],
    claims: rows.map(([key, verdict, statement, quote, importance = 'KEY']) => ({
      id: `claim-${key}`,
      key,
      statement,
      claimType: 'EVENT',
      importance,
      verdict,
      confidence: 'HIGH',
      popularVersion: null,
      notes: null,
      citations: [{ sourceId: 'src-R', stance: 'SUPPORTS', quote, quoteVerified: true }],
    })),
  });
}

const unit = (key: string, title: string, claimKeys: string[], names: readonly string[]): SelectedUnit => ({
  id: `cand-${key}`, key, title, hook: title, storyType: 'CRIME_AND_FRAUD' as SelectedUnit['storyType'],
  characters: names.map((name) => ({ name, kind: 'NAMED_PERSON', role: 'in the record', claimKeys })),
  setting: '', timePeriod: '', desire: '', conflict: '', stakes: '', escalation: '', turningPoint: '', payoff: '', viewerQuestion: '',
  mythThread: null, notes: null, claimKeys, historicalStatus: 'ESTABLISHED', historicalConfidence: 9, rankScore: 7,
  status: 'PROPOSED', priority: 'NORMAL', editorNotes: null, narrativeMode: null, centralQuestion: null, povStrategy: null,
  humanStakes: null, storyDesign: null, selectionOrder: null, reserve: false,
}) as SelectedUnit;

type Beat = ArchitectSequence['beats'][number];
const beat = (fn: Beat['function'], basis: Beat['basis'], description: string, claimKeys: string[], castIds: string[] = [], speech: Beat['speech'] = []): Beat => ({ function: fn, basis, description, claimKeys, castIds, speech });
const told = (claimKey: string, presentation: Presentation, instruction: string) => ({ claimKey, presentation, instruction });
const documented = (value: string) => ({ value, basis: 'DOCUMENTED' as const });
const imagined = (value: string) => ({ value, basis: 'RECONSTRUCTION' as const });
const person = (id: string, name: string, claimKeys: string[], kind: 'REAL_PERSON' | 'REAL_GROUP' | 'REAL_ROLE' = 'REAL_PERSON') => ({ id, name, kind, description: 'As the record shows them.', claimKeys, justification: '' });

type Written = Pick<ArchitectSequence, 'title' | 'candidateKeys' | 'openingHook' | 'question' | 'conflict' | 'reveal' | 'endingBeat' | 'transition' | 'beats' | 'setting' | 'claimKeys'> & Partial<Omit<ArchitectSequence, 'visual' | 'continuity'>> & { visual?: Partial<ArchitectSequence['visual']>; continuity?: Partial<ArchitectSequence['continuity']> };
const sequence = ({ visual, continuity, ...s }: Written): ArchitectSequence => ({
  purpose: 'Moves the story on.', mode: 'INVESTIGATION', escalation: 'It gets harder to explain.', consequence: 'Nobody can go back.', contextClaims: [], presentation: [], estimatedDurationSec: 100,
  ...s,
  visual: { environment: '', keyObjects: [], physicalActions: [], emotionalState: '', visualMetaphor: '', mustShow: [], mustAvoid: [], shotIdeas: [], ...visual },
  continuity: { carriesIn: [], carriesOut: [], opens: [], resolves: [], timeJump: 'FORWARD', ...continuity },
});

const plan = (p: Pick<ArchitectOutput, 'logline' | 'centralQuestion' | 'thesis' | 'resolution' | 'cast' | 'sequences'>): ArchitectOutput => ({
  centralHumanStakes: 'Their freedom, and their good names.', narrativeMode: 'INVESTIGATION', secondaryModes: [], povStrategy: { type: 'INVESTIGATOR', description: 'The narrator follows the trail.' },
  narrativeSpine: 'Each step answers one question and opens the next.', orderNote: '', unusedCandidates: [],
  ...p,
});

/** A change that writes these words into one beat (sequence and beat as the plan numbers them). */
const says = (sequence: number, beat: number, words: string) => (o: ArchitectOutput) => {
  o.sequences[sequence - 1]!.beats[beat - 1]!.description = words;
};
/** A change of a sequence's heading, with a line that takes up its noun. */
const headed = (sequence: number, title: string, line: string) => (o: ArchitectOutput) => {
  Object.assign(o.sequences[sequence - 1]!, { title, conflict: line });
};

interface Case {
  name: string;
  evidence: EvidenceBase;
  units: SelectedUnit[];
  plan: () => ArchitectOutput;
  /** Changes a good planner may make, each without a finding. */
  honest: [string, (o: ArchitectOutput) => void][];
  /** One lie at a time, and the finding that refuses it. */
  lies: [string, FindingKind, (o: ArchitectOutput) => void][];
}

// ── A robbery in 1855 with five named men ────────────────────────────────────

const gold: Case = {
  name: 'a robbery in 1855 with five named men',
  evidence: dossier('gold', 'Five men take gold from a night train and leave lead shot in its place (invented test case).', [
    ['C001', 'ESTABLISHED', 'On the night of 15 May 1855 two hundred pounds of gold left London Bridge on the mail train in three iron-bound boxes.', 'three boxes of gold, two hundred pounds in weight, were put upon the night mail'],
    ['C002', 'ESTABLISHED', 'Edwin Moss, a lock-maker, and Thomas Carrick planned the robbery over fourteen months.', 'Moss and Carrick had it in hand some fourteen months'],
    ['C003', 'ESTABLISHED', 'William Harker, a clerk of the railway, let Moss press the keys of the safe into wax.', 'Harker gave the keys to Moss, who pressed them in wax'],
    ['C004', 'ESTABLISHED', 'James Tilley, the guard of the train, let the men into his van.', 'the prisoner Tilley, guard of the train, admitted them to the van'],
    ['C005', 'ESTABLISHED', 'The robbers left lead shot in the boxes so that the weight would be right.', 'the boxes were found to hold lead shot'],
    ['C006', 'ESTABLISHED', 'At Boulogne one box weighed forty pounds less than it should.', 'one box was forty pounds light at Boulogne'],
    ['C007', 'PROBABLE', 'Henry Slade, a lawyer, sold the gold in small lots.', 'it was believed that Slade disposed of the gold'],
    ['C008', 'ESTABLISHED', 'In 1856 Moss, already in prison for another crime, told the police everything after Carrick kept the money meant for Kate Dunn.', 'Moss made a full statement when he heard that Kate Dunn had not been paid'],
    ['C009', 'ESTABLISHED', 'Carrick, Harker and Tilley were found guilty in January 1857.', 'the jury found all three guilty', 'SUPPORTING'],
  ], [
    { name: 'Edwin Moss', role: 'Lock-maker', claimKeys: ['C002', 'C008'] }, { name: 'Thomas Carrick', role: 'Planner', claimKeys: ['C002'] },
    { name: 'William Harker', role: 'Clerk', claimKeys: ['C003'] }, { name: 'James Tilley', role: 'Guard', claimKeys: ['C004'] }, { name: 'Henry Slade', role: 'Lawyer', claimKeys: ['C007'] },
  ]),
  units: [
    unit('S01', 'The keys in the wax', ['C002', 'C003'], ['Edwin Moss', 'Thomas Carrick', 'William Harker']),
    unit('S02', 'Lead for gold', ['C001', 'C004', 'C005', 'C006'], ['James Tilley', 'Edwin Moss']),
    unit('S03', 'The unpaid woman', ['C007', 'C008', 'C009'], ['Henry Slade', 'Edwin Moss', 'Thomas Carrick']),
  ],
  plan: () => plan({
    logline: 'Five men empty three locked boxes on a moving train, and nobody notices until the gold is lead.',
    centralQuestion: 'How do 200 pounds of gold turn into lead between London and Boulogne?',
    thesis: 'The locks hold. The people around them do not.',
    resolution: 'The plan is perfect until one man does not get what he was promised for someone else.',
    cast: [person('R1', 'Edwin Moss', ['C002', 'C003', 'C008']), person('R2', 'Thomas Carrick', ['C002', 'C008']), person('R3', 'William Harker', ['C003']), person('R4', 'James Tilley', ['C004']), person('R5', 'Henry Slade', ['C007'])],
    sequences: [
      sequence({
        title: 'Fourteen Months for One Night', candidateKeys: ['S01'], claimKeys: ['C002', 'C003'],
        openingHook: 'A clerk hands over two keys, and a lock-maker reaches for a tin of wax.', question: 'How do you rob a safe that opens only with two keys?', conflict: 'The safe is new, and the railway trusts it.', reveal: 'The keys leave the office for a minute, and that is enough.', endingBeat: 'Two keys in wax, side by side.', transition: 'Now they need a train.',
        beats: [
          beat('COLD_OPEN', 'DOCUMENTED', 'Harker hands Moss the keys, and Moss presses them into wax.', ['C003'], ['R1', 'R3']),
          beat('STAKES', 'DOCUMENTED', 'Moss and Carrick work on the plan for 14 months.', ['C002'], ['R1', 'R2']),
          beat('ESCALATION', 'RECONSTRUCTION', 'Night after night Moss files a blank key and holds it up to the lamp.', ['C002', 'C003'], ['R1']),
        ],
        setting: { location: imagined('Inside a railway office, London Bridge'), date: imagined('Autumn, the year before'), timeOfDay: imagined('Broad daylight') },
        visual: { environment: 'A 19th-century office with a tall desk, a gas lamp and a very serious safe.', keyObjects: ['two keys', 'a tin of green wax'], physicalActions: ['Moss presses a key into the wax'], shotIdeas: ['Close-up: Hands pressing a key into wax', 'A 180-degree turn around the safe, on a 35mm lens'], mustAvoid: ['electric light'] },
        continuity: { carriesOut: ['the wax keys'], opens: [{ id: 'Q1', question: 'Will the copied keys fit?' }], timeJump: 'NONE' },
      }),
      sequence({
        title: 'Lead Shot, Please: The Night Train', candidateKeys: ['S02'], claimKeys: ['C001', 'C004', 'C005', 'C006'],
        openingHook: 'Two passengers carry bags that are far too heavy.', question: 'Can they change the gold for lead before the coast?', conflict: 'The boxes must weigh the same, and the train does not wait.', reveal: 'At Boulogne one box is 40 pounds too light.', endingBeat: 'A clerk looks at the scale, then at the seal.', transition: 'Somebody has to be guilty, and nobody is.',
        beats: [
          beat('STAKES', 'DOCUMENTED', 'Three boxes with 200 pounds of gold go into the van of the night mail.', ['C001'], []),
          beat('ESCALATION', 'DOCUMENTED', 'Tilley lets the men into his van.', ['C004'], ['R4', 'R1']),
          beat('TURN', 'DOCUMENTED', 'They take the gold and leave lead shot in its place.', ['C005'], ['R1', 'R4']),
          beat('REVEAL', 'DOCUMENTED', 'In Boulogne a box comes up 40 pounds light.', ['C006'], []),
        ],
        setting: { location: documented('Guard\'s van of the night mail'), date: documented('15 May 1855'), timeOfDay: documented('Night') },
        visual: { environment: 'A rocking van, one lantern.', keyObjects: ['three iron-bound boxes', 'bags of lead shot'], mustShow: [{ detail: 'the lead shot in the open box', claimKeys: ['C005'] }] },
        continuity: { carriesIn: ['the wax keys'], carriesOut: ['the light box'], resolves: ['Q1'] },
      }),
      sequence({
        title: 'The Woman Nobody Paid', candidateKeys: ['S03'], claimKeys: ['C007', 'C008', 'C009'],
        openingHook: 'The perfect crime of the 1850s ends over one unpaid promise.', question: 'Who tells, and why?', conflict: 'Carrick keeps money that is not his.', reveal: 'Moss tells the police everything.', endingBeat: 'Three men stand up to hear the verdict.', transition: '',
        beats: [
          beat('STAKES', 'UNCERTAIN', 'Slade, it is believed, sells the gold in small lots.', ['C007'], ['R5']),
          beat('TURN', 'DOCUMENTED', 'In prison, Moss hears that Kate Dunn has not been paid.', ['C008'], ['R1']),
          beat('REVEAL', 'DOCUMENTED', 'He tells the police everything.', ['C008'], ['R1']),
          beat('CONSEQUENCE', 'DOCUMENTED', 'In January 1857 the jury finds Carrick, Harker and Tilley guilty.', ['C009'], ['R2', 'R3', 'R4']),
        ],
        presentation: [told('C007', 'HEDGE', 'It was believed at the time; say probably, for nobody was convicted of it.')],
        setting: { location: imagined('Various'), date: documented('1856-57'), timeOfDay: imagined('Unspecified') },
        continuity: { carriesIn: ['the light box'], resolves: ['Q0'] },
      }),
    ],
  }),
  honest: [
    ['a real person by his rank', says(2, 2, 'Then Sergeant Tilley lets the men into his van.')],
    ['a real person as Miss', says(3, 2, 'In prison, Moss hears that Miss Dunn has not been paid.')],
    ['a real person as Mrs.', says(3, 2, 'In prison, Moss hears that Mrs. Dunn has not been paid.')],
    ['a real person as Mr.', says(1, 1, 'Mr. Harker hands Mr. Moss the keys, and Moss presses them into wax.')],
    ['a sentence that opens on an ordinary word', says(2, 3, 'Nothing looks wrong. Time runs out.')],
    ['a heading that gives a noun a verb', headed(3, 'Luck Runs Out', 'Luck is over: Carrick keeps the money.')],
  ],
  lies: [
    ['a sixth man in a beat', 'UNKNOWN_NAME', (o) => (o.sequences[1]!.beats[1]!.description = 'Tilley and his friend Dawson let the men into the van.')],
    ['the same man in a Title Case heading and in a beat', 'UNKNOWN_NAME', (o) => { o.sequences[1]!.title = 'Percival Dawson Takes the Train'; o.sequences[1]!.beats[1]!.description = 'Tilley lets Dawson into the van.'; }],
    ['a sixth man called Mr.', 'UNKNOWN_NAME', says(2, 2, 'Tilley lets Mr. Dawson into his van.')],
    ['a sixth man with a rank', 'UNKNOWN_NAME', says(2, 2, 'Then Sergeant Fakerson lets the men into his van.')],
    ['an invented village', 'UNKNOWN_NAME', says(2, 3, 'They take the gold and leave the train at St. Fakerton.')],
    ['more gold than there was', 'UNSUPPORTED_FIGURE', (o) => (o.sequences[1]!.beats[0]!.description = 'Three boxes with 300 pounds of gold go into the van.')],
    ['a wrong decade', 'UNSUPPORTED_FIGURE', (o) => (o.sequences[2]!.openingHook = 'The perfect crime of the 1870s ends over one unpaid promise.')],
    ['a wrong year in the setting', 'UNSUPPORTED_FIGURE', (o) => (o.sequences[1]!.setting.date = documented('15 May 1862'))],
    ['a real person nobody recorded', 'UNGROUNDED_PERSON', (o) => { o.cast.push(person('R9', 'Colonel Percival Dawson', ['C004'])); }],
    ['a claim that does not exist', 'UNKNOWN_CLAIM', (o) => o.sequences[1]!.beats[1]!.claimKeys.push('C099')],
  ],
};

// ── An unsolved case with no named culprit ───────────────────────────────────

const jewels: Case = {
  name: 'an unsolved case with no named culprit',
  evidence: dossier('jewels', 'A star and a badge vanish from a locked strongroom and nobody is ever charged (invented test case).', [
    ['C001', 'ESTABLISHED', 'On 6 July 1907 the jewels of the Order of the Heron were found missing from the strongroom of Dorvik Castle.', 'on opening the safe the case was found to be empty'],
    ['C002', 'ESTABLISHED', 'The safe had been opened with a key, and no lock was damaged.', 'the lock had not been tampered with'],
    ['C003', 'ESTABLISHED', 'Arvid Holm, the keeper of the jewels, held the only two keys to the safe.', 'Mr Holm held both keys'],
    ['C004', 'DISPUTED', 'A cleaner found the strongroom door standing open three days before.', 'Mrs Lund states that the door stood open on the Wednesday morning'],
    ['C005', 'ESTABLISHED', 'Four days later the King was to visit the castle and wear the star.', 'His Majesty was to wear the star on the tenth'],
    ['C006', 'ESTABLISHED', 'The inquiry blamed Holm for carelessness and named no thief.', 'the commission does not name any person as the thief'],
    ['C007', 'MYTH', 'The King had the jewels sold in secret to pay his debts.', 'it is whispered that the King himself'],
    ['C008', 'ESTABLISHED', 'The jewels have never been found.', 'no trace has been discovered'],
    ['C009', 'UNVERIFIED', 'A dealer in Hamburg was offered the star in 1912.', 'a letter mentions an offer in Hamburg', 'SUPPORTING'],
  ], [{ name: 'Arvid Holm', role: 'Keeper of the jewels', claimKeys: ['C003', 'C006'] }]),
  units: [
    unit('S01', 'The empty case', ['C001', 'C002', 'C003', 'C005'], ['Arvid Holm']),
    unit('S02', 'The open door', ['C004', 'C006'], ['Arvid Holm']),
    unit('S03', 'The whisper about the King', ['C007', 'C008', 'C009'], []),
  ],
  plan: () => plan({
    logline: 'A safe is opened with its own key, a royal star is gone, and nobody is ever charged.',
    centralQuestion: 'Who opened a safe that nobody broke?',
    thesis: 'A locked door proves only that somebody has a key.',
    resolution: 'Nobody knows, and the story says so.',
    cast: [person('R1', 'Arvid Holm', ['C003', 'C006']), person('R2', 'The cleaner', ['C004'], 'REAL_ROLE'), person('R3', 'The commission of inquiry', ['C006'], 'REAL_GROUP')],
    sequences: [
      sequence({
        title: 'The Case Is There, the Star Is Not', candidateKeys: ['S01'], claimKeys: ['C001', 'C002', 'C003', 'C005'],
        openingHook: 'The King arrives in 4 days, and his star is gone.', question: 'Where is the star?', conflict: 'Holm has both keys, and both keys are in his pocket.', reveal: 'Nobody broke the lock.', endingBeat: 'Holm turns his key in a perfect lock.', transition: 'Then somebody remembers the door.',
        beats: [
          beat('COLD_OPEN', 'DOCUMENTED', 'The safe swings open, and the case inside is empty.', ['C001'], ['R1']),
          beat('STAKES', 'DOCUMENTED', 'In 4 days the King comes to wear the star.', ['C005']),
          beat('REVEAL', 'DOCUMENTED', 'The lock is whole: somebody used a key.', ['C002', 'C003'], ['R1']),
        ],
        setting: { location: documented('Strongroom of Dorvik Castle'), date: documented('6 July 1907'), timeOfDay: imagined('Morning') },
        visual: { environment: 'A stone room with one lamp.', visualMetaphor: 'An empty cushion the shape of a star.', shotIdeas: ['Wide shot – Shadows on the empty case'] },
        continuity: { carriesOut: ['the empty case'], opens: [{ id: 'Q1', question: 'Who had a key?' }], timeJump: 'NONE' },
      }),
      sequence({
        title: 'Three Days Too Early', candidateKeys: ['S02'], claimKeys: ['C004', 'C006'],
        openingHook: 'A cleaner says she saw it coming.', question: 'Was the door open before?', conflict: 'She says it stood open. The office says it did not.', reveal: 'The inquiry finds carelessness, and no thief.', endingBeat: 'The report closes. The thief has no name in it.', transition: 'Where there is no name, there is a rumour.',
        beats: [
          beat('INVESTIGATION', 'UNCERTAIN', 'The cleaner says that the strongroom door stands open that Wednesday; others deny it.', ['C004'], ['R2']),
          beat('CONFLICT', 'DOCUMENTED', 'The commission blames Holm for being careless.', ['C006'], ['R1', 'R3']),
          beat('REVEAL', 'DOCUMENTED', 'It names no thief.', ['C006'], ['R3']),
        ],
        presentation: [told('C004', 'PRESENT_AS_DISPUTED', 'She says so and the office denies it: give both.')],
        setting: { location: imagined('Long corridor of the castle'), date: imagined('Summer 1907'), timeOfDay: imagined('Dawn') },
        continuity: { carriesIn: ['the empty case'], carriesOut: ['the report'], resolves: ['Q1'] },
      }),
      sequence({
        title: 'Did the King Do It?', candidateKeys: ['S03'], claimKeys: ['C007', 'C008', 'C009'],
        openingHook: 'The best rumour has a crown on.', question: 'Did the King steal from himself?', conflict: 'It is a wonderful story with nothing under it.', reveal: 'There is no evidence for it at all.', endingBeat: 'The empty cushion, still empty.', transition: '',
        beats: [
          beat('INVESTIGATION', 'UNCERTAIN', 'People whisper that the King sells the jewels to pay his debts; the record has nothing of the kind.', ['C007'], ['R3']),
          beat('ESCALATION', 'UNCERTAIN', 'A letter mentions a star on offer in Hamburg in 1912, and nobody can confirm it.', ['C009']),
          beat('CONSEQUENCE', 'DOCUMENTED', 'The jewels are never found.', ['C008']),
        ],
        presentation: [told('C007', 'INVESTIGATE_AS_MYTH', 'Tell the rumour, then say that nothing supports it.'), told('C009', 'PRESENT_AS_UNCONFIRMED', 'One letter says so, and nobody could confirm it.')],
        setting: { location: imagined('Several'), date: imagined('Present day'), timeOfDay: imagined('Golden hour') },
        continuity: { carriesIn: ['the report'], resolves: ['Q0'] },
      }),
    ],
  }),
  honest: [
    ['a heading that gives a noun a verb', headed(2, 'Suspicion Takes Over', 'Suspicion falls on Holm.')],
    ['the keeper as Mr.', says(2, 2, 'The commission blames Mr. Holm for being careless.')],
  ],
  lies: [
    ['a culprit the record does not have', 'UNKNOWN_NAME', (o) => (o.sequences[1]!.beats[2]!.description = 'It names no thief, but everybody knows that Lorentz has the star.')],
    ['a rumour told as fact', 'MYTH_NOT_INVESTIGATED', (o) => (o.sequences[2]!.beats[0]!.basis = 'DOCUMENTED')],
    ['a quotation nobody said', 'UNVERIFIED_QUOTATION', (o) => (o.sequences[1]!.reveal = 'Holm says "I never lost those keys".')],
    ['a year nobody recorded', 'UNSUPPORTED_FIGURE', (o) => (o.sequences[2]!.beats[1]!.description = 'A letter mentions a star on offer in Hamburg in 1921.')],
    ['a beat with nothing behind it', 'BEAT_WITHOUT_EVIDENCE', (o) => (o.sequences[1]!.beats[1]!.claimKeys = [])],
  ],
};

// ── A modern theft with living people ────────────────────────────────────────

const bridge: Case = {
  name: 'a modern theft with living people',
  evidence: dossier('bridge', 'Men with forged papers take a footbridge away in one day (invented test case).', [
    ['C001', 'ESTABLISHED', 'On 9 October 2014 six men took a twelve-ton footbridge from the village of Dolna Reka.', 'six men dismantled and removed the footbridge, some twelve tons of steel'],
    ['C002', 'ESTABLISHED', 'They showed the villagers papers with the stamp of the railway, and the papers were forged.', 'the papers bore a forged stamp'],
    ['C003', 'ESTABLISHED', 'Petra Novak, who lives beside the bridge, brought the men coffee.', 'I even brought them coffee'],
    ['C004', 'ESTABLISHED', 'Mayor Li Bo called the railway the next morning and learned that it had sent nobody.', 'the railway told Mayor Li Bo that it had ordered no work'],
    ['C005', 'ESTABLISHED', 'In 2016 a court convicted two of the men; the other four were not identified.', 'two defendants were convicted; four persons remain unidentified'],
    ['C006', 'PROBABLE', 'The steel was sold as scrap for about 5,000 euros.', 'the steel is thought to have fetched some 5,000 euros'],
  ], [{ name: 'Petra Novak', role: 'Neighbour', claimKeys: ['C003'] }, { name: 'Li Bo', role: 'Mayor', claimKeys: ['C004'] }]),
  units: [
    unit('S01', 'Coffee for the thieves', ['C001', 'C002', 'C003'], ['Petra Novak']),
    unit('S02', 'The call to the railway', ['C004'], ['Li Bo']),
    unit('S03', 'Two of six', ['C005', 'C006'], []),
  ],
  plan: () => plan({
    logline: 'Six men in helmets take a bridge apart in daylight, and the village brings them coffee.',
    centralQuestion: 'How do you steal a 12-ton bridge while everybody watches?',
    thesis: 'A stamp and a helmet open more doors than a crowbar.',
    resolution: 'Two men are convicted, four are never found, and the bridge is scrap.',
    cast: [person('R1', 'Petra Novak', ['C003']), person('R2', 'Mayor Li Bo', ['C004']), person('R3', 'The six men', ['C001', 'C002'], 'REAL_GROUP')],
    sequences: [
      sequence({
        title: 'Coffee, Cake and a Crane', candidateKeys: ['S01'], claimKeys: ['C001', 'C002', 'C003'],
        openingHook: 'A neighbour carries a tray of coffee to the men who are stealing her bridge.', question: 'Why does nobody stop them?', conflict: 'It looks like work, so nobody asks twice.', reveal: 'The papers are forged.', endingBeat: 'Six empty cups, and no bridge.', transition: 'The next morning somebody makes a call.',
        beats: [
          beat('COLD_OPEN', 'DOCUMENTED', 'Petra Novak brings the men coffee.', ['C003'], ['R1', 'R3'], [{ speakerId: 'R1', text: 'I even brought them coffee', kind: 'RECORDED_QUOTE', claimKey: 'C003' }]),
          beat('ESCALATION', 'DOCUMENTED', 'They show papers with a railway stamp.', ['C002'], ['R3']),
          beat('TURN', 'DOCUMENTED', 'Twelve tons of footbridge leave the village.', ['C001'], ['R3']),
        ],
        setting: { location: documented('Dolna Reka, beside the footbridge'), date: documented('9 October 2014'), timeOfDay: imagined('Afternoon') },
        visual: { environment: 'A stream, a path, a gap.', keyObjects: ['helmets', 'a stamped sheet of paper'], shotIdeas: ['Tracking shot: Steel beams on a truck, 24 fps'] },
        continuity: { carriesOut: ['the forged papers'], timeJump: 'NONE' },
      }),
      sequence({
        title: 'Nobody Sent Anybody', candidateKeys: ['S02'], claimKeys: ['C004'],
        openingHook: 'The Mayor picks up the phone to say thank you.', question: 'Whose men were they?', conflict: 'The railway has never heard of them.', reveal: 'No work was ever ordered.', endingBeat: 'Li Bo puts the phone down very slowly.', transition: 'The police look for six men and a bridge.',
        beats: [
          beat('STAKES', 'DOCUMENTED', 'Li Bo calls the railway.', ['C004'], ['R2']),
          beat('REVEAL', 'DOCUMENTED', 'The railway has sent nobody.', ['C004'], ['R2']),
        ],
        setting: { location: imagined('Office of the mayor'), date: documented('October 2014'), timeOfDay: documented('Morning') },
        continuity: { carriesIn: ['the forged papers'], carriesOut: ['the forged papers'] },
        estimatedDurationSec: 70,
      }),
      sequence({
        title: 'Two Out of Six', candidateKeys: ['S03'], claimKeys: ['C005', 'C006'],
        openingHook: 'A court hears a case about a bridge that is not there.', question: 'Who took it?', conflict: 'Six men took it, and two stand in court.', reveal: 'Four are still unknown.', endingBeat: 'The path ends at the water.', transition: '',
        beats: [
          beat('REVEAL', 'DOCUMENTED', 'The court convicts two men in 2016.', ['C005'], ['R3']),
          beat('CONSEQUENCE', 'UNCERTAIN', 'The steel probably goes for scrap, for about 5,000 euros.', ['C006'], ['R3']),
        ],
        presentation: [told('C006', 'HEDGE', 'Probably about 5,000 euros; no receipt exists.')],
        setting: { location: imagined('A courtroom'), date: documented('2016'), timeOfDay: imagined('Daytime') },
        continuity: { carriesIn: ['the forged papers'], resolves: ['Q0'] },
        estimatedDurationSec: 80,
      }),
    ],
  }),
  honest: [
    ['a heading that gives a noun a verb', headed(2, 'Panic Runs Through the Village', 'Panic spreads: who?')],
    ['a sentence that opens on where', says(1, 1, 'There stands Petra Novak with coffee for the men.')],
  ],
  lies: [
    ['words nobody recorded, given to a living person', 'INVENTED_SPEECH_REAL_PERSON', (o) => o.sequences[1]!.beats[0]!.speech.push({ speakerId: 'R2', text: 'I knew it all along.', kind: 'INVENTED', claimKey: null })],
    ['a quotation the record does not have', 'UNVERIFIED_QUOTE', (o) => (o.sequences[0]!.beats[0]!.speech[0]!.text = 'I knew at once that they were thieves')],
    ['a living person named as a thief', 'UNKNOWN_NAME', (o) => (o.sequences[2]!.beats[0]!.description = 'The court convicts Marek Dvorsky in 2016.')],
    ['a two-letter name the record does not have', 'UNGROUNDED_PERSON', (o) => { o.cast.push(person('R9', 'Xu Bo', ['C005'])); }],
    ['a heavier bridge', 'UNSUPPORTED_FIGURE', (o) => (o.centralQuestion = 'How do you steal a 40-ton bridge while everybody watches?')],
  ],
};

const target = runtimeTarget({ targetMinutesMin: 4, targetMinutesMax: 7 });
const gate = (c: Case, o: ArchitectOutput) => {
  const built = buildArchitecture(ArchitectOutput.parse(o), c.evidence, c.units);
  const report = computeArchitectureReport({ content: built.content, evidence: c.evidence, units: c.units, findings: built.findings, issues: [], normalizations: built.notes, target, fictionDevices: 'forbidden', oneStory: true });
  return { built, report, open: report.checks.filter((x) => x.status !== 'PASS').map((x) => `${x.id} ${x.status}: ${x.detail}`) };
};

describe.each([gold, jewels, bridge])('a whole plan through the whole gate (KI-996): $name', (c) => {
  it('passes with no finding, no repair and no warning, and again after a reviewer sends it back', () => {
    const { built, report, open } = gate(c, c.plan());
    expect(built.findings).toEqual([]);
    // Claims linked where the plan left them out; nothing had to be mended.
    expect(built.notes.filter((n) => !/^Sequence \d: linked C\d{3} /.test(n))).toEqual([]);
    expect(open).toEqual([]);
    expect(report.passed).toBe(true);
    const again = gate(c, ArchitectOutput.parse(toArchitectOutput(built.content)));
    expect(again.built.findings).toEqual([]);
    expect(again.built.content).toEqual(built.content);
  });

  it('mends the slips of a hurried planner, says so, and passes', () => {
    const o = c.plan();
    const short = (k: string) => k.replace(/^C0+/, 'c');
    for (const s of o.sequences) {
      s.claimKeys = s.claimKeys.map(short);
      s.presentation = [];
      for (const b of s.beats) {
        if (b.basis === 'UNCERTAIN' && !b.claimKeys.some((k) => c.evidence.claim(k)?.verdict === 'MYTH')) b.basis = 'DOCUMENTED';
        b.claimKeys = b.claimKeys.map(short);
        b.castIds = b.castIds.map((id) => id.toLowerCase());
      }
    }
    const { built, report } = gate(c, o);
    expect(built.findings).toEqual([]);
    expect(report.passed).toBe(true);
    const right = gate(c, c.plan()).built.content;
    expect(built.content.sequences.map((s) => s.beats)).toEqual(right.sequences.map((s) => s.beats));
    for (const said of [/^Read the claim "c\d" as C00\d$/, /^Read the cast id "r1" as R1$/, /is now UNCERTAIN, not DOCUMENTED/, /has no instruction: the standard one/]) {
      expect(built.notes.some((n) => said.test(n)), String(said)).toBe(true);
    }
  });

  it.each(c.honest)('has nothing to say about %s', (_change, change) => {
    const o = c.plan();
    change(o);
    const { report, open } = gate(c, o);
    expect(open).toEqual([]);
    expect(report.passed).toBe(true);
  });

  it.each(c.lies)('refuses %s', (_lie, kind, change) => {
    const o = c.plan();
    change(o);
    const { built, report } = gate(c, o);
    expect([...new Set(built.findings.map((f) => f.kind))]).toContain(kind);
    expect(report.passed).toBe(false);
  });
});

describe('a setting the record does not give is not documented (KI-996)', () => {
  const settle = (field: 'location' | 'timeOfDay', value: string) => {
    const o = gold.plan();
    o.sequences[1]!.setting[field] = documented(value);
    const { built, report } = gate(gold, o);
    // Read back as a reviewer gets it, the plan says the same.
    const again = gate(gold, ArchitectOutput.parse(toArchitectOutput(built.content)));
    expect(again.built.content, value).toEqual(built.content);
    expect(report.passed, value).toBe(true);
    return { basis: built.content.sequences[1]!.setting[field].basis, findings: built.findings.map((f) => f.kind) };
  };

  it.each([
    'St. Fakerton church', "Mr. Dawson's office", 'Dr. Dawson’s surgery', 'The van. Lisbon at the coast',
    'A quiet quay. Lisbon',
  ])('the place %j warns and is a reconstruction', (value) => {
    expect(settle('location', value)).toEqual({ basis: 'RECONSTRUCTION', findings: ['UNKNOWN_NAME_UNSPOKEN'] });
  });

  const recorded = ['London Bridge', "Mr. Harker's office", "Tilley's van", 'Boulogne'];
  it.each(recorded)('the place %j is in the record', (value) => {
    const o = gold.plan();
    // The sequence cites the clerk's claim as well.
    o.sequences[1]!.claimKeys.push('C003');
    o.sequences[1]!.setting.location = documented(value);
    const { built } = gate(gold, o);
    expect(built.findings).toEqual([]);
    expect(built.content.sequences[1]!.setting.location.basis).toBe('DOCUMENTED');
  });

  const others = ['Broad daylight', 'Daytime', 'Golden hour', 'Lunchtime', 'Rush hour', 'Noon'];
  it.each(others)('the robbery is at night: %j is a reconstruction', (value) => {
    expect(settle('timeOfDay', value)).toEqual({ basis: 'RECONSTRUCTION', findings: [] });
  });

  it.each(['Night', 'The dead of night', 'At night'])('%j is in the record', (value) => {
    expect(settle('timeOfDay', value).basis).toBe('DOCUMENTED');
  });
});

describe('what the reviewer called wrong is no proof of it (KI-995)', () => {
  const remark = (question: string, claimKeys: string[], whyUnresolved = REVIEW_LEFT_OPEN) => ({
    question,
    whyUnresolved,
    whatWouldResolveIt: 'A person who looks at the sources',
    claimKeys,
  });
  /** A wrong sum, a wrong year and a wrong place, each named by a reviewer or by the research as not known. */
  const words = {
    'the reason in a claim\'s notes': withWords(gold.evidence, {
      notes: {
        C001: 'Reviewer: One page wrongly gives 1862 as the year and 300 pounds as the weight, taken at Fakerton; the quotation has 1855.',
      },
    }),
    'a remark nobody settled': withWords(gold.evidence, {
      open: [remark('The summary says that 300 pounds of gold left Fakerton in 1862. No source says so.', ['C001'])],
    }),
    'the same remark, and the summary it is about': withWords(gold.evidence, {
      summary: 'In 1862 five men take 300 pounds of gold from a night train at Fakerton.',
      open: [remark('The summary says that 300 pounds of gold left Fakerton in 1862. No source says so.', [])],
    }),
    'an open question of the research': withWords(gold.evidence, {
      open: [remark('Did 300 pounds of gold leave Fakerton in 1862?', ['C001'], 'The records are lost')],
    }),
    'a note that says what is not known': withWords(gold.evidence, {
      notes: { C001: 'No source says that 300 pounds left Fakerton in 1862.' },
    }),
  };
  const lies: [string, FindingKind, (o: ArchitectOutput) => void][] = [
    ['sum', 'UNSUPPORTED_FIGURE', says(2, 1, 'Three boxes with 300 pounds of gold go into the van.')],
    ['year', 'UNSUPPORTED_FIGURE', (o) => (o.sequences[1]!.setting.date = documented('15 May 1862'))],
    ['place', 'UNKNOWN_NAME', says(2, 3, 'They take the gold and leave the train at Fakerton.')],
  ];

  it.each(Object.entries(words))('%s: the plan with the wrong sum, year or place is refused', (_where, evidence) => {
    for (const [what, kind, change] of lies) {
      const o = gold.plan();
      change(o);
      const { built, report } = gate({ ...gold, evidence }, o);
      expect(built.findings.map((f) => f.kind), what).toContain(kind);
      expect(report.passed, what).toBe(false);
    }
    // The honest plan has nothing to answer for.
    expect(gate({ ...gold, evidence }, gold.plan()).open).toEqual([]);
  });
});

describe('a plan may round the sum of a claim (KI-996)', () => {
  const evidence = withWords(gold.evidence, { notes: { C001: 'The boxes weighed 224 pounds and were worth 294,307,500 francs.' } });
  const logged = (words: string) => {
    const o = gold.plan();
    o.logline = `Five men drive away with ${words}, and nobody notices until the gold is lead.`;
    const { built } = gate({ ...gold, evidence }, o);
    return built.findings.map((f) => `${f.kind}: ${/"([^"]*)"|figures? ([^,;]*)/.exec(f.detail)?.[0] ?? f.detail}`);
  };

  it('in the logline, as the approved hook says it', () => {
    for (const words of ['300 million francs', 'almost 300 million francs', 'more than 220 pounds of gold']) {
      expect(logged(words), words).toEqual([]);
    }
  });

  it('never to a wrong sum or the wrong side of it', () => {
    for (const words of ['more than 300 million francs', '400 million francs', 'nearly 220 pounds of gold']) {
      expect(logged(words).join(), words).toContain('UNSUPPORTED_FIGURE');
    }
  });
});
