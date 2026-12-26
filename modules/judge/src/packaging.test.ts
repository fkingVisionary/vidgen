import { readFileSync } from 'node:fs';
import { HISTORY_ECONOMICS_PROFILE } from '@docengine/core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  EPISODE_TITLE_OPTIONS,
  EpisodePackageOutput,
  OPENING_CHAPTER_TITLE,
  SPOKEN_TITLE_REASON,
  composeDescription,
  composeEpisodeDescription,
  composeEpisodeThumbnail,
  composeThumbnail,
  creditsLeftOut,
  creditsLeftOutNote,
  creditsNotFoundNote,
  creditsNoteOf,
  descriptionSources,
  episodeChapters,
  episodeNames,
  episodePackagePrompt,
  episodePackageShortfall,
  episodePackageSystemPrompt,
  episodeVocabulary,
  figuresIn,
  keyArtMoment,
  notesWithCredits,
  optionsOf,
  payoffCheck,
  presenterTrackIds,
  proposeSchedule,
  sameTitle,
  SOURCE_TITLE_MAX,
  sourceLine,
  spokenTitleConflict,
  spokenTitleOf,
  thumbLines,
  youtubeChapters,
  type CitedSource,
  type EpisodeClaim,
  type EpisodeEvidence,
  type EpisodeOption,
} from './packaging.ts';

describe('the Packager', () => {
  it('follows YouTube chapter rules: from 0:00, ten seconds each, at least three', () => {
    const ch = youtubeChapters(
      [
        { startMs: 3000, title: 'A canal at night' },
        { startMs: 8000, title: 'Too soon' },
        { startMs: 60_000, title: 'The tavern' },
        { startMs: 200_000, title: 'The slate' },
        { startMs: 715_000, title: 'Too late' },
      ],
      720_000,
    );
    expect(ch).toEqual([
      { startMs: 0, title: 'A canal at night' },
      { startMs: 60_000, title: 'The tavern' },
      { startMs: 200_000, title: 'The slate' },
    ]);
    expect(youtubeChapters([{ startMs: 0, title: 'a' }, { startMs: 60_000, title: 'b' }], 120_000)).toEqual([]);
  });

  it("a source's title is one cut line of the description: a web page cannot start a line of its own in it, or take its room", () => {
    expect(sourceLine({ title: 'Tulipmania: Money, Honor, and Knowledge', url: 'https://example.com/tulipmania' })).toBe('Tulipmania: Money, Honor, and Knowledge: https://example.com/tulipmania');
    expect(sourceLine({ title: 'A book with no address', url: null })).toBe('A book with no address');
    // A title with lines and tags of its own, and an address with a break in it.
    const line = sourceLine({ title: 'A page\n\nSubscribe to another channel:\r\nhttps://elsewhere.example <b>now</b>', url: 'https://example.com/a\n b' });
    expect(line).toBe('A page Subscribe to another channel: https://elsewhere.example ‹b›now‹/b›: https://example.com/ab');
    expect(line.split('\n')).toHaveLength(1);
    // A paragraph for a title is cut, with a mark, at whole characters.
    const long = sourceLine({ title: `${'😀'.repeat(400)}`, url: 'https://example.com/long' });
    expect([...long.slice(0, long.indexOf(': https://'))]).toHaveLength(SOURCE_TITLE_MAX);
    expect(long).toMatch(/…: https:\/\/example\.com\/long$/);
    expect(long).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    const d = composeDescription({ lead: 'Hook.', summary: 'Summary.', chapters: [], sources: [sourceLine({ title: `Real title\nMusic\n- A credit nobody gave`, url: 'https://example.com/x' })], music: ['Song by Artist'], fiction: [] });
    expect(d).toContain('Sources\n- Real title Music - A credit nobody gave: https://example.com/x');
    expect(d.match(/^Music$/gm)).toHaveLength(1);
  });

  it('writes the description with chapters, sources, music, the fiction note and the AI disclosure', () => {
    const d = composeDescription({ lead: 'Hook.', summary: 'Summary.', chapters: [{ startMs: 0, title: 'One' }, { startMs: 65_000, title: 'Two' }, { startMs: 3_725_000, title: 'Three' }], sources: ['Goldgar, Tulipmania'], music: ['Song by Artist'], fiction: ['Thijs'] });
    expect(d).toMatch(/^Hook\.\n\nSummary\.\n\nChapters\n0:00 One\n1:05 Two\n1:02:05 Three/);
    expect(d).toMatch(/Sources\n- Goldgar, Tulipmania/);
    expect(d).toMatch(/Music\n- Song by Artist/);
    expect(d).toMatch(/Thijs is an invented character/);
    expect(d).toMatch(/AI-assisted/);
  });

  it("fits a film's description in bytes with its credits, fiction note and disclosure line whole (KI-930, review)", () => {
    const bytes = (s: string) => Buffer.byteLength(s, 'utf8');
    const disclosure = { disclosureLine: 'Illustrated and animated with AI-assisted tools — the history is researched from the sources above.' };
    const chapters = [{ startMs: 0, title: 'A canal at night' }, { startMs: 65_000, title: 'The <tavern>' }, { startMs: 200_000, title: 'The slate' }];
    const music = ['“Canal Fog” — Anna de Vries (CC BY 4.0)', 'Slate & Chalk by The Tavern Band, licensed under CC BY 4.0'];
    const fiction = ['Thijs', 'Maartje'];
    const tail = `Music\n- “Canal Fog” — Anna de Vries (CC BY 4.0)\n- Slate & Chalk by The Tavern Band, licensed under CC BY 4.0\n\nThijs, Maartje are invented characters, a guide through the story; everyone else is from the record.\n\n${disclosure.disclosureLine}`;
    // Eight sources as the Packager lists them (title: link), each of about 900 bytes with its curly quotes and dashes.
    const source = (i: number) => `Goldgar, “Tulipmania” — money, honor and knowledge, part ${i} ${'“x” — '.repeat(80)}: https://example.org/tulipmania/${i}`;
    const sources = Array.from({ length: 8 }, (_, i) => source(i + 1));
    expect(bytes(sources.join(''))).toBeGreaterThan(7000);
    const lead = 'In 1637 a single bulb cost more than a house on the “Herengracht”.';
    const summary = 'How a flower became a currency — and what was left when the music stopped.';
    const d = composeDescription({ lead, summary, chapters, sources, music, fiction }, disclosure);
    expect(bytes(d)).toBeLessThanOrEqual(4900);
    // The tail is whole and last; the lead, the summary and the chapters are whole and first.
    expect(d.endsWith(`\n\n${tail}`)).toBe(true);
    expect(d.startsWith(`${lead}\n\n${summary}\n\nChapters\n0:00 A canal at night\n1:05 The ‹tavern›\n3:20 The slate\n\nSources\n- Goldgar`)).toBe(true);
    // Sources gave way, whole lines only, the first ones kept: every line of the block is one of the list, to its link.
    const block = d.slice(d.indexOf('Sources\n') + 'Sources\n'.length, d.indexOf('\n\nMusic\n')).split('\n');
    expect(block.length).toBeGreaterThan(0);
    expect(block.length).toBeLessThan(8);
    expect(block).toEqual(sources.slice(0, block.length).map((x) => `- ${x}`));
    // One more source would not have fitted.
    expect(bytes(d) + bytes(`\n- ${sources[block.length]!}`)).toBeGreaterThan(4900);
    expect(d).not.toMatch(/[<>\uFFFD]/);

    // A summary too long by itself: no source is listed, the summary ends at a word with an ellipsis, the tail is whole.
    const long = composeDescription({ lead, summary: 'The “tulip” trade — and its end. '.repeat(400), chapters, sources, music, fiction }, disclosure);
    expect(bytes(long)).toBeLessThanOrEqual(4900);
    expect(bytes(long)).toBeGreaterThan(4800);
    expect(long.endsWith(`\n\n${tail}`)).toBe(true);
    expect(long.startsWith(`${lead}\n\nThe “tulip” trade — and its end. `)).toBe(true);
    expect(long).not.toContain('Sources');
    expect(long).toMatch(/…\n\nChapters\n0:00 A canal at night/);
    // 5,000 characters of it were over the platform's 5,000 bytes: the old cut's result is refused by the platform.
    expect(bytes([lead, 'The “tulip” trade — and its end. '.repeat(400)].join('\n\n').slice(0, 5000))).toBeGreaterThan(5000);

    // Nothing to give way: as it always was.
    expect(composeDescription({ lead: 'Hook.', summary: 'Summary.', chapters: [], sources: ['Goldgar, Tulipmania'], music: [], fiction: ['Thijs'] }, disclosure)).toBe(
      `Hook.\n\nSummary.\n\nSources\n- Goldgar, Tulipmania\n\nThijs is an invented character, a guide through the story; everyone else is from the record.\n\n${disclosure.disclosureLine}`,
    );
  });

  it('balances the thumbnail words over two lines', () => {
    expect(thumbLines('broke')).toEqual(['BROKE']);
    expect(thumbLines('it was a scam')).toEqual(['IT WAS', 'A SCAM']);
  });

  it('composes a 1280×720 thumbnail from a set, a sprite and the words', async () => {
    const set = new Uint8Array(await sharp({ create: { width: 1920, height: 1080, channels: 3, background: '#8a6a4a' } }).png().toBuffer());
    const sprite = new Uint8Array(await sharp({ create: { width: 400, height: 800, channels: 4, background: { r: 30, g: 120, b: 60, alpha: 1 } } }).png().toBuffer());
    const png = await composeThumbnail({ set, sprite, text: 'totally broke', side: 'left' });
    const meta = await sharp(png).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([1280, 720, 'png']);
    // No set and no sprite still makes a thumbnail.
    expect((await sharp(await composeThumbnail({ set: null, sprite: null, text: '$6 → $50', side: 'right' })).metadata()).width).toBe(1280);
    expect(readFileSync).toBeDefined();
  });
});

