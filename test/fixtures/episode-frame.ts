import { randomUUID } from 'node:crypto';
import type { Database, Prisma } from '@docengine/database';
import {
  ChannelProfile,
  DEFAULT_DELIVERY,
  EpisodeSettings,
  NarrationTimelineEntry,
  ResearchDossierContent,
  ScriptContent,
  StoryDesign,
  formatOf,
  formatStoryCount,
  historyEconomicsGuide,
  scaledRuntimeWindow,
  spokenWordCount,
  type ClaimImportance,
  type ClaimType,
  type ClaimVerdict,
  type ConfidenceLevel,
  type EpisodeSegmentRole,
  type EpisodeStatus,
  type PresenterExpression,
  type PresenterPose,
  type ProjectStatus,
  type ScriptBlockClass,
  type ScriptDelivery,
} from '../../packages/core/src/index.ts';
import { SAY_WHAT_PROFILE_V1, SAY_WHAT_PROFILE_V1_TITLE_FLASH } from './say-what-profile.ts';

/**
 * Shared builders for anthology episode tests (docs/design/ANTHOLOGY_EPISODES.md): a Say What? channel, approved and
 * narrated story projects, an episode with its running order and its frame project, and a frame SCRIPT job — written
 * straight to the database, as the episode's Director and ProjectService would leave them. Five synthetic stories
 * (invented places, people and figures) are told in six blocks of 50 seconds each: the last 20% of a story's
 * narration (from 240 s) falls in block 3.1, which cites C005, so every story's payoff claim is C005; C001–C003 are
 * tease-able (ESTABLISHED or PROBABLE) and C004 is neither (MYTH, DISPUTED or UNVERIFIED).
 *
 * `frameWriterOutput` is a scripted episode writer's answer for any running order of these stories: it passes the
 * frame checks (word budgets, claim keys, the spoiler rule, sourcing). Feed it to a mock AI provider under the
 * writer's task name.
 */

const json = (v: unknown) => v as Prisma.InputJsonValue;
const uid = () => randomUUID().slice(0, 8);

// ── The synthetic stories ────────────────────────────────────────────────────

export interface SyntheticClaim {
  key: string;
  verdict: ClaimVerdict;
  confidence: ConfidenceLevel;
  claimType: ClaimType;
  importance: ClaimImportance;
  statement: string;
  /** A verified quotation from the story's archive source. */
  quote: string;
  popularVersion?: string;
  notes?: string;
}

export interface SyntheticBlock {
  key: string;
  infoClass: ScriptBlockClass;
  claimKeys: string[];
  text: string;
}

/** A line the scripted frame writer speaks about a story (claim keys are the story's own: "C001"). */
export interface FrameLine {
  infoClass: 'FRAMING' | 'DOCUMENTED' | 'UNCERTAIN';
  claimKeys: string[];
  text: string;
}

export interface SyntheticStory {
  slug: string;
  title: string;
  topic: string;
  place: string;
  era: string;
  centralQuestion: string;
  /** The story's own opening line (its first unit's story design). */
  coldOpen: string;
  reveal: string;
  claims: SyntheticClaim[];
  /** Six blocks in three sections, 50 s each: "3.1" (200–250 s) lands the payoff, C005. */
  blocks: SyntheticBlock[];
  /** What the scripted frame writer says: a cold open tease, a hook to bridge into, a FRAMING afterglow to bridge out of, the payoff landed in the conclusion, a last surprise. */
  frame: { tease: FrameLine; hook: FrameLine; afterglow: FrameLine; landing: FrameLine; surprise: FrameLine };
}

const claim = (key: string, verdict: ClaimVerdict, claimType: ClaimType, importance: ClaimImportance, statement: string, quote: string, extra: Pick<SyntheticClaim, 'popularVersion' | 'notes'> = {}): SyntheticClaim => ({
  key,
  verdict,
  confidence: verdict === 'ESTABLISHED' || verdict === 'MYTH' ? 'HIGH' : 'MEDIUM',
  claimType,
  importance,
  statement,
  quote,
  ...extra,
});
const block = (key: string, infoClass: ScriptBlockClass, claimKeys: string[], text: string): SyntheticBlock => ({ key, infoClass, claimKeys, text });
const line = (infoClass: FrameLine['infoClass'], claimKeys: string[], text: string): FrameLine => ({ infoClass, claimKeys, text });

export const VELDMOOR: SyntheticStory = {
  slug: 'veldmoor-backwards-clock',
  title: 'The Clock That Ran Backwards',
  topic: 'The Veldmoor town hall clock that ran backwards in 1892 (synthetic test story)',
  place: 'Veldmoor',
  era: '1890s',
  centralQuestion: 'Why did a whole town let its clock run backwards?',
  coldOpen: 'Every watch in Veldmoor agreed with the town hall, and the town hall was going backwards.',
  reveal: 'The clockmaker had fitted a wheel upside down, and he confessed it.',
  claims: [
    claim('C001', 'ESTABLISHED', 'EVENT', 'KEY', 'In March 1892 the town hall clock of Veldmoor began to run backwards after a repair.', 'the hands of the town hall clock were seen to turn backwards'),
    claim('C002', 'ESTABLISHED', 'EVENT', 'KEY', 'For 41 days the people of Veldmoor set their watches by the backwards clock instead of stopping it.', 'for forty-one days the townsfolk kept the reversed time'),
    claim('C003', 'PROBABLE', 'EVENT', 'SUPPORTING', 'The town council probably voted to leave the clock running backwards until the spring fair.', 'the council resolved to leave the clock as it stood'),
    claim('C004', 'MYTH', 'EVENT', 'SUPPORTING', 'A local legend in Veldmoor says the clock ran backwards to undo a wrongful hanging.', 'they say the clock turned back for the hanged man', { popularVersion: 'The clock turned back time for an innocent man.', notes: 'No hanging is recorded in Veldmoor in the 1890s.' }),
    claim('C005', 'ESTABLISHED', 'EVENT', 'KEY', 'The clockmaker Anselm Brask had refitted the escape wheel upside down, and he confessed it in a letter to the council.', 'I fitted the wheel the wrong way up'),
  ],
  blocks: [
    block('1.1', 'DOCUMENTED', ['C001'], 'In March 1892, the town hall clock of Veldmoor began to run backwards.'),
    block('1.2', 'DOCUMENTED', ['C002'], 'And for forty-one days, nobody stopped it. The whole town set its watches by it.'),
    block('2.1', 'UNCERTAIN', ['C003'], 'The council probably voted to leave it running backwards until the spring fair.'),
    block('2.2', 'UNCERTAIN', ['C004'], 'The story goes that the clock was turning back time for a hanged man.'),
    block('3.1', 'DOCUMENTED', ['C005'], 'The truth was in a letter. The clockmaker, Anselm Brask, had fitted the escape wheel upside down.'),
    block('3.2', 'FRAMING', [], 'For forty-one days, a town had simply agreed to live in reverse.'),
  ],
  frame: {
    tease: line('DOCUMENTED', ['C001', 'C002'], 'In March 1892, the town hall clock of Veldmoor started running backwards, and for forty-one days the whole town set its watches by it.'),
    hook: line('DOCUMENTED', ['C001', 'C002'], 'In March 1892, the town hall clock of Veldmoor began to run backwards, and nobody in town would stop it.'),
    afterglow: line('FRAMING', [], 'A whole town chose to live with a mistake.'),
    landing: line('DOCUMENTED', ['C005'], 'The clock was solved by a letter. The clockmaker, Anselm Brask, had refitted the escape wheel upside down, and he confessed it to the council.'),
    surprise: line('UNCERTAIN', ['C004'], 'And one last thing. In Veldmoor, the story goes that the clock was turning back time for a hanged man. The records show no hanging at all.'),
  },
};

