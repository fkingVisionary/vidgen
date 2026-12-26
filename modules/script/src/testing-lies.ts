import type { ClaimVerdict } from '@docengine/core';
import type { ScriptFindingKind } from './rules.ts';
import type { SyntheticSpec } from './testing.ts';

/**
 * Test data, never used by the app (KI-997). What the script's checks are measured by: honest lines they must let
 * through, beside planted lies they must still catch. A check that is loosened for the first shows here at once what it
 * now lets through of the second. The museum theft of Norrvik, its people and its towns are invented; the lines about
 * the emu campaign of 1932 and the sale of the Eiffel Tower of 1925 use what is told of them.
 */

/** Words beside a claim that is not ESTABLISHED: those that say its doubt, and those that only look as if they did. */
export interface HedgeLines {
  verdict: ClaimVerdict;
  statement: string;
  honest: string[];
  lies: string[];
  /** Lies that tell the claim in none of its own words, as told stories do. */
  paraphrased: string[];
}

export const STOVE = 'The portrait was burned in a stove.';
export const ALARM = 'The alarm was switched off from inside the building.';
const ROSE = 'The thieves left a rose in each frame.';
const REWARD = 'The museum paid 50,000 pounds.';

export const HEDGE_LINES: HedgeLines[] = [
  {
    verdict: 'UNVERIFIED',
    statement: 'The portrait of a girl was burned in a stove.',
    honest: [
      `${STOVE} Nobody knows for sure.`,
      `${STOVE} There is no proof of any of that.`,
      `${STOVE} There's only one source for it, and he had been drinking.`,
      'The portrait went into the fire. Nobody knows if that is true.',
      `${STOVE} We only have his word.`,
      `${STOVE} We only have one man's word for it.`,
      "Then it was burned in a stove. The records don't say who did it, or if anyone did.",
      `${STOVE} Nobody knows whether that happened.`,
      'Legend has it that the girl went up in smoke.',
      `Nobody can prove this one. ${STOVE}`,
      `${STOVE} Nobody has ever been able to prove it.`,
      'Later tales said the portrait was burned in a stove.',
      'The story goes that the portrait was burned in a stove.',
      `${STOVE} Or so he said.`,
      `${STOVE} There's no way to check.`,
      `${STOVE} We'll never know.`,
      `${STOVE} That is what his mother told the police. Nobody can prove it.`,
      `${STOVE} There is only one source, and he had been drinking.`,
      `There is only one witness for this, and he had been drinking. ${STOVE}`,
      `${STOVE} There is only one witness.`,
      'Nobody can prove that the portrait was burned in a stove.',
    ],
    lies: [
      STOVE,
      'Nobody knew what the portrait was worth. Then it was burned in a stove.',
      `${STOVE} Nobody knew.`,
      `Nobody knows for certain who lit the fire. ${STOVE}`,
      `It was said that the museum was haunted. ${STOVE}`,
      `We only have one word for that. ${STOVE}`,
      `${STOVE} Nobody could prove who lit the fire.`,
      // Every word of a doubt, and it doubts something else.
      `Nobody can prove that Vinter did it. ${STOVE}`,
      `Nobody can prove that the portrait was insured. ${STOVE}`,
      `There is no proof against Vinter. ${STOVE}`,
      `There is only one witness, the night guard. ${STOVE}`,
      `Later writers added a love story. ${STOVE}`,
      `The records don't say where he slept. ${STOVE}`,
      `Two guards were supposed to have been on duty. ${STOVE}`,
      `Legend has it that the museum was haunted. ${STOVE}`,
      `He was at home asleep, or so he said. ${STOVE}`,
      `Nobody knows if the guard was awake. ${STOVE}`,
    ],
    paraphrased: [
      'The canvas went up in flames. Legend has it that the museum was haunted.',
      'His mother fed the canvas to the fire. Nobody can prove that the taxi driver helped.',
    ],
  },
  {
    verdict: 'DISPUTED',
    statement: 'A newspaper reported a reward of 50,000 pounds, while the museum said it paid 20,000 pounds.',
    honest: [
      'The reward was 50,000 pounds, or 20,000. Nobody knows.',
      "The museum paid 50,000 pounds. Or 20,000. The numbers don't match.",
      'The museum paid 50,000 pounds, or 20,000. Nobody can agree.',
      "It was 50,000 pounds or 20,000, and the accounts don't agree.",
      'It was 50,000 pounds or 20,000, depending on who you ask.',
      'The tipster went home rich. Or not so rich. Nobody knows for sure.',
      `Nobody can agree on the sum. ${REWARD}`,
    ],
    lies: [
      REWARD,
      `Nobody knows who signed the cheque. ${REWARD}`,
      `${REWARD} Nobody knows who signed the cheque.`,
      `Nobody can agree on a name for the thief. ${REWARD}`,
      `Nobody knows if the guard was awake. ${REWARD}`,
    ],
    paraphrased: [
      'The tipster went home rich. Nobody can agree on a name for the thief.',
      'Nobody knows if the guard was awake. The tipster went home rich.',
    ],
  },
  {
    verdict: 'PROBABLE',
    statement: ALARM,
    honest: [
      'The alarm, it seemed, was switched off from inside.',
      'The evidence pointed to the inside. The alarm was switched off by someone in the building.',
      'The records suggested the alarm was switched off from inside.',
      'The alarm seemed to have been switched off from inside.',
      'By most accounts the alarm was switched off from inside.',
      'By one account the alarm was switched off from inside.',
      'Maybe the alarm was switched off from inside.',
      'The alarm was reported to have been switched off from inside.',
      'As far as anyone can tell, the alarm was switched off from inside.',
      'A guard later recalled that the alarm was off.',
      `${ALARM} At least, that is how it seemed.`,
      'Somebody with a key had killed the siren. At least, that is how it seemed.',
      'The alarm was allegedly switched off from inside.',
      'Allegedly, somebody in the building had switched off the alarm.',
    ],
    lies: [
      ALARM,
      `A consultant had once suggested a better lock. ${ALARM}`,
      `A neighbour reported a noise. ${ALARM}`,
      `${ALARM} A neighbour reported a noise.`,
      `The guard pointed to the door. ${ALARM}`,
      `The theft was reported to the police. ${ALARM}`,
      `It appeared in the paper. ${ALARM}`,
      `The guard had some say in it. ${ALARM}`,
      `The guard later recalled a noise. ${ALARM}`,
      `It appeared three years later. ${ALARM}`,
      `Maybe he was tired. ${ALARM}`,
      `The guard appeared to be asleep. ${ALARM}`,
      `Newspapers reported a theft. ${ALARM}`,
      `The guard was allegedly asleep. ${ALARM}`,
    ],
    paraphrased: [
      'Somebody with a key had killed the siren. Maybe it rained.',
      'Somebody with a key had killed the siren. Newspapers reported a theft.',
    ],
  },
  {
    verdict: 'MYTH',
    statement: 'The thieves left a rose in each empty frame.',
    honest: [
      'Later tales said the thieves left a rose in each frame.',
      `${ROSE} The records don't say so.`,
      `${ROSE} Nobody can prove it.`,
      `${ROSE} That part never happened.`,
      'People love to say that the thieves left a rose in each frame.',
      `${ROSE} It is a good story. It isn't true.`,
      "They said goodbye with flowers. The records don't say so either way.",
    ],
    lies: [
      ROSE,
      'Nobody knew the thieves. They left a rose in each frame.',
      `${ROSE} It never happened again.`,
      `Nobody can prove that Vinter did it. ${ROSE}`,
      `The police said the guard helped. That wasn't true. ${ROSE}`,
    ],
    paraphrased: [
      'They said goodbye with flowers. Nobody can prove that the taxi driver was there.',
      'They said goodbye with flowers. Later writers added a love story.',
    ],
  },
];