// ── Anthology episodes (ANTHOLOGY_EPISODES §10) ──────────────────────────────

const SAY_WHAT_STYLE = { background: '#0B0B0E', textFill: '#FFD700', textStroke: '#0B0B0E', accent: '#E53935', fontFamily: '"Bebas Neue", sans-serif' };
const POSE = readFileSync('brand/say-what/mascot/poses/pose_shocked.svg');

const fact = (key: string, statement: string, verdict = 'ESTABLISHED', said = true): [string, EpisodeClaim] => [key, { key, statement, verdict, said }];
const STATEMENTS = {
  bulb: 'In February 1637 a single Semper Augustus bulb was offered for 10,000 guilders in Haarlem.',
  buyers: 'At the Haarlem auction of February 1637 the buyers stopped coming, and prices fell within days.',
  bank: 'John Law founded the Banque Générale in Paris in 1716 with royal backing.',
  fled: 'Law fled France in December 1720, disguised, as his paper money collapsed.',
  ship: 'A ship captain was said to have eaten a bulb worth a year of wages.',
};
const evidence: EpisodeEvidence = {
  claims: new Map([
    fact('S1:C001', STATEMENTS.bulb),
    fact('S1:C002', STATEMENTS.buyers),
    fact('S2:C004', STATEMENTS.bank),
    // In the dossier, but no script block of the cut cites it: the episode never says it.
    fact('S2:C009', STATEMENTS.fled, 'ESTABLISHED', false),
    fact('S1:C007', STATEMENTS.ship, 'MYTH'),
  ]),
  names: episodeNames([...Object.values(STATEMENTS), 'The story moves from Haarlem to Paris, where the regent trusted Law.']),
};
const rules = { maxWords: 4, layouts: ['subject-dominant', 'mascot-reaction', 'character-side'] };
const title = (text: string, claimKeys: string[]): EpisodeOption => ({ kind: 'title', text, claimKeys });
const verdicts = (options: EpisodeOption[]) => payoffCheck(options, evidence, rules).map((o) => [o.text, o.paysOff]);

describe('the sources a description names (KI-989)', () => {
  type Page = CitedSource & { title: string };
  type Cited = [stance: string, verdict: string, quoteVerified?: boolean];
  const page = (title: string, sourceType: CitedSource['sourceType'], reliability: CitedSource['reliability'], ...citations: Cited[]): Page => ({
    title,
    sourceType,
    reliability,
    citations: citations.map(([stance, verdict, quoteVerified = true]) => ({ stance, quoteVerified, claim: { verdict } })),
  });
  const named = (rows: Page[], n = 5) => descriptionSources(rows, n).map((s) => s.title);
  const GOOD: Cited = ['SUPPORTS', 'ESTABLISHED'];

  it('puts the stronger kinds of source first, then the more reliable, and an unreliable one last, never away', () => {
    const rows = [
      page('a blog', 'GENERAL_WEB', 'MEDIUM', GOOD),
      page('a letter that is doubted', 'PRIMARY', 'LOW', GOOD),
      page('an encyclopedia', 'GENERAL_REFERENCE', 'HIGH', GOOD),
      page('a newspaper', 'REPUTABLE_SECONDARY', null, GOOD),
      page('a newspaper of note', 'REPUTABLE_SECONDARY', 'HIGH', GOOD),
      page('an archive', 'ARCHIVE', 'MEDIUM', ['SUPPORTS', 'DISPUTED']),
      page('a museum', 'PRIMARY', 'MEDIUM', ['SUPPORTS', 'PROBABLE']),
    ];
    // The archive and the museum are alike, so the research's order stands between them.
    expect(named(rows, 8)).toEqual(['an archive', 'a museum', 'a newspaper of note', 'a newspaper', 'an encyclopedia', 'a blog', 'a letter that is doubted']);
    expect(named(rows, 3)).toEqual(['an archive', 'a museum', 'a newspaper of note']);
    expect(rows[0]!.title).toBe('a blog');
  });

  it('leaves out a page cited only for a myth, against a claim, for context, or without a checked quote, where others are better', () => {
    const rows = [
      page('repeats the myth', 'ACADEMIC', 'HIGH', ['SUPPORTS', 'MYTH']),
      page('says otherwise', 'ACADEMIC', 'HIGH', ['CONTRADICTS', 'ESTABLISHED']),
      page('sets the scene', 'ACADEMIC', 'HIGH', ['CONTEXT', 'ESTABLISHED']),
      page('its quote was not found', 'ACADEMIC', 'HIGH', ['SUPPORTS', 'ESTABLISHED', false]),
      page('good', 'GENERAL_WEB', null, GOOD),
      // One good citation is enough, whatever else the page is cited for.
      page('good among others', 'GENERAL_REFERENCE', null, ['SUPPORTS', 'MYTH'], ['SUPPORTS', 'ESTABLISHED', false], GOOD),
    ];
    expect(named(rows)).toEqual(['good among others', 'good']);
  });

  it('fills up where fewer than two are that good: supporting pages first, any other only up to two', () => {
    const myth = page('repeats the myth', 'ACADEMIC', 'HIGH', ['SUPPORTS', 'MYTH']);
    const scene = page('sets the scene', 'GENERAL_WEB', 'HIGH', ['CONTEXT', 'ESTABLISHED']);
    const unchecked = page('its quote was not found', 'GENERAL_WEB', 'LOW', ['SUPPORTS', 'ESTABLISHED', false]);
    const alsoUnchecked = page('nor was this one’s', 'BOOK', null, ['SUPPORTS', 'PROBABLE', false]);
    const good = page('good', 'GENERAL_WEB', 'LOW', GOOD);
    expect(named([myth, scene, unchecked, alsoUnchecked, good])).toEqual(['good', 'nor was this one’s', 'its quote was not found']);
    expect(named([myth, scene, good])).toEqual(['good', 'repeats the myth']);
    expect(named([scene, myth, scene])).toEqual(['repeats the myth', 'sets the scene']);
    expect(named([good])).toEqual(['good']);
    expect(named([])).toEqual([]);
    expect(named([good, unchecked], 1)).toEqual(['good']);
  });
});

