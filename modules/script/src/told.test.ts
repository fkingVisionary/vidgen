import { describe, expect, it } from 'vitest';
import { OWNER_SAID_HEADING, SIBLINGS_HEADING, editorBrief, openingAndClosing, ownerSaid, renderSiblings } from './told.ts';

/** What a script is told besides its architecture and its evidence (KI-972): each thing in its own place. */

const SCRIPT_NOTE = 'The owner said, about story 1: Start with the wedding, not the war.';
const WATCH_NOTE = 'The owner said, about story 1: His arms look stiff in the second scene.';
const metadata = { ownerNotes: [SCRIPT_NOTE, WATCH_NOTE], ownerNoteStops: ['script', 'watch'] };

describe("the owner's notes on another story", () => {
  it('a script note goes under its own heading, a note on the finished video to no writer, and neither into the brief', () => {
    expect(ownerSaid(metadata)).toEqual(['', OWNER_SAID_HEADING, `- ${SCRIPT_NOTE}`]);
    expect(OWNER_SAID_HEADING).toBe('# What the owner said about another story: apply only what is general');
    expect(editorBrief({ notes: undefined, rejection: null, metadata })).toBeNull();
    expect(editorBrief({ notes: 'Shorter.', rejection: null, metadata })).toBe('Shorter.');
  });

  it('a note whose stop is not known stays in the brief, as it always was', () => {
    const before = { ownerNotes: [SCRIPT_NOTE, WATCH_NOTE] };
    expect(ownerSaid(before)).toEqual([]);
    expect(editorBrief({ notes: ' Shorter. ', rejection: null, metadata: before })).toBe(`Shorter.\n${SCRIPT_NOTE}\n${WATCH_NOTE}`);
  });

  it('nothing said: no heading, no brief', () => {
    for (const none of [null, undefined, {}, { ownerNotes: [] }, { ownerNotes: [WATCH_NOTE], ownerNoteStops: ['watch'] }]) {
      expect(ownerSaid(none)).toEqual([]);
      expect(editorBrief({ notes: '  ', rejection: null, metadata: none })).toBeNull();
    }
  });
});

describe('why the last version was turned down', () => {
  const rejection = { version: 3, notes: 'The ending gives nothing back.' };

  it('comes first in the brief, before what was asked for', () => {
    expect(editorBrief({ notes: undefined, rejection, metadata: null })).toBe('Script v3 was turned down by the editor, who said: The ending gives nothing back.');
    expect(editorBrief({ notes: 'And cut the middle.', rejection, metadata: null })).toBe('Script v3 was turned down by the editor, who said: The ending gives nothing back.\nAnd cut the middle.');
  });

  it('is said once: notes that already hold the words are the brief as they are', () => {
    const notes = 'the ending  gives nothing back.\nAlso cut the middle.';
    expect(editorBrief({ notes, rejection, metadata: null })).toBe(notes);
  });
});

describe("the episode's other stories", () => {
  it('are told by their first two and last two sentences, a long one cut short', () => {
    expect(openingAndClosing(['It is 1917. A ship is on fire.', 'Nobody runs.', 'The clerk sends one more message. Then the line goes dead.'])).toEqual({ opens: 'It is 1917. A ship is on fire.', closes: 'The clerk sends one more message. Then the line goes dead.' });
    expect(openingAndClosing(['One sentence only.'])).toEqual({ opens: 'One sentence only.', closes: 'One sentence only.' });
    const long = `It ${'really '.repeat(80)}happened.`;
    expect(openingAndClosing([long]).opens).toHaveLength(300);
    expect(openingAndClosing([long]).opens.endsWith('…')).toBe(true);
  });

  it('are given as style to avoid, never as evidence; no other story, no words', () => {
    expect(renderSiblings([])).toEqual([]);
    const lines = renderSiblings([{ question: 'Why did the clerk stay?', opens: 'It is 1917.', closes: 'The line goes dead.' }, { question: '', opens: 'A bird falls.', closes: 'It never flew again.' }]);
    expect(lines.slice(0, 2)).toEqual(['', SIBLINGS_HEADING]);
    expect(SIBLINGS_HEADING).toBe("# The episode's other stories: style to avoid, not evidence");
    expect(lines[2]).toMatch(/Take no fact from them and never mention them\.$/);
    expect(lines.slice(3)).toEqual(['- Its question: Why did the clerk stay?', '  It opens: It is 1917.', '  It closes: The line goes dead.', '- A story', '  It opens: A bird falls.', '  It closes: It never flew again.']);
  });
});