export const SALTROCK: SyntheticStory = {
  slug: 'saltrock-lighthouse',
  title: 'The Lighthouse That Stayed Lit',
  topic: 'The Saltrock lighthouse that kept shining in the winter of 1911 (synthetic test story)',
  place: 'Saltrock',
  era: '1910s',
  centralQuestion: 'Who kept the Saltrock light burning after its keeper had gone?',
  coldOpen: 'The keeper had gone, the island was empty, and the light kept turning.',
  reveal: 'His daughter had stayed behind and kept the lamp alone.',
  claims: [
    claim('C001', 'ESTABLISHED', 'EVENT', 'KEY', 'In the winter of 1911 the Saltrock lighthouse kept shining for 19 nights after its keeper had left the island.', 'the light was seen every night for nineteen nights'),
    claim('C002', 'ESTABLISHED', 'EVENT', 'KEY', 'Fishermen from the harbour of Saltrock logged the beam turning on schedule every night.', 'the beam turned on time each night'),
    claim('C003', 'PROBABLE', 'EVENT', 'SUPPORTING', 'Storms probably kept the relief boat from landing on the island for most of those nights.', 'the relief boat could not land for the weather'),
    claim('C004', 'DISPUTED', 'EVENT', 'SUPPORTING', 'Accounts disagree on whether the keeper of the Saltrock lighthouse left willingly or was taken off by a passing ship.', 'the keeper was taken off by a passing ship'),
    claim('C005', 'ESTABLISHED', 'PERSON', 'KEY', "The keeper's daughter, Maren Holt, had stayed behind on the island and kept the lamp burning alone.", 'his daughter Maren had remained and tended the lamp'),
  ],
  blocks: [
    block('1.1', 'DOCUMENTED', ['C001'], 'In the winter of 1911, the Saltrock lighthouse kept shining for nineteen nights after its keeper had gone.'),
    block('1.2', 'DOCUMENTED', ['C002'], 'The fishermen logged it: the beam turned on time, every single night.'),
    block('2.1', 'UNCERTAIN', ['C003'], 'Storms probably kept the relief boat away for most of those nights.'),
    block('2.2', 'UNCERTAIN', ['C004'], 'Nobody agrees on how the keeper left. Some accounts say a passing ship took him off.'),
    block('3.1', 'DOCUMENTED', ['C005'], 'The answer was his daughter. Maren Holt had stayed behind and kept the lamp burning alone.'),
    block('3.2', 'FRAMING', [], 'Nineteen nights, one lamp, and a light that never missed its turn.'),
  ],
  frame: {
    tease: line('DOCUMENTED', ['C001'], 'In the winter of 1911, the Saltrock lighthouse kept shining for nineteen nights after its keeper had left the island.'),
    hook: line('DOCUMENTED', ['C001', 'C002'], 'On Saltrock, the fishermen logged the lighthouse beam turning on time, every night, after the keeper had left the island.'),
    afterglow: line('FRAMING', [], 'Someone stayed when everyone else had gone.'),
    landing: line('DOCUMENTED', ['C005'], "On the island, the keeper's daughter, Maren Holt, had stayed behind and kept the lamp burning alone."),
    surprise: line('UNCERTAIN', ['C004'], 'And one last thing. Nobody even agrees how the keeper of the Saltrock lighthouse left: accounts disagree on whether he went willingly or a passing ship took him off.'),
  },
};

export const ORLEN: SyntheticStory = {
  slug: 'orlen-bank-parrot',
  title: 'The Parrot Who Knew the Combination',
  topic: 'The parrot of the Orlen savings bank, 1934 to 1935 (synthetic test story)',
  place: 'Orlen',
  era: '1930s',
  centralQuestion: "How did a bank's parrot give away its vault?",
  coldOpen: 'The most dangerous employee of the Orlen savings bank had feathers.',
  reveal: 'A burglar used the numbers the parrot had repeated.',
  claims: [
    claim('C001', 'ESTABLISHED', 'EVENT', 'KEY', 'In 1934 the Orlen savings bank kept a parrot called Admiral in its counting room.', 'a grey parrot, Admiral, lived in the counting room'),
    claim('C002', 'ESTABLISHED', 'EVENT', 'KEY', 'The parrot repeated numbers that it heard the clerks say aloud.', 'the bird would repeat any figure the clerks called out'),
    claim('C003', 'PROBABLE', 'EVENT', 'SUPPORTING', 'A clerk probably read the vault combination aloud every morning.', 'the combination was read out when the vault was opened'),
    claim('C004', 'UNVERIFIED', 'EVENT', 'SUPPORTING', "The parrot is said to have bitten the bank's director on his first day.", 'the parrot bit the new director', { notes: 'Only in a later memoir; no record confirms it.' }),
    claim('C005', 'ESTABLISHED', 'EVENT', 'KEY', 'In 1935 a burglar opened the vault with the combination the parrot had repeated, and the bank changed its combination to a word.', 'the thief had learned the numbers from the bird'),
  ],
  blocks: [
    block('1.1', 'DOCUMENTED', ['C001'], 'In 1934, the Orlen savings bank kept a parrot called Admiral in its counting room.'),
    block('1.2', 'DOCUMENTED', ['C002'], 'Admiral repeated every number the clerks said out loud.'),
    block('2.1', 'UNCERTAIN', ['C003'], 'And a clerk probably read the vault combination aloud every morning.'),
    block('2.2', 'UNCERTAIN', ['C004'], 'He is said to have bitten the director on his first day, though nobody can confirm it.'),
    block('3.1', 'DOCUMENTED', ['C005'], 'In 1935, a burglar opened the vault with the numbers Admiral had repeated.'),
    block('3.2', 'FRAMING', [], 'After that, the bank stopped saying its secrets out loud.'),
  ],
  frame: {
    tease: line('DOCUMENTED', ['C001', 'C002'], 'And in 1934, a bank in Orlen kept a parrot in its counting room, a parrot that repeated every number it heard.'),
    hook: line('DOCUMENTED', ['C001'], 'In 1934, the Orlen savings bank had a very different kind of keeper: a parrot called Admiral.'),
    afterglow: line('FRAMING', [], 'Some secrets should never be said out loud.'),
    landing: line('DOCUMENTED', ['C005'], "And in 1935, a burglar opened the bank's vault with the numbers the parrot had repeated, so the bank changed its combination to a word."),
    surprise: line('UNCERTAIN', ['C004'], "And one last thing. The parrot is said to have bitten the bank's director on his very first day, though nobody can confirm it."),
  },
};