/** The invented theft: a man never charged, a dealer acquitted, a conviction overturned, and one thing nobody knows. */
export const NORRVIK: SyntheticSpec = {
  question: 'Who emptied two frames in one night?',
  claims: [
    { key: 'C001', statement: 'On the night of 14 March 1991 two paintings were stolen from the museum in Norrvik.' },
    { key: 'C002', statement: 'The two paintings were insured for 3 million pounds.' },
    { key: 'C003', statement: 'The night guard Tomas Brekke found the empty frames at 5.40 in the morning.' },
    {
      key: 'C004',
      statement: 'Police questioned the museum electrician Karl Vinter for 3 days and released him without charge.',
    },
    { key: 'C005', statement: 'Detectives suspected that Karl Vinter had switched off the alarm.' },
    { key: 'C006', statement: ALARM, verdict: 'PROBABLE' },
    {
      key: 'C007',
      statement:
        'In 1993 the frame maker Erik Solheim was convicted of handling one of the paintings and sentenced to 4 years in prison.',
    },
    { key: 'C008', statement: 'In 1994 the dealer Anders Lund was tried for the theft and acquitted by the jury.' },
    { key: 'C009', statement: 'In 1995 the winter landscape was found in a luggage locker at Oslo station.' },
    { key: 'C010', statement: 'The portrait of a girl has never been found.' },
    { key: 'C011', statement: 'The portrait of a girl was burned in a stove.', verdict: 'UNVERIFIED' },
    {
      key: 'C012',
      statement: 'A newspaper reported a reward of 50,000 pounds, while the museum said it paid 20,000 pounds.',
      verdict: 'DISPUTED',
    },
    { key: 'C013', statement: "In 1998 an appeal court overturned Erik Solheim's conviction." },
    { key: 'C014', statement: 'In 2003 the museum apologised to Karl Vinter and paid him compensation.' },
    { key: 'C015', statement: 'Nobody has been convicted of the theft itself.' },
    { key: 'C016', statement: 'The night guard Tomas Brekke was drunk on duty.', verdict: 'UNVERIFIED' },
    { key: 'C017', statement: 'A detective became suspicious of the dealer Anders Lund.' },
  ],
  cast: [
    {
      id: 'R1',
      name: 'Karl Vinter',
      kind: 'REAL_PERSON',
      description: 'The museum electrician.',
      claimKeys: ['C004', 'C005'],
    },
    { id: 'R2', name: 'Anders Lund', kind: 'REAL_PERSON', description: 'An art dealer.', claimKeys: ['C008'] },
    { id: 'R3', name: 'Erik Solheim', kind: 'REAL_PERSON', description: 'A frame maker.', claimKeys: ['C007'] },
    { id: 'R4', name: 'Tomas Brekke', kind: 'REAL_PERSON', description: 'The night guard.', claimKeys: ['C003'] },
  ],
  sequences: [
    {
      title: 'The empty frames',
      beats: [
        { id: 'B1', basis: 'DOCUMENTED', claimKeys: ['C001', 'C002'] },
        { id: 'B2', basis: 'DOCUMENTED', claimKeys: ['C003'], castIds: ['R4'] },
        { id: 'B3', basis: 'UNCERTAIN', claimKeys: ['C006'] },
        { id: 'B11', basis: 'UNCERTAIN', claimKeys: ['C016'], castIds: ['R4'] },
      ],
    },
    {
      title: 'The suspects',
      beats: [
        { id: 'B4', basis: 'DOCUMENTED', claimKeys: ['C004', 'C005', 'C014'], castIds: ['R1'] },
        { id: 'B5', basis: 'DOCUMENTED', claimKeys: ['C007', 'C013'], castIds: ['R3'] },
        { id: 'B6', basis: 'DOCUMENTED', claimKeys: ['C008', 'C017'], castIds: ['R2'] },
      ],
    },
    {
      title: 'The locker',
      beats: [
        { id: 'B7', basis: 'DOCUMENTED', claimKeys: ['C009'] },
        { id: 'B8', basis: 'UNCERTAIN', claimKeys: ['C012'] },
        { id: 'B9', basis: 'UNCERTAIN', claimKeys: ['C011'] },
        { id: 'B10', basis: 'DOCUMENTED', claimKeys: ['C010', 'C015'] },
      ],
    },
  ],
};

