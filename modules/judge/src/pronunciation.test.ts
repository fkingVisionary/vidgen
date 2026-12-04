import { describe, expect, it } from 'vitest';
import {
  PRONUNCIATION_BATCH,
  PRONUNCIATION_CONFIDENCE,
  PRONUNCIATION_ESTIMATE_USD,
  PRONUNCIATION_TASK,
  PRONUNCIATION_TRIES,
  PronunciationOutput,
  decidePronunciations,
  pronunciationBatchKey,
  pronunciationCardKey,
  pronunciationCardMessage,
  pronunciationPrompt,
  pronunciationSystemPrompt,
  sentencesWith,
  type PendingPronunciation,
} from './pronunciation.ts';
import { namesAsked } from './testing.ts';

/**
 * The pronunciation pass, the pure part (docs/design/ANTHOLOGY_EPISODES.md §6.6): what the model is asked, and how
 * code decides on its answers. The pass against the database: pronunciation.int.test.ts.
 */

const asked = [
  { id: 'p1', term: 'Frau Troffea' },
  { id: 'p2', term: 'Strasbourg' },
  { id: 'p3', term: 'Paracelsus' },
];
const answer = (term: string, o: Partial<PronunciationOutput['terms'][number]> = {}) => ({ term, method: 'DEFAULT' as const, confidence: 0.95, note: 'Known (test).', ...o });

describe('the pronunciation pass decides in code', () => {
  it('is one cheap call for a batch, and approves at 85% or more', () => {
    expect(PRONUNCIATION_TASK).toBe('voice.pronounce');
    expect(PRONUNCIATION_CONFIDENCE).toBe(0.85);
    expect(PRONUNCIATION_ESTIMATE_USD).toBe(0.05);
    expect(PRONUNCIATION_BATCH).toBe(40);
    expect(PRONUNCIATION_TRIES).toBe(2);
  });

  it('approves a name answered once, usably, at or above the bar; leaves the rest with the answer as a suggestion', () => {
    const d = decidePronunciations(asked, {
      terms: [answer('Frau Troffea', { method: 'ALIAS', pronunciation: 'Frow TROFF-ay-ah', confidence: 0.85 }), answer('Strasbourg', { confidence: 0.849 }), answer('Paracelsus', { method: 'IPA', pronunciation: ' ˌpærəˈsɛlsəs ', confidence: 0.97 })],
    });
    expect(d.approve).toEqual([
      { id: 'p1', term: 'Frau Troffea', method: 'ALIAS', pronunciation: 'Frow TROFF-ay-ah', confidence: 0.85, note: 'Known (test).' },
      { id: 'p3', term: 'Paracelsus', method: 'IPA', pronunciation: 'ˌpærəˈsɛlsəs', confidence: 0.97, note: 'Known (test).' },
    ]);
    expect(d.left).toEqual([{ id: 'p2', term: 'Strasbourg', reason: 'the pass is 85% sure, under the 85% it needs', suggestion: { method: 'DEFAULT', pronunciation: null, confidence: 0.849, note: 'Known (test).' } }]);
  });

  it("the voice's own reading never carries a spoken form, whatever the model adds", () => {
    const d = decidePronunciations([asked[1]!], { terms: [answer('Strasbourg', { method: 'DEFAULT', pronunciation: 'STRAZ-burg' })] });
    expect(d.approve).toEqual([expect.objectContaining({ term: 'Strasbourg', method: 'DEFAULT', pronunciation: null })]);
  });

  it('leaves a name the model did not answer, answered twice, or answered with an alias or IPA that has no spoken form', () => {
    const d = decidePronunciations(asked, { terms: [answer('Strasbourg'), answer('Strasbourg', { method: 'ALIAS', pronunciation: 'STRAZ-burg' }), answer('Paracelsus', { method: 'ALIAS', pronunciation: '  ' })] });
    expect(d.approve).toEqual([]);
    expect(d.left.map((l) => [l.term, l.reason])).toEqual([
      ['Frau Troffea', 'the pass did not answer it'],
      ['Strasbourg', 'the pass answered it more than once'],
      ['Paracelsus', 'the pass gave no spoken form for its alias'],
    ]);
    expect(d.left[0]!.suggestion).toBeNull();
    expect(decidePronunciations([asked[2]!], { terms: [answer('Paracelsus', { method: 'IPA', pronunciation: null })] }).left[0]!.reason).toBe('the pass gave no spoken form for its IPA');
  });

  it('ignores answers for names it did not ask about, and matches a name by its exact written form', () => {
    const d = decidePronunciations([asked[0]!], { terms: [answer('Somebody Else'), answer('frau troffea')] });
    expect(d.approve).toEqual([]);
    expect(d.left).toEqual([{ id: 'p1', term: 'Frau Troffea', reason: 'the pass did not answer it', suggestion: null }]);
  });

  it('takes the bar it is given', () => {
    expect(decidePronunciations([asked[1]!], { terms: [answer('Strasbourg', { confidence: 0.6 })] }, 0.5).approve).toHaveLength(1);
    expect(decidePronunciations([asked[1]!], { terms: [answer('Strasbourg', { confidence: 0.95 })] }, 0.99).left).toHaveLength(1);
  });
});