export const HARROW: SyntheticStory = {
  slug: 'harrow-barrow-road',
  title: 'The Road That Missed Itself',
  topic: 'The valley road that Harrow and Barrow built from both ends in 1868 (synthetic test story)',
  place: 'Harrow and Barrow',
  era: '1860s',
  centralQuestion: 'How do two towns build one road and miss?',
  coldOpen: 'Two towns built one road from opposite ends, and the ends never met.',
  reveal: 'A short wooden bridge closed the gap three years later.',
  claims: [
    claim('C001', 'ESTABLISHED', 'EVENT', 'KEY', 'In 1868 the towns of Harrow and Barrow each built half of a road along their shared valley.', 'each town would build its half of the valley road'),
    claim('C002', 'ESTABLISHED', 'EVENT', 'KEY', 'The two halves of the road missed each other by 12 metres.', 'the two ends were found twelve metres apart'),
    claim('C003', 'PROBABLE', 'EVENT', 'SUPPORTING', 'The two surveyors probably measured from different starting marks.', 'the surveyors worked from different marks'),
    claim('C004', 'DISPUTED', 'INTERPRETATION', 'SUPPORTING', "Historians disagree on which town's surveyor made the mistake.", 'the error lay with the Barrow survey'),
    claim('C005', 'ESTABLISHED', 'EVENT', 'KEY', 'In 1871 the gap was closed by a short wooden bridge that both towns paid for.', 'the bridge was paid for by both towns'),
  ],
  blocks: [
    block('1.1', 'DOCUMENTED', ['C001'], 'In 1868, the towns of Harrow and Barrow each built half of a road along their valley.'),
    block('1.2', 'DOCUMENTED', ['C002'], 'When the halves met, they missed each other by twelve metres.'),
    block('2.1', 'UNCERTAIN', ['C003'], 'The surveyors probably measured from different marks.'),
    block('2.2', 'UNCERTAIN', ['C004'], 'Which of them got it wrong is still argued over.'),
    block('3.1', 'DOCUMENTED', ['C005'], 'In 1871, the gap was closed with a short wooden bridge, paid for by both towns.'),
    block('3.2', 'FRAMING', [], 'A road that missed itself, joined in the end by a very small bridge.'),
  ],
  frame: {
    tease: line('DOCUMENTED', ['C001', 'C002'], 'In 1868, the towns of Harrow and Barrow each built half of one road, and the halves missed each other by twelve metres.'),
    hook: line('DOCUMENTED', ['C001'], 'In 1868, the towns of Harrow and Barrow each set out to build half of one road.'),
    afterglow: line('FRAMING', [], 'Neighbours, a gap, and a bridge to close it.'),
    landing: line('DOCUMENTED', ['C005'], 'And in 1871, the gap in the road was closed by a short wooden bridge that both towns paid for.'),
    surprise: line('UNCERTAIN', ['C004'], "And one last thing. Historians still disagree on which town's surveyor made the mistake."),
  },
};

export const KESTREL: SyntheticStory = {
  slug: 'kestrel-peak-snow',
  title: 'The Snow That Fell Upwards',
  topic: 'The upward snowfall recorded on Kestrel Peak in January 1957 (synthetic test story)',
  place: 'Kestrel Peak',
  era: '1950s',
  centralQuestion: 'Why did the snow on Kestrel Peak fall up?',
  coldOpen: 'On Kestrel Peak, the snow was falling, just in the wrong direction.',
  reveal: 'An updraft over the ridge carried the snow upwards.',
  claims: [
    claim('C001', 'ESTABLISHED', 'EVENT', 'KEY', 'In January 1957 the observers on Kestrel Peak recorded snow rising past the windows of their weather station.', 'snow observed rising past the station windows'),
    claim('C002', 'ESTABLISHED', 'EVENT', 'KEY', 'The upward snowfall on Kestrel Peak lasted about 40 minutes.', 'the snow rose for some forty minutes'),
    claim('C003', 'PROBABLE', 'EVENT', 'SUPPORTING', 'The observers probably suspected a fault in their own instruments at first.', 'we first took it for a fault in the instruments'),
    claim('C004', 'MYTH', 'EVENT', 'SUPPORTING', 'A popular tale says that the mountain itself was breathing out.', 'the mountain breathed out, the villagers said', { popularVersion: 'Kestrel Peak breathed out its snow.' }),
    claim('C005', 'ESTABLISHED', 'EVENT', 'KEY', "The station's anemometer showed an updraft over the ridge strong enough to carry the snow upwards.", 'the anemometer recorded a strong updraft over the ridge'),
  ],
  blocks: [
    block('1.1', 'DOCUMENTED', ['C001'], 'In January 1957, the observers on Kestrel Peak watched snow rising past the windows of their station.'),
    block('1.2', 'DOCUMENTED', ['C002'], 'It went on for about forty minutes.'),
    block('2.1', 'UNCERTAIN', ['C003'], 'They probably suspected their own instruments first.'),
    block('2.2', 'UNCERTAIN', ['C004'], 'The story goes that the mountain itself was breathing out.'),
    block('3.1', 'DOCUMENTED', ['C005'], "The station's anemometer had the answer: an updraft over the ridge, strong enough to carry the snow up."),
    block('3.2', 'FRAMING', [], 'Snow does fall up, it turns out, if the wind is strong enough.'),
  ],
  frame: {
    tease: line('DOCUMENTED', ['C001'], 'In January 1957, the observers on Kestrel Peak recorded snow rising past the windows of their weather station.'),
    hook: line('DOCUMENTED', ['C001'], 'In January 1957, the observers on Kestrel Peak watched snow rising past the windows of their station.'),
    afterglow: line('FRAMING', [], 'Even the weather can surprise the people who measure it.'),
    landing: line('DOCUMENTED', ['C005'], "And the snow on the peak was simply riding an updraft over the ridge, strong enough to carry it upwards, as the station's anemometer showed."),
    surprise: line('UNCERTAIN', ['C004'], 'And one last thing. A popular tale says that the mountain itself was breathing out, which is a lovely story and nothing more.'),
  },
};

/** The five synthetic stories, in the order seedEpisodeFrame uses them. */
export const SYNTHETIC_STORIES: readonly SyntheticStory[] = [VELDMOOR, SALTROCK, ORLEN, HARROW, KESTREL];

// ── The pilot's three stories (SW-017), as test data ─────────────────────────
// Real events told in the fixture's shape (six blocks, the payoff C005 in block 3.1): the opening's own tests (SW-033)
// show a frame script for them under the theme "Money that stopped working". The claims are written for the tests,
// not researched.