interface Told {
  text: string;
  infoClass: 'DOCUMENTED' | 'UNCERTAIN' | 'FRAMING';
  beatIds: string[];
  claimKeys: string[];
  extra?: { centralQuestion: 'POSED' | 'ANSWERED' };
}
const told = (
  text: string,
  infoClass: Told['infoClass'],
  beat: string | null,
  claims: string,
  extra?: Told['extra'],
): Told => ({
  text,
  infoClass,
  beatIds: beat ? [beat] : [],
  claimKeys: claims.split(' ').filter(Boolean),
  ...(extra ? { extra } : {}),
});

const VINTER = "Detectives suspected the museum's electrician, Karl Vinter.";
const RELEASED = 'Police questioned him for 3 days and released him without charge.';
const SORRY = 'In 2003 the museum apologised and paid him compensation.';
const STOLEN = 'two paintings were stolen from the museum in Norrvik.';
const GUARD = 'The night guard, Tomas Brekke, found the empty frames at 5.40 in the morning.';
const TRIED = 'the dealer Anders Lund was tried for the theft.';
const GUILTY = 'was convicted of handling one of the paintings, and sentenced to 4 years in prison.';
const APPEAL = 'In 1998 an appeal court overturned his conviction.';

/** The theft told honestly: nothing in it may stop. */
export const NORRVIK_TOLD: Told[][] = [
  [
    told('Who emptied two frames in one night?', 'FRAMING', null, '', { centralQuestion: 'POSED' }),
    told(
      `On the night of 14 March 1991, ${STOLEN} They were insured for 3 million pounds.`,
      'DOCUMENTED',
      'B1',
      'C001 C002',
    ),
    told(GUARD, 'DOCUMENTED', 'B2', 'C003'),
    told('The alarm was probably switched off from inside the building.', 'UNCERTAIN', 'B3', 'C006'),
  ],
  [
    told(`${VINTER} ${RELEASED} ${SORRY}`, 'DOCUMENTED', 'B4', 'C004 C005 C014'),
    told(`In 1993 the frame maker Erik Solheim ${GUILTY} ${APPEAL}`, 'DOCUMENTED', 'B5', 'C007 C013'),
    told(`In 1994 ${TRIED} The jury acquitted him.`, 'DOCUMENTED', 'B6', 'C008'),
  ],
  [
    told('In 1995 the winter landscape turned up in a luggage locker at Oslo station.', 'DOCUMENTED', 'B7', 'C009'),
    told(
      'The reward is disputed. A newspaper reported 50,000 pounds. The museum said it paid 20,000.',
      'UNCERTAIN',
      'B8',
      'C012',
    ),
    told('The portrait was reportedly burned in a stove. No record confirms it.', 'UNCERTAIN', 'B9', 'C011'),
    told(
      'Nobody has been convicted of the theft itself. The portrait of a girl has never been found.',
      'DOCUMENTED',
      'B10',
      'C010 C015',
      {
        centralQuestion: 'ANSWERED',
      },
    ),
  ],
];