describe('what the pass is asked', () => {
  it('finds the sentences that say a name: whole words, any case, at most two', () => {
    const text = 'In July 1518 Frau Troffea began to dance. Nobody in Strasbourg could stop her!\nStrasbourgers watched. By August frau troffea was not alone… Frau Troffea danced on.';
    expect(sentencesWith(text, 'Frau Troffea')).toEqual(['In July 1518 Frau Troffea began to dance.', 'By August frau troffea was not alone…']);
    expect(sentencesWith(text, 'Strasbourg')).toEqual(['Nobody in Strasbourg could stop her!']);
    expect(sentencesWith(text, 'Frau Troffea', 5)).toHaveLength(3);
    expect(sentencesWith(text, 'Paracelsus')).toEqual([]);
    // A name with characters a pattern would read: taken literally.
    expect(sentencesWith('The firm of Smith (& Sons) closed. Nothing else.', 'Smith (& Sons)')).toEqual(['The firm of Smith (& Sons) closed.']);
    // Letters of other alphabets bound a word too.
    expect(sentencesWith('Émile Zolà wrote. Zolàs did not.', 'Zolà')).toEqual(['Émile Zolà wrote.']);
  });

  it('lists every name once with its kind, hint, sentences and research, and asks for the exact written form back', () => {
    const prompt = pronunciationPrompt({
      title: 'The Dancing Plague',
      language: 'en',
      terms: [
        { id: 'p1', term: 'Frau Troffea', kind: 'PERSON', hint: 'frow TROF-ay-uh', sentences: ['In July 1518 Frau Troffea began to dance.'], claims: ['Frau Troffea danced for days in July 1518.'] },
        { id: 'p2', term: 'Strasbourg', kind: 'PLACE', hint: null, sentences: [], claims: [] },
      ],
    });
    expect(prompt).toContain('NARRATION: "The Dancing Plague" (language: en)');
    expect(prompt).toContain('NAMES (2):');
    expect(prompt).toContain('1. "Frau Troffea" (person; the script\'s hint: frow TROF-ay-uh)\n   said in: In July 1518 Frau Troffea began to dance.\n   research: Frau Troffea danced for days in July 1518.');
    expect(prompt).toContain('2. "Strasbourg" (place)');
    expect(namesAsked(prompt)).toEqual(['Frau Troffea', 'Strasbourg']);
    const system = pronunciationSystemPrompt();
    for (const method of ['DEFAULT', 'ALIAS', 'IPA']) expect(system).toContain(`- ${method}:`);
    expect(system).toMatch(/Never raise it to get a name approved/);
  });
});

describe('the keys and the owner card', () => {
  const name = (projectId: string, term: string, o: Partial<PendingPronunciation> = {}): PendingPronunciation => ({ projectId, projectTitle: 'The Dancing Plague', role: 'STORY', language: 'en', pronunciationId: `${projectId}-${term}`, term, kind: 'PERSON', hint: null, status: 'PENDING', reason: 'the pass is 60% sure, under the 85% it needs', suggestion: null, ...o });

  it('keys a batch by its language and names, and a card by its set of names, whatever their order', () => {
    expect(pronunciationBatchKey('en', ['b', 'a', 'a'])).toBe(pronunciationBatchKey('en', ['a', 'b']));
    expect(pronunciationBatchKey('en', ['a', 'b'])).not.toBe(pronunciationBatchKey('nl', ['a', 'b']));
    expect(pronunciationBatchKey('en', ['a', 'b'])).not.toBe(pronunciationBatchKey('en', ['a']));
    const a = name('s1', 'Frau Troffea');
    const b = name('s2', 'Paracelsus');
    expect(pronunciationCardKey([a, b])).toBe(pronunciationCardKey([b, a]));
    expect(pronunciationCardKey([a, b])).not.toBe(pronunciationCardKey([a]));
    // The same name in another member project is another name to decide (entries are per project).
    expect(pronunciationCardKey([a])).not.toBe(pronunciationCardKey([name('s2', 'Frau Troffea')]));
  });

  it('says how many names need the owner, listing every member project', () => {
    expect(pronunciationCardMessage([name('s1', 'Frau Troffea')])).toBe('1 name needs your pronunciation: "The Dancing Plague": Frau Troffea');
    expect(pronunciationCardMessage([name('s1', 'Frau Troffea'), name('s1', 'Strasbourg'), name('f', 'Paracelsus', { role: 'FRAME', projectTitle: 'Episode: the frame' })])).toBe(
      '3 names need your pronunciation: "The Dancing Plague": Frau Troffea, Strasbourg; the episode\'s frame: Paracelsus',
    );
  });
});