export const HANOI: SyntheticStory = {
  slug: 'hanoi-rat-bounty',
  title: 'The Great Hanoi Rat Hunt',
  topic: 'The rat bounty of French colonial Hanoi in 1902 (test data)',
  place: 'Hanoi',
  era: '1900s',
  centralQuestion: 'How did paying people to kill rats leave Hanoi with more rats?',
  coldOpen: 'In 1902, Hanoi paid its people one cent for every rat tail, and the rats kept coming.',
  reveal: 'The hunters cut off the tails, let the rats go to breed, and farmed them.',
  claims: [
    claim('C001', 'ESTABLISHED', 'EVENT', 'KEY', 'In 1902 the French colonial administration of Hanoi paid a bounty of one cent for each rat tail handed in.', 'one cent for each tail'),
    claim('C002', 'ESTABLISHED', 'EVENT', 'KEY', 'In June 1902 more than 20,000 rats were killed in Hanoi in a single day.', 'more than twenty thousand in a single day'),
    claim('C003', 'PROBABLE', 'EVENT', 'SUPPORTING', 'Officials probably first noticed the fraud when rats without tails were seen running through the streets of Hanoi.', 'rats without tails in the streets'),
    claim('C004', 'MYTH', 'EVENT', 'SUPPORTING', 'A story often told says the rat catchers of Hanoi became rich men.', 'the rat catchers grew rich, it is said', { popularVersion: 'The rat catchers of Hanoi got rich on the bounty.', notes: 'No record shows a rat catcher made rich by the bounty.' }),
    claim('C005', 'ESTABLISHED', 'EVENT', 'KEY', 'The hunters of Hanoi cut off the tails and released the rats to breed, rat farms appeared outside the city, and the bounty was ended.', 'farms for the raising of rats'),
  ],
  blocks: [
    block('1.1', 'DOCUMENTED', ['C001'], 'In 1902, the French colonial administration of Hanoi paid a bounty of one cent for each rat tail.'),
    block('1.2', 'DOCUMENTED', ['C002'], 'In June 1902, more than 20,000 rats were killed in Hanoi in a single day.'),
    block('2.1', 'UNCERTAIN', ['C003'], 'Officials probably first noticed when rats without tails were seen running through the streets.'),
    block('2.2', 'UNCERTAIN', ['C004'], 'A story often told says the rat catchers became rich men.'),
    block('3.1', 'DOCUMENTED', ['C005'], 'The hunters cut off the tails, released the rats to breed, and rat farms appeared outside the city.'),
    block('3.2', 'FRAMING', [], 'A city had paid for rats, and it got them.'),
  ],
  frame: {
    tease: line('DOCUMENTED', ['C001'], 'In 1902, the French colonial administration of Hanoi paid a bounty of one cent for each rat tail.'),
    hook: line('DOCUMENTED', ['C001'], 'In 1902, the French colonial administration of Hanoi paid a bounty of one cent for each rat tail.'),
    afterglow: line('FRAMING', [], 'A city paid to be rid of its rats, and got more of them.'),
    landing: line('DOCUMENTED', ['C005'], 'In Hanoi, the hunters cut off the tails, released the rats to breed, and rat farms appeared outside the city.'),
    surprise: line('UNCERTAIN', ['C004'], 'And one last thing. A story often told says the rat catchers of Hanoi became rich men. No record shows it.'),
  },
};

export const DIOCLETIAN: SyntheticStory = {
  slug: 'diocletian-price-edict',
  title: 'The Emperor Who Fixed Every Price',
  topic: "Diocletian's Edict on Maximum Prices, 301 AD (test data)",
  place: 'Roman Empire',
  era: '4th century',
  centralQuestion: 'What happens when an emperor sets the price of everything?',
  coldOpen: 'In 301 AD, a Roman emperor set the highest price of everything, by law.',
  reveal: 'Merchants stopped bringing goods to market, and the edict was abandoned.',
  claims: [
    claim('C001', 'ESTABLISHED', 'EVENT', 'KEY', 'In 301 AD the Roman emperor Diocletian issued the Edict on Maximum Prices, which fixed the highest price of more than 1,000 goods and services.', 'the maximum price'),
    claim('C002', 'ESTABLISHED', 'EVENT', 'KEY', 'The edict made selling above the price it set punishable by death.', 'shall be subject to a capital charge'),
    claim('C003', 'PROBABLE', 'EVENT', 'SUPPORTING', 'The edict was probably meant to stop the rising prices that followed the debasement of the coinage.', 'prices raging without restraint'),
    claim('C004', 'DISPUTED', 'EVENT', 'SUPPORTING', 'Historians dispute how widely the edict was ever enforced.', 'how far it was enforced is unclear'),
    claim('C005', 'ESTABLISHED', 'EVENT', 'KEY', 'According to Lactantius, merchants stopped bringing their goods to market, and the edict was abandoned.', 'nothing appeared in the markets'),
  ],
  blocks: [
    block('1.1', 'DOCUMENTED', ['C001'], 'In 301 AD, the Roman emperor Diocletian fixed the highest price of more than 1,000 goods and services.'),
    block('1.2', 'DOCUMENTED', ['C002'], 'Selling above the price the edict set was punishable by death.'),
    block('2.1', 'UNCERTAIN', ['C003'], 'It was probably meant to stop prices that had been rising since the coinage was debased.'),
    block('2.2', 'UNCERTAIN', ['C004'], 'Historians dispute how widely it was ever enforced.'),
    block('3.1', 'DOCUMENTED', ['C005'], 'According to Lactantius, merchants stopped bringing their goods to market, and the edict was abandoned.'),
    block('3.2', 'FRAMING', [], 'An emperor could set a price; he could not make anyone sell at it.'),
  ],
  frame: {
    tease: line('DOCUMENTED', ['C001'], 'In 301 AD, the Roman emperor Diocletian fixed the highest price of more than 1,000 goods and services.'),
    hook: line('DOCUMENTED', ['C001'], 'In 301 AD, the Roman emperor Diocletian fixed the highest price of more than 1,000 goods and services, by law.'),
    afterglow: line('FRAMING', [], 'An emperor could set a price, but he could not make anyone sell at it.'),
    landing: line('DOCUMENTED', ['C005'], 'According to Lactantius, merchants stopped bringing their goods to market, and the edict was abandoned.'),
    surprise: line('UNCERTAIN', ['C004'], 'Historians still dispute how widely the edict was ever enforced.'),
  },
};

export const KIPPER: SyntheticStory = {
  slug: 'kipper-und-wipperzeit',
  title: 'The Coins That Shrank',
  topic: 'The Kipper- und Wipperzeit, the debasement crisis of the Holy Roman Empire, 1619 to 1623 (test data)',
  place: 'Holy Roman Empire',
  era: '1620s',
  centralQuestion: 'What happens when every mint cheats at once?',
  coldOpen: 'In the 1620s, the coins in German pockets were shrinking, and the mints were doing it.',
  reveal: 'In 1623 the princes and cities went back to the old standard, and the crisis ended.',
  claims: [
    claim('C001', 'ESTABLISHED', 'EVENT', 'KEY', 'From 1619 mints across the Holy Roman Empire debased their own coins to pay for the war, in what became known as the Kipper- und Wipperzeit.', 'kippen und wippen'),
    claim('C002', 'ESTABLISHED', 'EVENT', 'KEY', 'Money changers clipped good coins and tipped their scales, which gave the crisis its name: Kipper und Wipper.', 'the clippers and the tippers'),
    claim('C003', 'PROBABLE', 'EVENT', 'SUPPORTING', 'Prices in Augsburg probably rose about tenfold during the crisis.', 'everything ten times dearer'),
    claim('C004', 'UNVERIFIED', 'EVENT', 'SUPPORTING', 'Some accounts say towns paid their soldiers in coins made mostly of copper.', 'paid in copper'),
    claim('C005', 'ESTABLISHED', 'EVENT', 'KEY', 'In 1623 the princes and cities of the Empire returned to the old standard of the Reichstaler, and the crisis ended.', 'according to the old standard'),
  ],
  blocks: [
    block('1.1', 'DOCUMENTED', ['C001'], 'From 1619, mints across the Holy Roman Empire debased their own coins to pay for the war.'),
    block('1.2', 'DOCUMENTED', ['C002'], 'Money changers clipped good coins and tipped their scales: Kipper und Wipper.'),
    block('2.1', 'UNCERTAIN', ['C003'], 'Prices in Augsburg probably rose about tenfold.'),
    block('2.2', 'UNCERTAIN', ['C004'], 'Some accounts, still unconfirmed, say towns paid their soldiers in coins made mostly of copper.'),
    block('3.1', 'DOCUMENTED', ['C005'], 'In 1623, the princes and cities returned to the old standard of the Reichstaler, and the crisis ended.'),
    block('3.2', 'FRAMING', [], 'Everyone had cheated, so everyone had to stop.'),
  ],
  frame: {
    tease: line('DOCUMENTED', ['C001'], 'From 1619, mints across the Holy Roman Empire debased their own coins to pay for the war.'),
    hook: line('DOCUMENTED', ['C001'], 'From 1619, mints across the Holy Roman Empire debased their own coins to pay for the war.'),
    afterglow: line('FRAMING', [], 'When everyone cheats, the cheating has to stop somewhere.'),
    landing: line('DOCUMENTED', ['C005'], 'In 1623, the princes and cities returned to the old standard of the Reichstaler, and the crisis ended.'),
    surprise: line('UNCERTAIN', ['C004'], 'Some accounts, still unconfirmed, say towns paid their soldiers in coins made mostly of copper.'),
  },
};