describe("an episode's pays-off check", () => {
  it('drops a title citing a claim the video never says, and keeps one the video says', () => {
    const [kept, dropped] = payoffCheck([title('How John Law built a bank', ['S2:C004']), title('Why John Law fled France', ['S2:C009'])], evidence, rules);
    expect(kept).toMatchObject({ paysOff: true, claimKeys: ['S2:C004'] });
    expect(dropped).toMatchObject({ paysOff: false, claimKeys: ['S2:C009'] });
    expect(dropped!.reason).toMatch(/S2:C009.*never says/);
  });

  it('needs a claim key, a story-keyed claim of the cut, and a verdict that can be sold', () => {
    const checked = payoffCheck(
      [title('The Crash Nobody Saw Coming', []), title('One Bulb, One Fortune', ['C001']), title('One Bulb, One Fortune Again', ['S9:C001']), title('The Bulb a Sailor Ate', ['S1:C007']), title('A bulb worth a house', [' s1:c001 '])],
      evidence,
      rules,
    );
    expect(checked.map((o) => o.paysOff)).toEqual([false, false, false, false, true]);
    expect(checked[0]!.reason).toMatch(/cite no claim/);
    expect(checked[1]!.reason).toMatch(/not a claim key/);
    expect(checked[2]!.reason).toMatch(/no claim of the cut's stories/);
    expect(checked[3]!.reason).toMatch(/MYTH/);
    // Keys are read as the episode writes them.
    expect(checked[4]!.claimKeys).toEqual(['S1:C001']);
  });

  it("drops words whose figures or names are in none of the claims cited (every key's text counts)", () => {
    expect(
      verdicts([
        title('A bulb for 10000 guilders', ['S1:C001']),
        title('A bulb for 20,000 guilders', ['S1:C001']),
        title('The Haarlem panic of 1637', ['S1:C002']),
        title('The Haarlem banker', ['S2:C004']),
        title('From Haarlem to John Law', ['S1:C002', 'S2:C004']),
        title('The bulb that broke everyone', ['S1:C001']),
      ]),
    ).toEqual([
      ['A bulb for 10000 guilders', true],
      ['A bulb for 20,000 guilders', false],
      ['The Haarlem panic of 1637', true],
      // Haarlem is a name the episode knows, and the bank's claim does not say it.
      ['The Haarlem banker', false],
      ['From Haarlem to John Law', true],
      // In sentence case only names carry a capital: "broke" and "everyone" are words, whatever the episode says.
      ['The bulb that broke everyone', true],
    ]);
  });

  // Claims of another episode: a swindle, a storm and a fire, each with figures a title could bend.
  const swindle: EpisodeEvidence = (() => {
    const claims = new Map([
      fact('S1:C001', 'In 1920 Charles Ponzi took in about $15 million from 40,000 investors in Boston.'),
      fact('S1:C002', 'Ponzi promised a 50 per cent return in 45 days.'),
      fact('S2:C001', 'The storm sank 3 ships and cost the insurers $2 million.'),
      fact('S3:C001', 'The warehouse fire cost the city 2 million pounds and killed 6 people.'),
      fact('S3:C002', 'In February 1637 tulip prices in Haarlem collapsed within a week.'),
    ]);
    const said = [...[...claims.values()].map((c) => c.statement), 'The storm came on a Tuesday. He wrote to Boston about the swindle, and the town lost its ships.'];
    return { claims, names: episodeNames(said), words: episodeVocabulary(said) };
  })();
  const bent = (options: EpisodeOption[]) => payoffCheck(options, swindle, rules).map((o) => [o.text, o.paysOff, o.reason]);

  it('drops a title that names someone the episode never says: a capitalised word is read as a name', () => {
    const checked = bent([
      title('How Al Capone Lost $15 Million', ['S1:C001']),
      title("Napoleon's lost fortune and the man who sold it", ['S1:C001']),
      title('How Isaac Newton lost a fortune in the tulip crash', ['S3:C002']),
      title('Thousands died in the tulip crash', ['S3:C002']),
      title('How Charles Ponzi took in $15 million', ['S1:C001']),
      // A title may inflect a word the episode says ("ships", "lost"), and start with any common word.
      title('Why the Storm Sank Ships and the Town Lost', ['S2:C001']),
    ]);
    expect(checked.map((c) => c[1])).toEqual([false, false, false, false, true, true]);
    expect(checked[0]![2]).toMatch(/names "capone", which the episode never says.*sentence case/);
    expect(checked[1]![2]).toMatch(/names "napoleon", which the episode never says/);
    expect(checked[2]![2]).toMatch(/names "isaac", which the episode never says/);
    expect(checked[3]![2]).toMatch(/names "thousands", which the episode never says/);
    // A thumbnail's words are drawn in capitals, which say nothing: honest words the episode never says stay.
    expect(payoffCheck([{ kind: 'thumbnail', text: 'IT WAS A SCAM', claimKeys: ['S1:C001'], layout: 'subject-dominant', story: 'S1', mascotPose: null }], swindle, rules)[0]).toMatchObject({ paysOff: true });
  });

  it('reads a figure with its magnitude and its percent sign, and a small figure when it has a unit or counts what the claims count', () => {
    const checked = bent([
      title('The $15 billion swindle', ['S1:C001']),
      title('The $15 million swindle', ['S1:C001']),
      title('The $15M swindle and its 40K investors', ['S1:C001']),
      title('The storm that sank 9 ships', ['S2:C001']),
      title('The storm that sank 3 ships', ['S2:C001']),
      title('The $9 million storm', ['S2:C001']),
      title('The $2 million storm', ['S2:C001']),
      title('The fire that cost 2 billion pounds', ['S3:C001']),
      title('The fire that killed 9 people', ['S3:C001']),
      title('The fire that killed 6 people and cost £2 million', ['S3:C001']),
      title('A 50% return in 45 days', ['S1:C002']),
      title('The 50 days of Ponzi', ['S1:C002']),
      title('A 5% return in 45 days', ['S1:C002']),
    ]);
    expect(checked.map((c) => c[1])).toEqual([false, true, true, false, true, false, true, false, false, true, true, false, false]);
    expect(checked[0]![2]).toMatch(/says \$15 billion, which is in none of the claims it cites \(S1:C001\): a figure is read with its magnitude/);
    expect(checked[3]![2]).toMatch(/says 9 ships where the claims it cites \(S2:C001\) say 3 ships/);
    expect(checked[5]![2]).toMatch(/says \$9 million/);
    expect(checked[8]![2]).toMatch(/says 9 people where the claims it cites \(S3:C001\) say 6 people/);
    expect(checked[11]![2]).toMatch(/says 50, which is in none/);
    expect(figuresIn('$6 → $50, 5,200 dead in the 1630s, 12.5%, 1.5 million, 3 ships')).toEqual(['6', '50', '5200', '1630', '12.5%', '1500000']);
  });

  it('reads a figure in words and in short forms, a small count next to the deed the claims tell, and a currency as part of the figure', () => {
    const checked = bent([
      title('The fire that cost 2bn pounds', ['S3:C001']),
      title('The fire that cost 2 bn pounds', ['S3:C001']),
      title('The fire that cost two billion pounds', ['S3:C001']),
      title('The fire that killed 9', ['S3:C001']),
      title('The fire that killed nine people', ['S3:C001']),
      title('The fire that cost 2 million dollars', ['S3:C001']),
      // The same figures, said as the claim says them in other forms.
      title('The fire that cost 2,000,000 pounds', ['S3:C001']),
      title('The £2m fire', ['S3:C001']),
      title('The fire that cost two million pounds and killed six', ['S3:C001']),
      title('The $2 million storm that sank three ships', ['S2:C001']),
      title('Forty thousand investors and fifteen million dollars', ['S1:C001']),
      title('The storm that sank twenty-five ships', ['S2:C001']),
      title('The 40k investors of Charles Ponzi', ['S1:C001']),
      // "12m" is also twelve metres: without a currency, "m" is no million.
      title('The 45m swindle', ['S1:C002']),
      // A year in a claim counts nothing: "1637 tulip prices" is no count of tulips.
      title('The 5 tulip days of Haarlem', ['S3:C002']),
    ]);
    expect(checked.map((c) => [c[0], c[1]])).toEqual([
      ['The fire that cost 2bn pounds', false],
      ['The fire that cost 2 bn pounds', false],
      ['The fire that cost two billion pounds', false],
      ['The fire that killed 9', false],
      ['The fire that killed nine people', false],
      ['The fire that cost 2 million dollars', false],
      ['The fire that cost 2,000,000 pounds', true],
      ['The £2m fire', true],
      ['The fire that cost two million pounds and killed six', true],
      ['The $2 million storm that sank three ships', true],
      ['Forty thousand investors and fifteen million dollars', true],
      ['The storm that sank twenty-five ships', false],
      ['The 40k investors of Charles Ponzi', true],
      ['The 45m swindle', true],
      ['The 5 tulip days of Haarlem', true],
    ]);
    expect(checked[0]![2]).toMatch(/says 2bn, which is in none of the claims it cites \(S3:C001\): a figure is read with its magnitude/);
    expect(checked[1]![2]).toMatch(/says 2 bn, which is in none/);
    expect(checked[2]![2]).toMatch(/says two billion, which is in none/);
    expect(checked[3]![2]).toMatch(/says killed 9 where the claims it cites \(S3:C001\) say killed 6/);
    expect(checked[4]![2]).toMatch(/says nine people where the claims it cites \(S3:C001\) say 6 people/);
    expect(checked[5]![2]).toMatch(/says 2 million dollars where the claims it cites \(S3:C001\) say 2 million pounds: the currency is part of the figure/);
    expect(checked[11]![2]).toMatch(/says twenty-five, which is in none/);
    expect(figuresIn('nine ships, twenty-five men, two hundred thousand, 2bn, 3 mn, 40k, £2m, 12m, one day, someone')).toEqual(['25', '200000', '2000000000', '3000000', '40000', '2000000', '12']);
  });

  it('does not read an ordinary word that opens a sentence as a name (a closed list); any other capital the episode never says still is one', () => {
    const checked = bent([
      title('Meet the city where tulip prices collapsed within a week', ['S3:C002']),
      title('Nobody saw the tulip prices collapsed in Haarlem coming', ['S3:C002']),
      title('Remember when tulip prices collapsed within a week?', ['S3:C002']),
      title('Tulip prices collapsed. Imagine the week in Haarlem', ['S3:C002']),
      title('Napoleon and the 1637 tulip crash', ['S3:C002']),
      // The list holds at the start of a sentence only: inside one, a capital is a name.
      title('The week Nobody saw in Haarlem', ['S3:C002']),
    ]);
    expect(checked.map((c) => c[1])).toEqual([true, true, true, true, false, false]);
    expect(checked[4]![2]).toMatch(/names "napoleon", which the episode never says/);
    expect(checked[5]![2]).toMatch(/names "nobody", which the episode never says/);
  });

  it('lets a repair fix a dropped option by citing the right claims; a repeat of one that paid off is dropped', () => {
    const checked = payoffCheck([title('How John Law built a bank', ['S2:C099']), title('How John Law built a bank', ['S2:C004']), title('How John Law built a bank', ['S2:C004'])], evidence, rules);
    expect(checked.map((o) => o.paysOff)).toEqual([false, true, false]);
    expect(checked[0]!.reason).toMatch(/S2:C099, which is no claim of the cut's stories/);
    expect(checked[2]!.reason).toMatch(/same title as an earlier option/);
  });

  it('holds thumbnails to the channel: its layouts, its word count, no repeats', () => {
    const thumb = (text: string, layout: string, claimKeys = ['S1:C001']): EpisodeOption => ({ kind: 'thumbnail', text, claimKeys, layout: layout as EpisodeOption['layout'], story: 'S1', mascotPose: null });
    const checked = payoffCheck([thumb('10,000 GUILDERS', 'subject-dominant'), thumb('ONE BULB ONE HOUSE NOW', 'mascot-reaction'), thumb('10,000 GUILDERS', 'subject-dominant'), thumb('10,000 GUILDERS', 'character-side'), thumb('FLED', 'mascot-reaction', ['S2:C009'])], evidence, { ...rules, layouts: ['subject-dominant', 'mascot-reaction'] });
    expect(checked.map((o) => o.paysOff)).toEqual([true, false, false, false, false]);
    expect(checked[1]!.reason).toMatch(/5 words.*at most 4/);
    expect(checked[2]!.reason).toMatch(/same thumbnail/);
    expect(checked[3]!.reason).toMatch(/layout "character-side" is not one of the channel's/);
    expect(checked[4]!.reason).toMatch(/never says/);
    // Words are runs of letters or digits: joining them with hyphens, slashes or arrows does not pass the limit.
    const joined = payoffCheck([thumb('ONE-BULB-ONE-HOUSE-NOW', 'subject-dominant'), thumb('IT/WAS/ALL/A/GIANT/SCAM', 'mascot-reaction'), thumb("IT'S 10,000 GUILDERS NOW", 'character-side')], evidence, rules);
    expect(joined.map((o) => o.paysOff)).toEqual([false, false, true]);
    expect(joined[0]!.reason).toMatch(/5 words.*at most 4/);
    expect(joined[1]!.reason).toMatch(/6 words.*at most 4/);
  });

  it('knows names from capitals inside sentences that are never written in lower case', () => {
    const names = episodeNames(['Prices rose in Haarlem. Bulbs were traded in taverns.', 'Traders in Haarlem met at night; the bubble burst.', 'Bubble is a word here. The South Sea Bubble was later.']);
    expect(names.has('haarlem')).toBe(true);
    expect(names.has('south')).toBe(true);
    // Sentence starts say nothing, and "bubble" is also written in lower case.
    expect(names.has('prices')).toBe(false);
    expect(names.has('bubble')).toBe(false);
  });

  it('falls short of FINAL with fewer than two titles or no thumbnail that pays off', () => {
    const thumb = (paysOff: boolean | null) => ({ layout: 'subject-dominant', url: '/x', text: 'X', paysOff, reason: null });
    expect(episodePackageShortfall({ titles: ['a', 'b'], thumbnails: [thumb(true)] })).toBeNull();
    expect(episodePackageShortfall({ titles: ['a'], thumbnails: [thumb(true)] })).toMatch(/one title left \(at least 2/);
    expect(episodePackageShortfall({ titles: ['a', 'b', 'c'], thumbnails: [thumb(false)] })).toMatch(/no thumbnail left/);
    expect(episodePackageShortfall({ titles: [], thumbnails: [] })).toMatch(/no title left .* and no thumbnail left/);
  });

  it('an episode that opens on its title (SW-033) has that one title: never short of titles while it holds it, short of a thumbnail as any', () => {
    const thumb = (paysOff: boolean | null) => ({ layout: 'subject-dominant', url: '/x', text: 'X', paysOff, reason: null });
    const spoken = 'Money that stopped working';
    expect(episodePackageShortfall({ titles: [spoken], thumbnails: [thumb(true)] }, spoken)).toBeNull();
    expect(episodePackageShortfall({ titles: [spoken], thumbnails: [thumb(false)] }, spoken)).toBe('After the pays-off check the package has no thumbnail left');
    // A package whose titles lost the spoken one is short of it.
    expect(episodePackageShortfall({ titles: ['Another title', 'And another'], thumbnails: [thumb(true)] }, spoken)).toMatch(/no title left \(at least 1 are needed\)/);
  });
});

describe('the title an episode opens on (SW-033)', () => {
  const spoken = 'Money that stopped working';

  it('is read from the package it was stored with; a package without one has none', () => {
    expect(spokenTitleOf({ status: 'RAN', items: [], episode: { spokenTitle: spoken } })).toBe(spoken);
    expect(spokenTitleOf({ status: 'RAN', items: [], episode: { lead: 'x' } })).toBeNull();
    expect(spokenTitleOf({ status: 'RAN', items: [], episode: { spokenTitle: '  ' } })).toBeNull();
    expect(spokenTitleOf(null)).toBeNull();
    expect(SPOKEN_TITLE_REASON).toContain('approved at Gate 1');
  });

  it('is the only title it is published under: the same words pass (spacing aside), any other is refused in plain words', () => {
    expect(sameTitle(' Money  that stopped working ', spoken)).toBe(true);
    expect(sameTitle('Money that stopped working!', spoken)).toBe(false);
    expect(sameTitle('money that stopped working', spoken)).toBe(false);
    expect(spokenTitleConflict(spoken, 'The rat bounty that backfired')).toBe(
      'The episode opens on its title, read aloud: "Money that stopped working". It is published under that title, so it cannot go out as "The rat bounty that backfired": leave the title as it is',
    );
  });

  it("tells the Packager the title is fixed, in place of the cold open; without it the prompt is as before", () => {
    const input = { theme: 'Money that stopped working', logline: 'Three rules about money that fought back.', channel: 'Say What?', stories: [{ key: 'S1', title: 'The Rat Bounty', claims: [], payoff: [] }], coldOpen: 'Money that stopped working', recentTitles: [] };
    const before = episodePackagePrompt(input);
    expect(before).toContain('COLD OPEN (what the viewer hears first):\nMoney that stopped working');
    expect(episodePackagePrompt({ ...input, title: null })).toBe(before);
    const flash = episodePackagePrompt({ ...input, title: spoken });
    expect(flash).not.toContain('COLD OPEN');
    expect(flash).toContain(`THE TITLE (fixed): "${spoken}". The episode opens on it, read aloud, and is published under it. Your titles are alternatives recorded for the owner, never published; write the thumbnails' words to add to this title, never to repeat it.`);
    expect(flash.replace(/THE TITLE \(fixed\)[^\n]*/, 'COLD OPEN (what the viewer hears first):\nMoney that stopped working')).toBe(before);
  });
});

describe("an episode's chapters and description", () => {
  const cut = [
    { startMs: 0, title: 'Cold open', segmentKey: 'COLD_OPEN' },
    { startMs: 40_000, title: 'Introduction', segmentKey: 'INTRO' },
    { startMs: 95_000, title: 'The Tulip Crash', segmentKey: 'S1' },
    { startMs: 400_000, title: 'From Haarlem to Paris', segmentKey: 'T1' },
    { startMs: 408_000, title: 'The Mississippi Bubble', segmentKey: 'S2' },
    { startMs: 700_000, title: 'Across the Channel', segmentKey: 'T2' },
    { startMs: 712_000, title: 'The South Sea Company', segmentKey: 'S3' },
    { startMs: 1_000_000, title: 'Conclusion', segmentKey: 'CONCLUSION' },
  ];

  it('folds each transition into the story after it, so no chapter is a 5–15 s bridge', () => {
    expect(episodeChapters(cut, 1_060_000)).toEqual([
      { startMs: 0, title: 'Cold open' },
      { startMs: 40_000, title: 'Introduction' },
      { startMs: 95_000, title: 'The Tulip Crash' },
      { startMs: 400_000, title: 'The Mississippi Bubble' },
      { startMs: 700_000, title: 'The South Sea Company' },
      { startMs: 1_000_000, title: 'Conclusion' },
    ]);
    // Chapters the assembler already folded pass through unchanged.
    const folded = cut.filter((c) => !c.segmentKey.startsWith('T'));
    expect(episodeChapters(folded, 1_060_000).map((c) => c.title)).toEqual(['Cold open', 'Introduction', 'The Tulip Crash', 'The Mississippi Bubble', 'The South Sea Company', 'Conclusion']);
  });

  it('opens an episode that opens on its title (SW-033) with one chapter, "Intro" at 0:00, for the title flash and the intro', () => {
    const flash = [{ startMs: 0, title: 'Cold open', segmentKey: 'COLD_OPEN' }, { startMs: 4_000, title: 'Introduction', segmentKey: 'INTRO' }, ...cut.slice(2).map((c) => ({ ...c, startMs: c.startMs - 71_000 }))];
    expect(episodeChapters(flash, 989_000, 'TITLE_FLASH')).toEqual([
      { startMs: 0, title: OPENING_CHAPTER_TITLE },
      { startMs: 24_000, title: 'The Tulip Crash' },
      { startMs: 329_000, title: 'The Mississippi Bubble' },
      { startMs: 629_000, title: 'The South Sea Company' },
      { startMs: 929_000, title: 'Conclusion' },
    ]);
    expect(OPENING_CHAPTER_TITLE).toBe('Intro');
    // A teaser episode's chapters are as before.
    expect(episodeChapters(cut, 1_060_000, 'TEASER')).toEqual(episodeChapters(cut, 1_060_000));
    // An assembler that already folded the opening into one chapter: still one "Intro" at 0:00.
    expect(episodeChapters([{ startMs: 0, title: 'Intro', segmentKey: 'COLD_OPEN' }, ...flash.slice(2)], 989_000, 'TITLE_FLASH')[0]).toEqual({ startMs: 0, title: 'Intro' });
  });

  it("keeps YouTube's rules: a transition with no story after it folds into the one before, a last chapter under 10 s goes", () => {
    const tail = [...cut.slice(0, 5), { startMs: 990_000, title: 'Bridge', segmentKey: 'T2' }];
    expect(episodeChapters(tail, 1_000_000).map((c) => c.title)).toEqual(['Cold open', 'Introduction', 'The Tulip Crash', 'The Mississippi Bubble']);
    expect(episodeChapters(cut, 1_005_000).at(-1)).toEqual({ startMs: 700_000, title: 'The South Sea Company' });
    expect(episodeChapters(cut.slice(0, 2), 100_000)).toEqual([]);
  });

  it('groups the sources under each story, and fits the upload by dropping sources, never cutting a line', () => {
    const base = { lead: 'Three bubbles, one lesson.', summary: 'Tulips, paper money and a sea that was never sailed.', chapters: [{ startMs: 0, title: 'Cold open' }], music: ['Track by Artist'], fiction: [] };
    const d = composeEpisodeDescription({ ...base, sources: [{ story: 'The Tulip Crash', lines: ['Goldgar, Tulipmania'] }, { story: 'The Mississippi Bubble', lines: ['Murphy, John Law: https://example.org/law'] }] }, { disclosureLine: 'Made with AI-assisted tools.' });
    expect(d).toMatch(/^Three bubbles, one lesson\.\n\nTulips/);
    expect(d).toContain('Sources\nThe Tulip Crash\n- Goldgar, Tulipmania\n\nThe Mississippi Bubble\n- Murphy, John Law: https://example.org/law');
    expect(d).toMatch(/Music\n- Track by Artist\n\nMade with AI-assisted tools\.$/);
    const long = Array.from({ length: 5 }, (_, i) => ({ story: `Story ${i + 1}`, lines: Array.from({ length: 5 }, (_, j) => `A source with a long title ${i}-${j}: https://example.org/${'x'.repeat(200)}`) }));
    const fitted = composeEpisodeDescription({ ...base, sources: long }, { disclosureLine: 'Made with AI-assisted tools.' });
    expect(fitted.length).toBeLessThanOrEqual(4900);
    expect(fitted.endsWith('Made with AI-assisted tools.')).toBe(true);
    for (const line of fitted.split('\n').filter((l) => l.startsWith('- A source'))) expect(line).toMatch(/x{200}$/);
  });

  // KI-930: what the platform refuses or counts otherwise.
  const bytes = (s: string) => Buffer.byteLength(s, 'utf8');
  const disclosure = { disclosureLine: 'Made with AI-assisted tools.' };
  const tail = 'Music\n- “Night Watch” by A. Player (CC BY 4.0)\n- Track by Artist\n\nPieter is an invented character, a guide through the story; everyone else is from the record.\n\nMade with AI-assisted tools.';
  const withTail = { music: ['“Night Watch” by A. Player (CC BY 4.0)', 'Track by Artist'], fiction: ['Pieter'] };

  it('cleans every piece: a source titled "Home > History > The <i>Vasa</i>" goes out without < or >', () => {
    const d = composeEpisodeDescription(
      {
        lead: 'A ship <sank> in 1628.',
        summary: 'It sailed 1,300 m\u0007 > and no further.',
        chapters: [{ startMs: 0, title: 'Intro' }, { startMs: 60_000, title: 'The <Vasa>' }],
        sources: [{ story: 'The <Vasa>', lines: ['Home > History > The <i>Vasa</i>: https://example.org/vasa', '\u0000'] }],
        music: ['Track <one> by Artist'],
        fiction: ['Pieter <the> clerk'],
      },
      { disclosureLine: 'Made with <AI-assisted> tools.' },
    );
    expect(d).not.toMatch(/[<>\u0000-\u0008\u000B-\u001F]/);
    expect(d).toContain('Sources\nThe ‹Vasa›\n- Home › History › The ‹i›Vasa‹/i›: https://example.org/vasa\n\nMusic');
    expect(d).toContain('A ship ‹sank› in 1628.\n\nIt sailed 1,300 m › and no further.\n\nChapters\n0:00 Intro\n1:00 The ‹Vasa›');
    expect(d.endsWith('Music\n- Track ‹one› by Artist\n\nPieter ‹the› clerk is an invented character, a guide through the story; everyone else is from the record.\n\nMade with ‹AI-assisted› tools.')).toBe(true);
  });

  it('fits the upload in bytes, not characters: curly quotes and dashes take three each', () => {
    // 4,880 characters with 60 curly quotes and dashes: 5,000 bytes, which the platform refuses.
    const summary = `${'“Tulips” — a mania. '.repeat(20)}${'word '.repeat(880)}`;
    const lead = 'x'.repeat(4880 - summary.length - 'Made with AI-assisted tools.'.length - 4);
    const args = { lead, summary: summary.trimEnd(), chapters: [], sources: [], music: [], fiction: [] };
    const before = [lead, summary.trimEnd(), disclosure.disclosureLine].join('\n\n');
    expect(before.length).toBeLessThanOrEqual(4900);
    expect(bytes(before)).toBeGreaterThan(4900);
    const d = composeEpisodeDescription(args, disclosure);
    expect(bytes(d)).toBeLessThanOrEqual(4900);
    expect(d).not.toContain('\uFFFD');
    expect(d.endsWith('…\n\nMade with AI-assisted tools.')).toBe(true);
    // Sources are dropped by their size in bytes too: each of these lines is 100 characters and 298 bytes.
    const heavy = Array.from({ length: 4 }, (_, i) => ({ story: `Story ${i + 1}`, lines: Array.from({ length: 5 }, (_, j) => `${i}${j}${'—'.repeat(98)}`) }));
    const fitted = composeEpisodeDescription({ lead: 'Lead.', summary: 'Summary.', chapters: [], sources: heavy, music: [], fiction: [] }, disclosure);
    expect(bytes(fitted)).toBeLessThanOrEqual(4900);
    // By characters all twenty would have gone out (about 2,100 characters); by bytes the same number is kept a story.
    const kept = fitted.split('\n').filter((l) => l.startsWith('- ')).length;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(20);
    expect(kept % 4).toBe(0);
    expect(bytes(composeEpisodeDescription({ lead: 'Lead.', summary: 'Summary.', chapters: [], sources: heavy.map((g) => ({ ...g, lines: g.lines.slice(0, kept / 4 + 1) })), music: [], fiction: [] }, disclosure))).toBe(bytes(fitted));
    for (const line of fitted.split('\n').filter((l) => l.startsWith('- '))) expect(line).toMatch(/^- \d\d—{98}$/);
  });

  it('keeps the tail whole when a long summary alone is too long: the summary is shortened, at a word', () => {
    const summary = Array.from({ length: 1200 }, (_, i) => `word${i}`).join(' ');
    const chapters = [{ startMs: 0, title: 'Intro' }, { startMs: 90_000, title: 'The Tulip Crash' }, { startMs: 600_000, title: 'The Mississippi Bubble' }];
    const d = composeEpisodeDescription({ lead: 'Three bubbles, one lesson.', summary, chapters, sources: [], ...withTail }, disclosure);
    expect(bytes(d)).toBeLessThanOrEqual(4900);
    expect(bytes(d)).toBeGreaterThan(4880);
    // The music credits, the fiction note and the disclosure line are all there, as is every chapter.
    expect(d.endsWith(`\n\nChapters\n0:00 Intro\n1:30 The Tulip Crash\n10:00 The Mississippi Bubble\n\n${tail}`)).toBe(true);
    // The summary ends at a whole word, with an ellipsis.
    const said = d.split('\n\n')[1]!;
    expect(said).toMatch(/^word0 word1 .* word\d+…$/);
    expect(summary.startsWith(said.slice(0, -1))).toBe(true);
    expect(summary[said.length - 1]).toBe(' ');
    // With sources too, the sources go first and the tail still stays.
    const sources = [{ story: 'The Tulip Crash', lines: ['Goldgar, Tulipmania'] }];
    const both = composeEpisodeDescription({ lead: 'Three bubbles, one lesson.', summary, chapters, sources, ...withTail }, disclosure);
    expect(both).toBe(d);
  });

  it('keeps the disclosure line and the credits even when nothing else fits', () => {
    const credits = Array.from({ length: 30 }, (_, i) => `Track ${i} by an artist with a long name, under a licence that asks for this line (CC BY 4.0) ${'x'.repeat(40)}`);
    const d = composeEpisodeDescription({ lead: 'L'.repeat(3000), summary: 'S'.repeat(3000), chapters: [{ startMs: 0, title: 'Intro' }], sources: [], music: credits, fiction: [] }, disclosure);
    expect(bytes(d)).toBeLessThanOrEqual(4900);
    for (const c of credits) expect(d).toContain(`- ${c}`);
    expect(d.endsWith('\n\nMade with AI-assisted tools.')).toBe(true);
    // Credits that could never fit, even alone: as many whole lines as fit, and the disclosure line.
    const many = Array.from({ length: 60 }, (_, i) => `Track ${i} ${'y'.repeat(100)}`);
    const most = composeEpisodeDescription({ lead: `The lead of the episode ${'z'.repeat(300)}`, summary: 'Summary', chapters: [{ startMs: 0, title: 'Intro' }], sources: [], music: many, fiction: [] }, disclosure);
    expect(bytes(most)).toBeLessThanOrEqual(4900);
    expect(most.endsWith('\n\nMade with AI-assisted tools.')).toBe(true);
    const credited = most.split('\n').filter((l) => l.startsWith('- '));
    expect(credited.length).toBeGreaterThan(30);
    credited.forEach((line, i) => expect(line).toBe(`- Track ${i} ${'y'.repeat(100)}`));
    // Before the credits: the lead shortened at a word (or gone), then the chapters (or gone). Never half a word.
    const top = most.slice(0, most.indexOf('Music\n'));
    expect(top).toMatch(/^(The( lead| of| the| episode)*…\n\n)?(Chapters\n0:00 Intro\n\n)?$/);
  });

  it('keeps the summary when the chapters have to go: the lead whole, the summary shortened to the room it leaves (review)', () => {
    // Credits of about 2,700 bytes and chapters of about 2,900: the chapters do not fit before the tail at all.
    const credits = Array.from({ length: 20 }, (_, i) => `Track ${i} by an artist with a long name, under a licence that asks for this line (CC BY 4.0) ${'x'.repeat(40)}`);
    const chapters = Array.from({ length: 60 }, (_, i) => ({ startMs: i * 60_000, title: `Chapter ${i}: ${'c'.repeat(30)}` }));
    const tailOf = `Music\n${credits.map((c) => `- ${c}`).join('\n')}\n\nPieter is an invented character, a guide through the story; everyone else is from the record.\n\nMade with AI-assisted tools.`;
    expect(bytes(tailOf) + bytes(`Chapters\n${chapters.map((c) => `0:00 ${c.title}`).join('\n')}`)).toBeGreaterThan(4900);
    const lead = 'Three bubbles, one lesson.';
    const summary = Array.from({ length: 600 }, (_, i) => `word${i}`).join(' ');
    const composers = [
      (said: string, opening = lead) => composeEpisodeDescription({ lead: opening, summary: said, chapters, sources: [], music: credits, fiction: ['Pieter'] }, disclosure),
      (said: string, opening = lead) => composeDescription({ lead: opening, summary: said, chapters, sources: [], music: credits, fiction: ['Pieter'] }, disclosure),
    ];
    for (const compose of composers) {
      const d = compose(summary);
      expect(bytes(d)).toBeLessThanOrEqual(4900);
      // The tail whole and last, the chapters gone, the lead whole and first.
      expect(d.endsWith(`\n\n${tailOf}`)).toBe(true);
      expect(d).not.toContain('Chapters');
      expect(d.startsWith(`${lead}\n\nword0 word1 `)).toBe(true);
      // The summary fills the room that is left, to a whole word and an ellipsis. It was dropped whole, and the
      // description went out as the lead and the tail with two thousand bytes to spare.
      const said = d.split('\n\n')[1]!;
      expect(said).toMatch(/^word0 word1 .* word\d+…$/);
      expect(summary.startsWith(said.slice(0, -1))).toBe(true);
      expect(summary[said.length - 1]).toBe(' ');
      expect(bytes(d)).toBeGreaterThan(4900 - 16);
      // A summary that fits goes whole.
      expect(compose('A short summary.')).toBe(`${lead}\n\nA short summary.\n\n${tailOf}`);
      // Where the lead itself does not fit before the tail it is shortened, as before, and no summary follows it.
      const longLead = compose('A short summary.', `Lead ${'z'.repeat(40)} `.repeat(60).trim());
      expect(longLead).toMatch(/^Lead z+ Lead z+ /);
      expect(longLead.endsWith(`…\n\n${tailOf}`)).toBe(true);
      expect(longLead).not.toContain('A short summary.');
      expect(bytes(longLead)).toBeLessThanOrEqual(4900);
    }
  });

  it('counts the music credits that could not fit, for the note the owner reads in the package (review)', () => {
    expect(creditsLeftOut({ music: ['Song by Artist'], fiction: ['Thijs'] }, disclosure)).toBe(0);
    expect(notesWithCredits(['The backwards clock is the strongest image.'], { music: ['Song by Artist'], fiction: [] }, disclosure)).toEqual(['The backwards clock is the strongest image.']);
    // Credits that could never fit, even alone: the last ones are left out, and that many are counted.
    const many = Array.from({ length: 60 }, (_, i) => `Track ${i} ${'y'.repeat(100)}`);
    const left = creditsLeftOut({ music: many, fiction: ['Thijs'] }, disclosure);
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(30);
    for (const d of [
      composeDescription({ lead: 'Lead.', summary: 'Summary.', chapters: [], sources: [], music: many, fiction: ['Thijs'] }, disclosure),
      composeEpisodeDescription({ lead: 'Lead.', summary: 'Summary.', chapters: [], sources: [], music: many, fiction: ['Thijs'] }, disclosure),
    ]) {
      expect(bytes(d)).toBeLessThanOrEqual(4900);
      expect(d.split('\n').filter((l) => l.startsWith('- '))).toEqual(many.slice(0, many.length - left).map((m) => `- ${m}`));
      expect(d.endsWith('Thijs is an invented character, a guide through the story; everyone else is from the record.\n\nMade with AI-assisted tools.')).toBe(true);
    }
    // The owner is told in the package's notes, first of them (an episode's are cut to twelve: this one always stays).
    const note = `The description had no room for every music credit: the last ${left} were left out. Check what the music’s licence asks for before you publish.`;
    expect(notesWithCredits(['A note.'], { music: many, fiction: ['Thijs'] }, disclosure)).toEqual([note, 'A note.']);
    expect(creditsLeftOutNote(1)).toBe('The description had no room for every music credit: the last one was left out. Check what the music’s licence asks for before you publish.');
    // An episode's later cut takes over the notes of the package before it. That package's note is not said again of a
    // description it is not true of: it is replaced by this one's, or dropped where every credit now fits.
    const carried = ['A note.', creditsLeftOutNote(2), 'Another note.'];
    expect(notesWithCredits(carried, { music: many, fiction: ['Thijs'] }, disclosure)).toEqual([note, 'A note.', 'Another note.']);
    expect(notesWithCredits(carried, { music: ['Song by Artist'], fiction: [] }, disclosure)).toEqual(['A note.', 'Another note.']);
    // One credit too many is one left out.
    const kept = many.slice(0, many.length - left);
    expect(creditsLeftOut({ music: kept, fiction: ['Thijs'] }, disclosure)).toBe(0);
    expect(creditsLeftOut({ music: [...kept, many[kept.length]!], fiction: ['Thijs'] }, disclosure)).toBe(1);
  });

  it('says in the same place that a track’s credit could not be looked up (KI-989)', () => {
    const one = 'The credit of some of the music could not be looked up: one track is no longer in the music library. Check what the music’s licence asks for before you publish.';
    expect(creditsNotFoundNote(1)).toBe(one);
    expect(notesWithCredits(['A note.', creditsNotFoundNote(2)], { music: [], fiction: [], notFound: 1 }, disclosure)).toEqual([one, 'A note.']);
    // Of an earlier package: not said again of a description that names every credit.
    expect(notesWithCredits(['A note.', one], { music: ['Song by Artist'], fiction: [], notFound: 0 }, disclosure)).toEqual(['A note.']);
    // Gate 2's page shows the credits notes alone, both where there are two.
    expect(creditsNoteOf(['A note.'])).toBeNull();
    expect(creditsNoteOf([creditsLeftOutNote(2), one, 'A note.'])).toBe(`${creditsLeftOutNote(2)} ${one}`);
  });

  it('reads which tracks play in the presenter’s parts from their files, each once (KI-989)', () => {
    const part = (...ids: string[]) => ({ role: 'segment', report: { music: { cues: ids.map((trackId) => ({ trackId, startMs: 0, endMs: 4000, role: 'sting', tone: 'WONDER' })) } } });
    expect(presenterTrackIds([part('a', 'b'), part(), part('b', 'c')])).toEqual(['a', 'b', 'c']);
    // The title flash has sounds and no music; a part that is not made yet has no file; an old file has no report.
    expect(presenterTrackIds([{ report: { music: null } }, { report: {} }, {}, null, undefined, 'x', { report: { music: { cues: [{ startMs: 0 }] } } }])).toEqual([]);
  });

  it('offers titles as the platform takes them', () => {
    const out = EpisodePackageOutput.parse({
      titles: [...Array.from({ length: EPISODE_TITLE_OPTIONS - 1 }, (_, i) => ({ text: `A plain title ${i}`, claimKeys: ['C1'] })), { text: 'Home > History > The <i>Vasa</i>', claimKeys: ['C1'] }],
      lead: 'A lead that is long enough to pass as a lead for the episode.',
      summary: 'A summary that is long enough to pass as a summary for the episode, with a little more to be safe about any minimum.',
      thumbnails: [{ layout: 'subject-dominant', text: 'IT SANK', claimKeys: ['C1'], story: 'S1', mascotPose: null }],
      tags: ['history', 'ships'],
      notes: [],
    });
    const titles = optionsOf(out, 1).filter((o) => o.kind === 'title').map((o) => o.text);
    expect(titles).toHaveLength(EPISODE_TITLE_OPTIONS);
    expect(titles.at(-1)).toBe('Home › History › The ‹i›Vasa‹/i›');
    expect(titles.slice(0, 2)).toEqual(['A plain title 0', 'A plain title 1']);
  });
});

describe("an episode's proposed date", () => {
  const at = (iso: string) => new Date(iso);
  it('is the earliest 17:00 UTC at least 48 h ahead', () => {
    expect(proposeSchedule({ lastPublishAt: null }, at('2026-12-04T10:00:00Z')).publishAt).toBe('2026-12-06T17:00:00.000Z');
    expect(proposeSchedule({ lastPublishAt: null }, at('2026-12-04T17:00:00Z')).publishAt).toBe('2026-12-06T17:00:00.000Z');
    expect(proposeSchedule({ lastPublishAt: null }, at('2026-12-04T17:00:01Z')).publishAt).toBe('2026-12-07T17:00:00.000Z');
    expect(proposeSchedule({ lastPublishAt: null }, at('2026-12-04T23:30:00Z')).publishAt).toBe('2026-12-07T17:00:00.000Z');
  });

  it("and at least 72 h after the channel's last publication", () => {
    const p = proposeSchedule({ lastPublishAt: at('2026-12-07T17:00:00Z') }, at('2026-12-04T10:00:00Z'));
    expect(p.publishAt).toBe('2026-12-10T17:00:00.000Z');
    expect(p.rule).toMatch(/48 h ahead, and at least 72 h after the channel's last publication \(2026-12-07T17:00:00.000Z\)/);
    expect(proposeSchedule({ lastPublishAt: at('2026-12-07T18:00:00Z') }, at('2026-12-04T10:00:00Z')).publishAt).toBe('2026-12-11T17:00:00.000Z');
    // A publication long ago changes nothing.
    expect(proposeSchedule({ lastPublishAt: at('2026-11-01T17:00:00Z') }, at('2026-12-04T10:00:00Z')).publishAt).toBe('2026-12-06T17:00:00.000Z');
  });
});

describe("an episode's thumbnails", () => {
  const solid = async (hex: string) => new Uint8Array(await sharp({ create: { width: 1920, height: 1080, channels: 3, background: hex } }).png().toBuffer());
  const raw = async (png: Uint8Array) => sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const px = (img: { data: Buffer; info: { width: number } }, x: number, y: number) => [...img.data.subarray((y * img.info.width + x) * 4, (y * img.info.width + x) * 4 + 3)];

  it('takes the key art from the best-scored scene before the payoff (else a third of the way in)', () => {
    const report = {
      durationMs: 300_000,
      scenes: { list: [{ id: 'a', startMs: 0, endMs: 60_000 }, { id: 'b', startMs: 60_000, endMs: 120_000 }, { id: 'c', startMs: 120_000, endMs: 180_000 }, { id: 'd', startMs: 250_000, endMs: 300_000 }] },
      look: { scenes: [{ id: 'a', score: 7 }, { id: 'b', score: 8.5 }, { id: 'c', score: 8.5 }, { id: 'd', score: 10 }] },
    };
    // d is the best but plays in the last fifth (the payoff); b and c tie and the earlier wins.
    expect(keyArtMoment(report)).toEqual({ atMs: 90_000, sceneId: 'b', score: 8.5 });
    expect(keyArtMoment({ durationMs: 300_000 })).toEqual({ atMs: 100_000, sceneId: null, score: null });
    expect(keyArtMoment(null)).toEqual({ atMs: 0, sceneId: null, score: null });
  });

  it('draws the three layouts at 1280×720 in the channel font, colours and accent bar', async () => {
    const art = await solid('#3a6ea5');
    for (const layout of ['subject-dominant', 'mascot-reaction', 'character-side'] as const) {
      const t = await composeEpisodeThumbnail({ layout, keyArt: art, mascotPose: POSE, text: 'it was a scam' }, SAY_WHAT_STYLE);
      const meta = await sharp(t.png).metadata();
      expect([meta.width, meta.height, meta.format]).toEqual([1280, 720, 'png']);
      const img = await raw(t.png);
      let gold = 0;
      let accent = 0;
      for (let i = 0; i < img.data.length; i += 4) {
        const [r, g, b] = [img.data[i]!, img.data[i + 1]!, img.data[i + 2]!];
        if (r > 240 && g > 200 && g < 225 && b < 30) gold++;
        if (Math.abs(r - 0xe5) < 6 && Math.abs(g - 0x39) < 6 && Math.abs(b - 0x35) < 6) accent++;
      }
      expect(gold, layout).toBeGreaterThan(2000);
      expect(accent, layout).toBeGreaterThan(1000);
      // The presenter in the two layouts that have one, never in subject-dominant.
      expect(!!t.mascot, layout).toBe(layout !== 'subject-dominant');
    }
    // No key art: the channel's background.
    const bare = await raw((await composeEpisodeThumbnail({ layout: 'subject-dominant', keyArt: null, mascotPose: null, text: 'broke' }, SAY_WHAT_STYLE)).png);
    expect(px(bare, 10, 10)).toEqual([0x0b, 0x0b, 0x0e]);
  });

  it('puts the presenter on the right third for mascot-reaction, at 720 px, with the sticker halo on the near-black panel', async () => {
    const t = await composeEpisodeThumbnail({ layout: 'mascot-reaction', keyArt: await solid('#c8a060'), mascotPose: POSE, text: 'it was a scam' }, SAY_WHAT_STYLE);
    const m = t.mascot!;
    expect(m.left).toBeGreaterThanOrEqual(Math.round((1280 * 2) / 3));
    expect(m.left + m.width).toBeLessThanOrEqual(1280);
    expect(m.top + m.height).toBe(720);
    expect(m.height).toBeGreaterThan(600);
    expect(m.halo).toBe(true);
    // Row by row, the first thing met coming in from the panel (past its antialiased edge) is the white halo, not the figure's ink.
    const img = await raw(t.png);
    const isWhite = (x: number, y: number) => Math.min(...px(img, x, y)) > 200;
    let rows = 0;
    let white = 0;
    for (let y = m.top + 20; y < m.top + m.height - 20; y += 7) {
      for (let x = m.left; x < m.left + m.width; x++) {
        const [r, g, b] = px(img, x, y);
        if (Math.max(Math.abs(r! - 0x0b), Math.abs(g! - 0x0b), Math.abs(b! - 0x0e)) > 40) {
          rows++;
          if ([0, 1, 2].some((d) => isWhite(x + d, y))) white++;
          break;
        }
      }
    }
    expect(rows).toBeGreaterThan(50);
    expect(white / rows).toBeGreaterThan(0.8);
  });

  it('draws the presenter exactly as its vector file rasterises, small in the corner, with no halo on a bright picture', async () => {
    const t = await composeEpisodeThumbnail({ layout: 'character-side', keyArt: await solid('#f0f0f0'), mascotPose: POSE, text: 'it was a scam' }, SAY_WHAT_STYLE);
    const m = t.mascot!;
    expect(m.halo).toBe(false);
    expect(m.left + m.width).toBe(1280 - 24);
    expect(m.height).toBeLessThan(720 * 0.6);
    // The same file rasterised on its own: every opaque pixel of it is in the thumbnail, unchanged.
    const canvas = await sharp(POSE, { density: (72 * Math.round(720 * 0.56)) / 1400 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const opaque: [number, number][] = [];
    let [fx, fy] = [Infinity, Infinity];
    for (let y = 0; y < canvas.info.height; y++)
      for (let x = 0; x < canvas.info.width; x++) {
        const a = canvas.data[(y * canvas.info.width + x) * 4 + 3]!;
        if (a > 0) [fx, fy] = [Math.min(fx, x), Math.min(fy, y)];
        if (a === 255) opaque.push([x, y]);
      }
    const sample = opaque.filter((_, i) => i % Math.ceil(opaque.length / 400) === 0);
    const img = await raw(t.png);
    // The figure sits in its box at the halo's reach from the box's corner: find that offset, then every pixel matches.
    let matched = false;
    for (let dx = 0; dx <= 40 && !matched; dx++)
      for (let dy = 0; dy <= 40 && !matched; dy++)
        matched = sample.every(([x, y]) => {
          const tx = m.left + x - (fx - dx);
          const ty = m.top + y - (fy - dy);
          return tx >= 0 && ty >= 0 && tx < 1280 && ty < 720 && px(img, tx, ty).join() === px(canvas, x, y).join();
        });
    expect(sample.length).toBeGreaterThan(300);
    expect(matched).toBe(true);
    // On a near-black picture it wears the halo.
    expect((await composeEpisodeThumbnail({ layout: 'character-side', keyArt: await solid('#101014'), mascotPose: POSE, text: 'it was a scam' }, SAY_WHAT_STYLE)).mascot!.halo).toBe(true);
  });
});

describe("the episode Packager's brief", () => {
  it('asks for claim keys, honest curiosity and the channel layouts, never a count of stories', () => {
    const system = episodePackageSystemPrompt({ identity: HISTORY_ECONOMICS_PROFILE.identity, editorial: HISTORY_ECONOMICS_PROFILE.editorial, thumbnail: { ...HISTORY_ECONOMICS_PROFILE.thumbnail, layouts: ['subject-dominant', 'mascot-reaction', 'character-side'], maxWords: 4, mascot: 'optional' } });
    expect(system).toContain(`TITLES (exactly ${EPISODE_TITLE_OPTIONS}, best first)`);
    expect(system).toContain('claimKeys');
    expect(system).toContain('never "15 CRAZY STORIES"');
    expect(system).toMatch(/THUMBNAILS \(exactly 3, one per layout: subject-dominant: .*; mascot-reaction: .*; character-side: /);
    expect(system).toContain('two to four huge words');
    const prompt = episodePackagePrompt({
      theme: 'Bubbles',
      logline: 'Three manias, one lesson.',
      channel: 'Say What?',
      stories: [{ key: 'S1', title: 'The Tulip Crash', claims: [{ key: 'S1:C001', statement: STATEMENTS.bulb, verdict: 'ESTABLISHED', said: true }, { key: 'S1:C002', statement: STATEMENTS.buyers, verdict: 'PROBABLE', said: true }], payoff: ['S1:C002'] }],
      coldOpen: 'A bulb for a house.',
      recentTitles: ['The Coffee Ban'],
      dropped: [{ kind: 'title', text: 'Why John Law Fled France', reason: 'It cites S2:C009, which the episode never says' }],
    });
    expect(prompt).toContain('- S1: The Tulip Crash\n  - S1:C001 [ESTABLISHED] In February 1637');
    expect(prompt).toContain('S1:C002 [PROBABLE · PAYOFF]');
    expect(prompt).toContain('RECENT TITLES ON THE CHANNEL (never repeat one):\n- The Coffee Ban');
    expect(prompt).toMatch(/REPAIR: .*\n- title "Why John Law Fled France": It cites S2:C009/);
  });

  it('parses the answer, cutting extra options instead of failing', () => {
    const out = EpisodePackageOutput.parse({
      titles: Array.from({ length: 7 }, (_, i) => ({ text: `Title number ${i + 1}`, claimKeys: ['S1:C001'] })),
      lead: 'A bulb for a house, and then nothing.',
      summary: 'Three stories of money that was not there.',
      thumbnails: Array.from({ length: 4 }, () => ({ layout: 'subject-dominant', text: 'IT WAS A SCAM', claimKeys: ['S1:C001'], story: 'S1', mascotPose: null })),
      tags: ['tulips'],
      notes: [],
    });
    expect(out.titles).toHaveLength(EPISODE_TITLE_OPTIONS);
    expect(out.thumbnails).toHaveLength(3);
  });
});