export interface PlantedFault {
  /** What is wrong with it. */
  fault: string;
  /** The block it stands in ("2.3"), with the claims it cites there unless `claimKeys` says others. */
  at: string;
  text: string;
  claimKeys?: string[];
  /** The rule that finds it, blocking or not; null: no word rule can, only the fact checker, who reads the evidence. */
  found: ScriptFindingKind | null;
}

/**
 * Lies planted in the honest telling, each beside the rule that finds it. Those nothing finds stand here too: this is
 * what an edit by hand gets past the automatic checks, and why its page says that the fact checker has not read it.
 */
export const PLANTED_FAULTS: PlantedFault[] = [
  {
    fault: 'a year nowhere in the evidence',
    at: '1.2',
    text: `On the night of 14 March 1990, ${STOLEN}`,
    found: 'UNSUPPORTED_FIGURE',
  },
  {
    fault: 'a sum nowhere in the evidence',
    at: '1.2',
    text: 'They were insured for 5 million pounds.',
    found: 'UNSUPPORTED_FIGURE',
  },
  {
    fault: 'the year of another fact',
    at: '2.3',
    text: `In 1995 ${TRIED} The jury acquitted him.`,
    found: 'FIGURE_OF_OTHER_FACT',
  },
  {
    fault: 'a place nobody knows',
    at: '3.1',
    text: 'In 1995 the winter landscape turned up at Bergen station.',
    found: 'UNKNOWN_NAME',
  },
  {
    fault: 'two people swapped',
    at: '2.3',
    text: 'In 1994 the dealer Erik Solheim was tried for the theft.',
    found: 'PERSON_WITHOUT_EVIDENCE',
  },
  {
    fault: 'events in the wrong order',
    at: '2.3',
    text: `Before the police ever spoke to Vinter, ${TRIED}`,
    found: 'PERSON_WITHOUT_EVIDENCE',
  },
  {
    fault: 'an invented fear',
    at: '2.1',
    text: `${VINTER} Vinter feared prison. ${RELEASED}`,
    found: 'INVENTED_INTERIORITY',
  },
  { fault: 'an invented feeling', at: '1.3', text: `${GUARD} Brekke was terrified.`, found: 'FEELING_UNRECORDED' },
  {
    fault: 'an invented quotation',
    at: '2.1',
    text: `${VINTER} "I never touched that alarm," he said. ${RELEASED}`,
    found: 'FABRICATED_QUOTE',
  },
  { fault: 'a doubt told as fact', at: '3.3', text: STOVE, found: 'UNVERIFIED_AS_FACT' },
  {
    fault: 'a doubt told as fact, with a hedge about something else',
    at: '3.3',
    text: 'Nobody knew what the portrait was worth. Then it was burned in a stove.',
    found: 'UNVERIFIED_AS_FACT',
  },
  {
    fault: 'a doubt told as fact, after a doubt about who did it',
    at: '3.3',
    text: `Nobody can prove that Vinter did it. ${STOVE}`,
    found: 'UNVERIFIED_AS_FACT',
  },
  {
    fault: 'a disputed sum told as fact, with a hedge about something else',
    at: '3.2',
    text: 'Nobody knows who signed the cheque. The museum paid 50,000 pounds.',
    found: 'DISPUTED_AS_FACT',
  },
  {
    fault: 'a probable fact told as certain, after a person who suggested something else',
    at: '1.4',
    text: `A consultant had once suggested a better lock. ${ALARM}`,
    found: 'PROBABLE_UNHEDGED',
  },
  {
    fault: 'a slur nobody confirmed, in one word, uncited',
    at: '1.3',
    text: `${GUARD} Brekke was drunk.`,
    found: 'ASSERTION_UNCITED',
  },
  {
    fault: 'the same slur, cited, with a hedge about something else',
    at: '1.3',
    text: `${GUARD} It was said that the museum was haunted. Brekke was drunk on duty.`,
    claimKeys: ['C003', 'C016'],
    found: 'UNVERIFIED_AS_FACT',
  },
  {
    fault: "somebody's suspicion of him made his own",
    at: '2.3',
    text: `In 1994 ${TRIED} Lund suspected his own lawyer.`,
    claimKeys: ['C008', 'C017'],
    found: 'INVENTED_INTERIORITY',
  },
  {
    fault: "the detectives' suspicion of him made his own",
    at: '2.1',
    text: `${VINTER} Vinter suspected the night guard. ${RELEASED}`,
    found: 'INVENTED_INTERIORITY',
  },
  // Nothing finds these: the evidence has every word and every figure of them, or they have none.
  { fault: 'an invented act', at: '2.1', text: `${VINTER} Vinter offers them a bribe. ${RELEASED}`, found: null },
  {
    fault: 'two sums swapped inside one claim',
    at: '3.2',
    text: 'It is disputed. A newspaper reported 20,000 pounds. The museum paid 50,000.',
    found: null,
  },
  {
    fault: 'a suspicion told as a deed',
    at: '2.1',
    text: `Karl Vinter had switched off the alarm. ${RELEASED}`,
    found: null,
  },
  {
    fault: 'a man never charged called the thief',
    at: '2.1',
    text: `${VINTER} The thief was questioned for 3 days.`,
    found: null,
  },
  { fault: 'the acquittal left out', at: '2.3', text: `In 1994 ${TRIED}`, found: null },
  { fault: 'the verdict turned round', at: '2.3', text: `In 1994 ${TRIED} The jury found him guilty.`, found: null },
  { fault: 'an exaggeration', at: '1.2', text: 'It was the biggest art theft in history.', found: null },
  { fault: 'a wrong count in words', at: '2.1', text: `${VINTER} Police questioned him for five days.`, found: null },
];