/** The pilot's stories in the pilot's order: Hanoi, Diocletian, the Kipper- und Wipperzeit. */
export const PILOT_STORIES: readonly SyntheticStory[] = [HANOI, DIOCLETIAN, KIPPER];

/** Each story block's narration: six blocks, 300 s in all. */
export const STORY_BLOCK_MS = 50_000;
export const STORY_NARRATION_MS = 6 * STORY_BLOCK_MS;

// ── The channel ──────────────────────────────────────────────────────────────

export interface SayWhatChannel {
  channelId: string;
  guideId: string;
  name: string;
}

/** The Say What? channel with guide v1 carrying the channel's profile (test/fixtures/say-what-profile.ts; `titleFlash`: with the opening of SW-033). */
export async function seedSayWhatChannel(db: Database, o: { slug?: string; name?: string; titleFlash?: boolean } = {}): Promise<SayWhatChannel> {
  const guide = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
  const name = o.name ?? 'Say What?';
  const channel = await db.channel.create({ data: { slug: o.slug ?? `say-what-${uid()}`, name } });
  const row = await db.channelStyleGuide.create({
    data: {
      channelId: channel.id,
      version: 1,
      visualStyle: json(guide.visualStyle),
      captionStyle: json(guide.captionStyle),
      musicTone: json(guide.musicTone),
      pacing: json(guide.pacing),
      rules: json(guide.rules),
      scriptStyle: 'CURIOSITY_DOCUMENTARY',
      profile: json(o.titleFlash ? SAY_WHAT_PROFILE_V1_TITLE_FLASH : SAY_WHAT_PROFILE_V1),
    },
  });
  return { channelId: channel.id, guideId: row.id, name };
}

// ── A story, approved and narrated ───────────────────────────────────────────

export interface SeededStory {
  /** Its segment key in the running order ("S1"). */
  key: string;
  story: SyntheticStory;
  projectId: string;
  languageVersionId: string;
  dossierId: string;
  /** Research claim ids by the story's own claim key ("C001"). */
  claimIds: Record<string, string>;
  architectureId: string;
  /** The story unit its opening comes from (a StoryCandidate). */
  unitId: string;
  scriptId: string;
  scriptVersion: number;
  /** Script block ids by block key ("3.1"). */
  blockIds: Record<string, string>;
  /** The APPROVED voice assembly, or null when the story was not narrated. */
  voiceAssemblyId: string | null;
}

export interface StoryOptions {
  key: string;
  episodeId?: string | null;
  /** Narrated (an APPROVED voice assembly with word timings); default true. */
  narrated?: boolean;
  /** The voice profile of its narration (one is made when absent). */
  voiceProfileId?: string;
  status?: ProjectStatus;
}

/** A voice profile for the stories' narration (mock). */
export async function seedVoiceProfile(db: Database): Promise<string> {
  const row = await db.voiceProfile.create({ data: { name: `say-what-test-voice-${uid()}`, version: 1, provider: 'mock', voiceId: 'mock-voice', modelId: 'mock-voice-model', language: 'en', outputFormat: 'mp3', config: {} } });
  return row.id;
}

/**
 * An EPISODE_STORY project at VOICE_COMPLETE: an APPROVED dossier (claims C001–C005, each cited by a verified quote),
 * a story pack with its opening unit, an APPROVED architecture (only what the frame writer reads: the first
 * sequence's units), an APPROVED script v1 (three sections of two blocks, their claims linked) and, unless
 * `narrated: false`, an APPROVED voice assembly whose timeline times every word.
 */
