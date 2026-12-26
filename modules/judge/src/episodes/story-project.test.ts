import { SAY_WHAT_PROFILE } from '@docengine/channel';
import { ChannelProfile, formatOf, ownerNoteLine } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { connectiveMidpointsSec } from './running-order.ts';
import { researchBrief, stopsOfNotes, storyAimMinutes, storyTopic } from './story-project.ts';

/** What a commissioned story starts with (KI-972): the length it aims at, the stop of each of the owner's notes, its topic and its research brief. */

const FORMAT = formatOf(ChannelProfile.parse(SAY_WHAT_PROFILE), 'ANTHOLOGY');

describe('the length a new story aims at', () => {
  /** The pilot: four stories of 4–7 minutes in at most 29, with the presenter's opening, links and ending (121.5 s for four stories). */
  const pilot = (writtenSec: number[], toWrite = 4 - writtenSec.length) => storyAimMinutes({ windowMaxSec: 1740, connectiveSec: connectiveMidpointsSec(FORMAT, 4), writtenSec, toWrite, minutes: { min: 4, max: 7 } });

  const cases: [name: string, writtenSec: number[], aim: number | null][] = [
    ['nothing written yet: the format’s own range', [], null],
    ['story 1 runs 7:54: the three others share what is left (6:21 each)', [474], 6],
    ['two stories of 7:54: the last two have 5:35 each', [474, 474], 5],
    ['three stories of 7:54: the last has 3:16, and still aims at no less than a minute over the shortest', [474, 474, 474], 5],
    ['a short first story leaves room for the full 7 minutes', [330], null],
  ];
  it.each(cases)('%s', (_name, writtenSec, aim) => expect(pilot(writtenSec)).toBe(aim));

  it('asks nothing when no story is left to write, or when the window is already past', () => {
    expect(pilot([474, 474, 474, 474], 0)).toBeNull();
    expect(pilot([900, 900], 2)).toBe(5);
  });
});

describe("the stop an owner's note was given at", () => {
  const at = (min: number) => new Date(Date.UTC(2026, 11, 20, 9, min));
  const answer = (kind: string | null, note: string | null, min: number, action = 'CHANGE') => ({ action, kind, note, createdAt: at(min) }) as Parameters<typeof stopsOfNotes>[1][number];
  const stops = (notes: [string, number][], answers: ReturnType<typeof answer>[]) => stopsOfNotes(notes.map(([text, min]) => ({ text, createdAt: at(min) })), answers).map((n) => n.stop);

  it('is that of the answer with the same words: the script, or the finished video', () => {
    const answers = [answer('first-script', 'Start with the wedding.', 1), answer('first-watch', 'His arms look stiff.', 9)];
    expect(stops([['Start with the wedding.', 1], ['His arms look stiff.', 9]], answers)).toEqual(['script', 'watch']);
    expect(stopsOfNotes([{ text: 'Start with the wedding.', createdAt: at(1) }], answers)[0]!.line).toBe(ownerNoteLine('Start with the wedding.'));
  });

  it('names the story it was said about, as the pages number it (KI-1008)', () => {
    const answers = [answer('first-watch', 'His arms look stiff.', 9)];
    const line = (story?: number | null) => stopsOfNotes([{ text: 'His arms look stiff.', createdAt: at(9), ...(story === undefined ? {} : { story }) }], answers)[0];
    expect(line(2)).toEqual({ line: 'The owner said, about story 2: His arms look stiff.', stop: 'watch' });
    expect(line()!.line).toBe('The owner said, about story 1: His arms look stiff.');
    // Said about a story that left the episode since: never another one's number.
    expect(line(null)!.line).toBe('The owner said, about a story that is no longer in the episode: His arms look stiff.');
  });

  it('is not known when no answer has the words, or the answer was to something else', () => {
    expect(stops([['Slower.', 1]], [])).toEqual([null]);
    expect(stops([['Slower.', 1]], [answer('budget', 'Slower.', 1), answer('first-script', 'Slower!', 1), answer('first-script', 'Slower.', 1, 'CONTINUE'), answer(null, 'Slower.', 1), answer('first-script', null, 1)])).toEqual([null]);
  });

  it('the same words said at both stops: each note takes the answer nearest in time', () => {
    const answers = [answer('first-script', 'Slower.', 1), answer('first-watch', 'Slower.', 30)];
    expect(stops([['Slower.', 1], ['Slower.', 30]], answers)).toEqual(['script', 'watch']);
  });

  it('a note keeps the first 4,000 characters of a longer answer, and is still found', () => {
    const long = 'word '.repeat(1000).trim();
    expect(stops([[long.slice(0, 4000), 2]], [answer('first-watch', long, 2)])).toEqual(['watch']);
  });
});

describe("a commissioned story's topic", () => {
  it('is the whole premise when it fits, else its last full sentence', () => {
    expect(storyTopic('  A short premise. ')).toBe('A short premise.');
    const premise = `The town of Halifax woke to a ship on fire in ${'its harbour '.repeat(20)}one morning. Nobody knew what it carried. ${'And then the clerk at the station kept sending his warning. '.repeat(6)}`;
    const topic = storyTopic(premise);
    expect(topic.length).toBeLessThanOrEqual(500);
    expect(topic).toMatch(/warning\.$/);
    expect(premise.startsWith(topic)).toBe(true);
  });

  it('never ends inside a word: a long sentence is cut at its last whole word', () => {
    for (const max of [40, 41, 42, 43, 44, 45, 46, 47, 48]) {
      const topic = storyTopic('A harbour pilot, a burning ship and the telegraph clerk who stayed at his key to the end', max);
      expect(topic.length, `${max}`).toBeLessThanOrEqual(max);
      expect(topic, `${max}`).toMatch(/^A harbour pilot, a burning ship/);
      expect('A harbour pilot, a burning ship and the telegraph clerk who stayed at his key to the end'.split(/[\s,]+/), `${max}`).toContain(topic.replace('…', '').split(' ').at(-1));
    }
    // An abbreviation is not the end of a sentence.
    expect(storyTopic('The surgeon at the infirmary that night was Dr. Black, who had gone home to his supper early', 60)).toBe('The surgeon at the infirmary that night was Dr. Black, who…');
    // Nor is a title a name follows: the sentence before it is, and the name is not lost to it.
    const lead = 'The harbour board met that night. ';
    for (const name of ['Capt. George Meredith', 'Mrs. Ada Smith', 'Gen. John Monash', 'Prof. Ernest Barnes'])
      expect(storyTopic(`${lead}The one chosen was ${name}, who thought it over`, 58), name).toBe('The harbour board met that night.');
    expect(storyTopic(`${lead}He was a captain. The board thought it over for a week`, 58)).toBe(`${lead}He was a captain.`);
    expect(storyTopic('x'.repeat(60), 40)).toBe(`${'x'.repeat(39)}…`);
  });
});

describe('the research brief of a commissioned story', () => {
  it('opens with the event by its own name, then the angle, the evidence notes and the cautions', () => {
    const c = { subjectKey: 'Halifax Explosion 1917', angle: 'The clerk who stayed', evidenceNotes: 'Two museum pages.', risks: [{ kind: 'DISPUTED_FACT', detail: 'The telegram differs between sources.' }, { kind: 'NO_DETAIL' }, null] };
    expect(researchBrief(c)).toEqual(['Event: Halifax Explosion 1917', 'Angle: The clerk who stayed', 'Evidence: Two museum pages.', 'Caution (disputed fact): The telegram differs between sources.']);
    expect(researchBrief({ ...c, risks: 'none' })).toHaveLength(3);
  });
});