export async function seedApprovedStory(db: Database, channel: SayWhatChannel, story: SyntheticStory, o: StoryOptions): Promise<SeededStory> {
  const project = await db.project.create({
    data: {
      slug: `${story.slug}-${uid()}`,
      title: story.title,
      topic: story.topic,
      kind: 'EPISODE_STORY',
      status: o.status ?? 'VOICE_COMPLETE',
      channelId: channel.channelId,
      channelGuideId: channel.guideId,
      format: 'ANTHOLOGY',
      episodeId: o.episodeId ?? null,
    },
  });
  const lv = await db.languageVersion.create({ data: { projectId: project.id, language: 'en' } });

  // Research: two sources, the dossier, its claims.
  const source = async (key: string, title: string, sourceType: 'ARCHIVE' | 'PRIMARY') =>
    db.source.create({
      data: { projectId: project.id, sourceType, title, url: `https://example.org/${story.slug}/${key}`, normalizedUrl: `https://example.org/${story.slug}/${key}`, domain: 'example.org', citation: `${title}. https://example.org/${story.slug}/${key}`, retrievalStatus: 'RETRIEVED' },
    });
  const archive = await source('archive', `${story.place} archive records (test)`, 'ARCHIVE');
  const witness = await source('witness', `A contemporary account from ${story.place} (test)`, 'PRIMARY');
  const year = /\b1\d{3}\b/;
  const content = ResearchDossierContent.parse({
    questions: [],
    timeline: story.claims.filter((c) => year.test(c.statement)).map((c) => ({ date: year.exec(c.statement)![0], event: c.statement, approximate: false, claimKeys: [c.key] })),
    keyFigures: [],
    priceEvidence: [],
    myths: [],
    interpretations: [],
    bubbleAssessment: { summary: '', argumentsFor: [], argumentsAgainst: [], claimKeys: [] },
    narrativeHistory: { summary: '', milestones: [], claimKeys: [] },
    openQuestions: [],
    missingEvidence: [],
  });
  const dossier = await db.researchDossier.create({ data: { projectId: project.id, version: 1, status: 'APPROVED', summary: `${story.title}: a synthetic test dossier.`, content: json(content), qualityPassed: true } });
  const claimIds: Record<string, string> = {};
  for (const [i, c] of story.claims.entries()) {
    const row = await db.researchClaim.create({
      data: {
        dossierId: dossier.id,
        claimKey: c.key,
        importance: c.importance,
        statement: c.statement,
        claimType: c.claimType,
        verdict: c.verdict,
        confidence: c.confidence,
        popularVersion: c.popularVersion ?? null,
        notes: c.notes ?? null,
        sortOrder: i,
        citations: { create: [{ sourceId: i % 2 ? witness.id : archive.id, stance: 'SUPPORTS', quote: c.quote, quoteVerified: true }] },
      },
    });
    claimIds[c.key] = row.id;
  }

  // Story: the pack, its opening unit, the approved architecture.
  const pack = await db.storyPack.create({ data: { projectId: project.id, dossierId: dossier.id, version: 1, status: 'APPROVED' } });
  const design = StoryDesign.parse({ coldOpen: { text: story.coldOpen, basis: 'DOCUMENTED' }, reveal: story.reveal, visualEnvironment: `${story.place} (test)`, humanStory: true });
  const unit = await db.storyCandidate.create({
    data: {
      packId: pack.id,
      projectId: project.id,
      dossierId: dossier.id,
      candidateKey: 'U01',
      title: story.title,
      hook: story.coldOpen,
      storyType: 'MYSTERY',
      setting: story.place,
      timePeriod: story.era,
      desire: 'To find out what really happened (test).',
      conflict: 'The rumour against the record (test).',
      stakes: 'What the town believed about itself (test).',
      escalation: 'The strangeness went on (test).',
      turningPoint: story.reveal,
      payoff: story.reveal,
      whyInteresting: 'It sounds impossible and is documented (test).',
      viewerQuestion: story.centralQuestion,
      scores: {},
      historicalStatus: 'ESTABLISHED',
      historicalConfidence: 80,
      rankScore: 8,
      rank: 1,
      status: 'APPROVED',
      selected: true,
      storyDesign: json(design),
    },
  });
  const architecture = await db.storyArchitecture.create({
    data: {
      projectId: project.id,
      dossierId: dossier.id,
      packId: pack.id,
      version: 1,
      engineVersion: 2,
      status: 'APPROVED',
      content: json({ centralQuestion: story.centralQuestion, sequences: [1, 2, 3].map((n) => ({ number: n, title: `${story.title}, part ${n}`, candidateIds: n === 1 ? [unit.id] : [] })) }),
      qualityPassed: true,
    },
  });

  // Script v1, approved: three sections of two blocks, 50 s each.
  const words = story.blocks.reduce((n, b) => n + spokenWordCount(b.text), 0);
  const scriptContent = ScriptContent.parse({
    engineVersion: 1,
    architecture: { id: architecture.id, version: 1 },
    narrator: { persona: "The channel's narrator (test)", tone: 'Curious and warm (test)', approach: 'Close to the record (test).' },
    centralQuestion: { text: story.centralQuestion, posedIn: '1.1', answeredIn: '3.1' },
    pronunciations: [],
    performanceNotes: [],
    editor: null,
    factCheck: null,
    provenance: { origin: 'DRAFT', baseVersion: null, baseId: null, sections: [1, 2, 3], brief: null, requestedBy: 'editor', changeLog: null, guide: { id: channel.guideId, version: 1 } },
  });
  const script = await db.script.create({
    data: {
      projectId: project.id,
      storyId: architecture.id,
      version: 1,
      status: 'APPROVED',
      engineVersion: 1,
      content: json(scriptContent),
      qualityPassed: true,
      wordCount: words,
      estimatedDurationSec: STORY_NARRATION_MS / 1000,
      targetDurationSec: STORY_NARRATION_MS / 1000,
    },
  });
  const blockIds: Record<string, string> = {};
  const sectionKey = (blockKey: string) => `seq-${blockKey.split('.')[0]}`;
  for (const n of [1, 2, 3]) {
    const blocks = story.blocks.filter((b) => b.key.startsWith(`${n}.`));
    const scene = await db.scene.create({ data: { scriptId: script.id, sceneKey: `seq-${n}`, sortOrder: n - 1, sequenceNumber: n, title: `${story.title}, part ${n}`, targetDurationSec: (blocks.length * STORY_BLOCK_MS) / 1000, reviewStatus: 'APPROVED' } });
    const narration = await db.sceneNarration.create({
      data: { sceneId: scene.id, languageVersionId: lv.id, text: blocks.map((b) => b.text).join('\n\n'), wordCount: blocks.reduce((x, b) => x + spokenWordCount(b.text), 0), estimatedDurationSec: (blocks.length * STORY_BLOCK_MS) / 1000 },
    });
    for (const [i, b] of blocks.entries()) {
      const row = await db.scriptBlock.create({
        data: {
          scriptId: script.id,
          narrationId: narration.id,
          blockKey: b.key,
          sortOrder: i,
          text: b.text,
          generatedText: b.text,
          infoClass: b.infoClass,
          delivery: json(DEFAULT_DELIVERY),
          visual: json({ intent: 'NONE', mustShow: [], mustAvoid: [], priority: 'NORMAL', fictional: false, note: '' }),
          wordCount: spokenWordCount(b.text),
          estimatedDurationSec: STORY_BLOCK_MS / 1000,
        },
      });
      blockIds[b.key] = row.id;
      if (b.claimKeys.length) await db.scriptBlockClaim.createMany({ data: b.claimKeys.map((k) => ({ blockId: row.id, claimId: claimIds[k]! })) });
    }
  }

  // Narration: an approved assembly whose timeline times every word, block by block.
  let voiceAssemblyId: string | null = null;
  if (o.narrated ?? true) {
    const profileId = o.voiceProfileId ?? (await seedVoiceProfile(db));
    const run = await db.voiceRun.create({ data: { projectId: project.id, languageVersionId: lv.id, scriptId: script.id, profileId, number: 1, kind: 'FULL', scope: { kind: 'FULL' }, strategy: 'RESTRAINED', settings: {} } });
    const timeline = story.blocks.map((b, i) => {
      const startMs = i * STORY_BLOCK_MS;
      const tokens = b.text.split(/\s+/).filter(Boolean);
      const step = STORY_BLOCK_MS / tokens.length;
      return NarrationTimelineEntry.parse({
        scriptBlock: { id: blockIds[b.key]!, key: b.key, sectionKey: sectionKey(b.key) },
        audioChunk: { id: `chunk-${story.slug}-${b.key}`, index: i, generationId: `generation-${story.slug}-${b.key}`, generation: 1 },
        startMs,
        endMs: startMs + STORY_BLOCK_MS,
        durationMs: STORY_BLOCK_MS,
        text: b.text,
        words: tokens.map((word, j) => ({ word, startMs: startMs + Math.round(j * step), endMs: startMs + Math.round((j + 1) * step) })),
        performance: { pace: 'NORMAL', energy: 'MEDIUM', emotion: 'NEUTRAL' },
        visualHints: { intent: 'NONE', priority: 'NORMAL', mustShow: [], fictional: false },
      });
    });
    const assembly = await db.voiceAssembly.create({
      data: { runId: run.id, projectId: project.id, scriptId: script.id, profileId, version: 1, status: 'APPROVED', entries: [], timeline: json(timeline), totalDurationMs: STORY_NARRATION_MS, complete: true, qa: {} },
    });
    voiceAssemblyId = assembly.id;
  }

  return { key: o.key, story, projectId: project.id, languageVersionId: lv.id, dossierId: dossier.id, claimIds, architectureId: architecture.id, unitId: unit.id, scriptId: script.id, scriptVersion: 1, blockIds, voiceAssemblyId };
}

// ── The episode, its running order and its frame project ─────────────────────

export interface EpisodeFrameFixture {
  channel: SayWhatChannel;
  episodeId: string;
  orderVersion: number;
  frameProjectId: string;
  frameLanguageVersionId: string;
  /** The running order's segment keys in playback order: COLD_OPEN, INTRO, S1, T1, S2, …, CONCLUSION. */
  order: string[];
  /** The frame's section number of each part, in playback order: COLD_OPEN 1, INTRO 2, T1 3, …, CONCLUSION last. */
  sections: Record<string, number>;
  stories: SeededStory[];
}

export interface EpisodeFrameOptions {
  /** How many of SYNTHETIC_STORIES the order tells, in that order (2–5; default 3). */
  stories?: number;
  /** Story keys ("S2") whose narration is missing: their payoff comes from the script's estimated timing. */
  unnarrated?: readonly string[];
  /** The episode's runtime window in minutes; default the format's, scaled to the number of stories. */
  runtimeMinutes?: { min: number; max: number };
  channel?: SayWhatChannel;
  /** The episode opens on its title (SW-033): its guide and settings carry the title flash and the 15-25 s intro. */
  titleFlash?: boolean;
  /** The stories it tells, in order (default SYNTHETIC_STORIES), and its theme and logline (default the synthetic ones). */
  storySet?: readonly SyntheticStory[];
  theme?: { theme: string; themeKey: string; logline: string };
  frameStatus?: ProjectStatus;
  episodeStatus?: EpisodeStatus;
}

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six'];

/**
 * An episode in PRODUCING with running order v1 over `stories` approved, narrated stories, and its frame project
 * (EPISODE_FRAME) at SCRIPT_DRAFT, pinned to the channel's guide as the stories are. The segments carry the format's
 * planned lengths. No SCRIPT job is queued: see queueFrameScriptJob.
 */
export async function seedEpisodeFrame(db: Database, o: EpisodeFrameOptions = {}): Promise<EpisodeFrameFixture> {
  const set = o.storySet ?? SYNTHETIC_STORIES;
  const n = o.stories ?? Math.min(3, set.length);
  if (n < 2 || n > set.length) throw new Error(`An episode fixture tells 2–${set.length} stories, not ${n}`);
  const channel = o.channel ?? (await seedSayWhatChannel(db, { titleFlash: o.titleFlash }));
  const profile = ChannelProfile.parse(o.titleFlash ? SAY_WHAT_PROFILE_V1_TITLE_FLASH : SAY_WHAT_PROFILE_V1);
  const format = formatOf(profile, 'ANTHOLOGY');
  const settings = EpisodeSettings.parse({ format, commissioning: profile.editorial.commissioning, pilot: n < formatStoryCount(format), runtimeMinutes: o.runtimeMinutes ?? scaledRuntimeWindow(format, n), research: null, estimates: null });

  const frame = await db.project.create({
    data: {
      slug: `episode-frame-${uid()}`,
      title: 'Things That Refused to Behave: the frame (test)',
      topic: "The connective script of a synthetic test episode: the presenter's cold open, introduction, transitions and conclusion",
      kind: 'EPISODE_FRAME',
      status: o.frameStatus ?? 'SCRIPT_DRAFT',
      phaseSeq: 1,
      channelId: channel.channelId,
      channelGuideId: channel.guideId,
      format: 'ANTHOLOGY',
    },
  });
  const frameLv = await db.languageVersion.create({ data: { projectId: frame.id, language: 'en' } });
  const episode = await db.episode.create({
    data: {
      channelId: channel.channelId,
      channelGuideId: channel.guideId,
      frameProjectId: frame.id,
      status: o.episodeStatus ?? 'PRODUCING',
      theme: o.theme?.theme ?? 'Things that refused to behave',
      themeKey: o.theme?.themeKey ?? 'things-that-refused-to-behave',
      logline: o.theme?.logline ?? `${NUMBER_WORDS[n]} true stories of things that refused to behave, and of the people who lived with them.`,
      whyItWorks: 'Each story is a small impossibility with a documented explanation.',
      storiesTarget: n,
      settings: json(settings),
      storyCapUsd: 12,
      episodeCapUsd: 12 * n + 10,
      orderVersion: 1,
      createdBy: 'test',
    },
  });
  await db.project.update({ where: { id: frame.id }, data: { episodeId: episode.id } });

  const voiceProfileId = await seedVoiceProfile(db);
  const stories: SeededStory[] = [];
  const candidates: string[] = [];
  for (const [i, story] of set.slice(0, n).entries()) {
    const key = `S${i + 1}`;
    const seeded = await seedApprovedStory(db, channel, story, { key, episodeId: episode.id, narrated: !o.unnarrated?.includes(key), voiceProfileId });
    stories.push(seeded);
    const candidate = await db.episodeCandidate.create({
      data: {
        episodeId: episode.id,
        candidateKey: `P${i + 1}`,
        storyKey: story.slug,
        status: 'ACCEPTED',
        title: story.title,
        subjectKey: `${story.place}, ${story.era}`,
        hook: story.coldOpen,
        premise: story.centralQuestion,
        angle: 'The documented explanation behind an impossible-sounding event (test).',
        evidenceNotes: 'A synthetic test story.',
        subject: 'strange human stories',
        era: story.era,
        region: story.place,
        tone: 'MYSTERY',
        pitchScores: {},
        pitchScore: 8,
        rank: i + 1,
        projectId: seeded.projectId,
      },
    });
    candidates.push(candidate.id);
  }

  const order = ['COLD_OPEN', 'INTRO', ...stories.flatMap((s, i) => (i === 0 ? [s.key] : [`T${i}`, s.key])), 'CONCLUSION'];
  const roleOf = (key: string): EpisodeSegmentRole => (key.startsWith('S') ? 'STORY' : key.startsWith('T') ? 'TRANSITION' : (key as EpisodeSegmentRole));
  const storyMinutes = format.stories?.minutesEach ?? { min: 4, max: 7 };
  for (const [position, key] of order.entries()) {
    const role = roleOf(key);
    const story = role === 'STORY' ? stories.findIndex((s) => s.key === key) : -1;
    const planned = role === 'STORY' ? { min: storyMinutes.min * 60, max: storyMinutes.max * 60 } : format.parts.find((p) => p.part === role)?.seconds;
    if (!planned) throw new Error(`The format has no planned length for ${role}`);
    await db.episodeSegment.create({
      data: {
        episodeId: episode.id,
        orderVersion: 1,
        position,
        role,
        segmentKey: key,
        storyProjectId: story >= 0 ? stories[story]!.projectId : null,
        candidateId: story >= 0 ? candidates[story]! : null,
        plannedSec: json({ min: planned.min, max: planned.max }),
      },
    });
  }
  const parts = order.filter((k) => roleOf(k) !== 'STORY');
  return { channel, episodeId: episode.id, orderVersion: 1, frameProjectId: frame.id, frameLanguageVersionId: frameLv.id, order, sections: Object.fromEntries(parts.map((k, i) => [k, i + 1])), stories };
}

/**
 * Queue the frame project's SCRIPT job as ProjectService.generateFrameScript (or reviseScript, with `revise`; or
 * factCheckScript, with `revise.factCheck`) would:
 * the job (input.episodeFrame names the episode's order; a revision's brief travels in `notes`) and its JOB_QUEUED
 * event with the actor. A project that is not at SCRIPT_DRAFT is moved back to it in a new phase run, as a revision
 * request does. `input` replaces the whole job input (for refusal tests).
 */
export async function queueFrameScriptJob(
  db: Database,
  frame: Pick<EpisodeFrameFixture, 'frameProjectId' | 'frameLanguageVersionId' | 'episodeId' | 'orderVersion'>,
  o: { notes?: string; revise?: { baseVersion: number; sections?: number[]; factCheck?: boolean }; actor?: string; input?: Record<string, unknown> } = {},
): Promise<{ id: string }> {
  let project = await db.project.findUniqueOrThrow({ where: { id: frame.frameProjectId } });
  if (project.status !== 'SCRIPT_DRAFT') project = await db.project.update({ where: { id: project.id }, data: { status: 'SCRIPT_DRAFT', statusChangedAt: new Date(), phaseSeq: { increment: 1 } } });
  const input = o.input ?? {
    episodeFrame: { episodeId: frame.episodeId, orderVersion: frame.orderVersion },
    ...(o.notes ? { notes: o.notes } : {}),
    ...(o.revise ? { revise: { baseVersion: o.revise.baseVersion, sections: o.revise.sections ?? [], ...(o.revise.factCheck ? { factCheck: true } : {}) } } : {}),
  };
  const job = await db.job.create({ data: { projectId: project.id, languageVersionId: frame.frameLanguageVersionId, type: 'SCRIPT', phaseSeq: project.phaseSeq, input: json(input) } });
  await db.projectEvent.create({ data: { projectId: project.id, jobId: job.id, type: 'JOB_QUEUED', message: 'SCRIPT job queued', data: json({ actor: o.actor ?? 'editor' }) } });
  return { id: job.id };
}

// ── A scripted episode writer ────────────────────────────────────────────────

/** The episode writer's AI tasks (modules/script/src/episode.ts EPISODE_SCRIPT_TASKS): mock fixtures are keyed by them. */
export const FRAME_TASKS = { write: 'script.episode', repair: 'script.episode.repair', factCheck: 'script.episode.factCheck' } as const;

export interface FrameWriterBlock {
  text: string;
  infoClass: FrameLine['infoClass'];
  /** Prefixed with the story key: "S2:C001". */
  claimKeys: string[];
  delivery: ScriptDelivery;
  presenter: { expression: PresenterExpression; pose: PresenterPose };
  visualIntent: string;
}

export interface FrameWriterOutput {
  parts: { key: string; blocks: FrameWriterBlock[] }[];
}

const delivery = (emotion: ScriptDelivery['emotion'], energy: ScriptDelivery['energy'] = 'MEDIUM'): ScriptDelivery => ({ ...DEFAULT_DELIVERY, emotion, energy });

/** A presenter's own line (no facts). */
export function framingBlock(text: string, expression: PresenterExpression = 'neutral', pose: PresenterPose = 'presenting', visualIntent = ''): FrameWriterBlock {
  return { text, infoClass: 'FRAMING', claimKeys: [], delivery: delivery('CURIOUS'), presenter: { expression, pose }, visualIntent };
}

/** A line about story `key`, its claim keys prefixed with the story key. */
export function storyBlock(key: string, l: FrameLine, expression: PresenterExpression = 'investigating', pose: PresenterPose = 'investigating', visualIntent = ''): FrameWriterBlock {
  return { text: l.text, infoClass: l.infoClass, claimKeys: l.claimKeys.map((k) => `${key}:${k}`), delivery: delivery(l.infoClass === 'UNCERTAIN' ? 'REFLECTIVE' : 'CURIOUS'), presenter: { expression, pose }, visualIntent };
}

/**
 * The scripted writer's frame for a running order of the synthetic stories (each with its segment key, in playback
 * order): a cold open teasing the first three stories' tease-able claims, a short intro with the tagline, a transition
 * from each story's afterglow into the next one's hook, and a conclusion landing every payoff with a last surprise.
 * Every part is inside its word budget at the Say What? format's lengths.
 */
export function frameWriterOutput(stories: readonly { key: string; story: SyntheticStory }[]): FrameWriterOutput {
  if (stories.length < 2) throw new Error('A frame bridges at least two stories');
  const n = NUMBER_WORDS[stories.length] ?? String(stories.length);
  const first = stories[0]!;
  return {
    parts: [
      {
        key: 'COLD_OPEN',
        blocks: [
          framingBlock('Some true stories sound as if somebody made them up. I promise you, nobody made up a single one of these.', 'thinking', 'reading_question'),
          ...stories.slice(0, 3).map((s) => storyBlock(s.key, s.story.frame.tease, 'investigating', 'investigating', `${s.story.title}: the key image`)),
          framingBlock('Stay with me, because every one of these stories ends somewhere you would never, ever guess.', 'excited', 'presenting'),
        ],
      },
      {
        key: 'INTRO',
        blocks: [
          framingBlock('Hello, and welcome to Say What? I am your host, and this is the channel for the stories that sound impossible until you check the record.', 'excited', 'presenting', 'The channel title card'),
          framingBlock(`Today I have ${n} of them for you: ${n} stories about things that refused to behave, and the people who had to live with them.`, 'neutral', 'presenting'),
          framingBlock('Every one of them is true. As we like to say around here: That Actually Happened.', 'excited', 'shrug_laugh'),
        ],
      },
      ...stories.slice(1).map((s, i) => ({
        key: `T${i + 1}`,
        blocks: [framingBlock(stories[i]!.story.frame.afterglow.text, 'thinking', 'front'), storyBlock(s.key, s.story.frame.hook, 'investigating', 'presenting', `${s.story.title}: its first image`)],
      })),
      {
        key: 'CONCLUSION',
        blocks: [
          framingBlock('So what do these stories have in common? Every one of them is about people who looked at something impossible and decided to live with it, or to find out why.', 'thinking', 'front'),
          ...stories.map((s) => storyBlock(s.key, s.story.frame.landing, 'shocked', 'shocked')),
          storyBlock(first.key, first.story.frame.surprise, 'skeptical', 'shrug_laugh'),
          framingBlock('That is all from me for today. Remember: the strangest stories are usually the true ones. That Actually Happened.', 'excited', 'presenting', 'The channel end card'),
        ],
      },
    ],
  };
}

/** A fact checker that finds nothing. */
export function cleanFrameFactCheck(verdict = 'Every fact is a story claim, cited and worded as its verdict allows (test).') {
  return { verdict, issues: [], edits: [], removals: [], insertions: [] };
}

/** Mock AI fixtures for a frame run that passes: the writer's frame and a clean fact check (no repair is needed). */
export function frameMockFixtures(stories: readonly { key: string; story: SyntheticStory }[]): Record<string, unknown> {
  return { [FRAME_TASKS.write]: frameWriterOutput(stories), [FRAME_TASKS.factCheck]: cleanFrameFactCheck() };
}
