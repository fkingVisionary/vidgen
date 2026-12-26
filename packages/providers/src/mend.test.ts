import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { jsonFault, mayMend, mendAnswer, repairJson, storable, storableText, type Mending } from './mend.ts';

/**
 * KI-998: the repairs of a paid answer, one table each. Beside every slip that is put right stands one that must go on
 * being refused: a repair never makes a value up, never closes an answer that was cut off, never chooses between two
 * readings, and never loses a claim without a word.
 */

const parsed = (text: string): unknown => {
  const repaired = repairJson(text);
  if (!repaired) return 'refused';
  try {
    return JSON.parse(repaired.text);
  } catch {
    return 'refused';
  }
};

describe('text that is not JSON', () => {
  it.each<[name: string, text: string, value: unknown]>([
    ['a quoted word, neither quote escaped', '{"t":"He said "yes" and left","n":1}', { t: 'He said "yes" and left', n: 1 }],
    ['one quote of two escaped', '{"t":"He said \\"yes" and left","n":1}', { t: 'He said "yes" and left', n: 1 }],
    ['a quoted word before a comma', '{"t":"He said "yes", then left","n":1}', { t: 'He said "yes", then left', n: 1 }],
    ['two of them', '{"t":"He said "yes", "no" and left","n":1}', { t: 'He said "yes", "no" and left', n: 1 }],
    ['a quoted word at the end', '{"t":"He said "yes"","n":1}', { t: 'He said "yes"', n: 1 }],
    ['a quoted word at the start', '{"t":""Yes" was all he said"}', { t: '"Yes" was all he said' }],
    ['a quoted word before a full stop', '[{"t":"It read "sold"."},{"t":"b"}]', [{ t: 'It read "sold".' }, { t: 'b' }]],
    ['a lone mark (inches)', '{"t":"A 5" pipe","n":1}', { t: 'A 5" pipe', n: 1 }],
    ['a quoted word in a list of texts', '["a","the "blue" door","b"]', ['a', 'the "blue" door', 'b']],
    ['a comma after the last key', '{"a":1,"b":[1,2],}', { a: 1, b: [1, 2] }],
    ['a comma after the last item', '{"a":["x", "y" ,\n ],"b":2}', { a: ['x', 'y'], b: 2 }],
    ['a comma after a last text and its object', '[{"a":"x",},{"a":"y",},]', [{ a: 'x' }, { a: 'y' }]],
    ['a raw line break', '{"t":"one\ntwo"}', { t: 'one\ntwo' }],
    ['a raw tab and a zero character', '{"t":"one\ttwo\u0000"}', { t: 'one\ttwo\u0000' }],
    ['all three', '{"t":"He said "yes"\nand left",}', { t: 'He said "yes"\nand left' }],
    ['a comma and brackets inside a text left alone', '{"t":"[a,] {b,}","n":1,}', { t: '[a,] {b,}', n: 1 }],
  ])('puts right %s', (_name, text, value) => {
    expect(() => JSON.parse(text)).toThrow();
    expect(parsed(text)).toEqual(value);
  });

  it.each<[name: string, text: string]>([
    ['cut off in a text', '{"claims":[{"t":"one"},{"t":"tw'],
    ['cut off between two claims', '{"claims":[{"t":"one"},{"t":"two"}'],
    ['cut off, with a quote not escaped before', '{"claims":[{"t":"the "one" there"},{"t":"two"}'],
    ['a quoted word before a comma in a list: one item or two', '["He said "yes", "no" and left","b"]'],
    ['a lone mark in a list', '["a 5" pipe","b"]'],
    ['half a sentence that reads as an item, with a slip elsewhere', '{"list":["\\"One", "two\\" he said"],"t":"a "b" c"}'],
    ['a comma left out between two texts', '["a" "b"]'],
    ['a comma left out between two keys', '{"a":"x" "b":"y"}'],
    ['a comma left out between two objects', '[{"a":"x"} {"a":"y"}]'],
    ['the quote that ends a text left out', '{"a":"x, "b":"y"}'],
    ['the same in a list', '["a, "b", "c"]'],
    ['the same before an object', '[{"a":"x},{"a":"y"}]'],
    ['the quote that starts a text left out', '["a", b", "c"]'],
    ['an item without quotes', '["a", b, "c"]'],
    ['a key without quotes', '{"a":"x", b: "y", "c":"z"}'],
    ['a key that has lost its first quote', '{"a":"x", b":"y"}'],
    ['a semicolon for a comma', '{"a":"x"; "b":"y"}'],
    ['a comment', '{"a":"x" /* one */, "b":"y"}'],
    ['a quoted heading: a text or a key', '{"a":"x "motive": nobody knew"}'],
    ['words, no JSON', 'Sure! Here you go'],
    ['nothing', ''],
  ])('refuses %s, as before', (_name, text) => {
    expect(() => JSON.parse(text)).toThrow();
    expect(parsed(text)).toBe('refused');
  });

  it('never changes a text without a word: with any one quote, or all of them, not escaped it is the same or refused', () => {
    const said = [
      'The note read "I have a bomb" and nothing else.',
      '"Stop", he said, "or I fire": nobody moved.',
      'He asked for "tea", "milk", and "sugar", in that order.',
      'They called it "the job of the century"',
      'The word (in the "Daily News") was "gone".',
      'A 5" pipe and a 6" one, "both rusty", lay there.',
      'She signed "A. B.", then "C. D.", {twice} [sic "again"].',
    ];
    const count = { same: 0, refused: 0 };
    for (const text of said) {
      const answer = [{ key: 'C001', t: text, list: ['a', text, 'b'], last: 'plain' }, { key: 'C002', t: 'b', list: [], last: text }];
      const good = JSON.stringify(answer);
      const at = [...good.matchAll(/\\"/g)].map((m) => m.index);
      const slips = [good.replaceAll('\\"', '"'), ...at.map((i) => good.slice(0, i) + good.slice(i + 1))];
      for (const slip of slips) {
        const result = parsed(slip);
        if (result === 'refused') count.refused++;
        else {
          expect(result).toEqual(answer);
          count.same++;
        }
      }
    }
    expect(count.same).toBeGreaterThan(count.refused);
  });

  it('says where a text stops being JSON, with some sixty characters around it, whatever the parser says of it', () => {
    const long = 'x'.repeat(400);
    const fault = (text: string) => {
      try {
        JSON.parse(text);
        return 'none';
      } catch (err) {
        return jsonFault(text, err);
      }
    };
    expect(fault(`{"a":"${long} said "yes" twice"}`)).toBe(`at character 414 of 425, near: ${'x'.repeat(23)} said "yes" twice"}`);
    // A character the parser did not expect: it names no position.
    expect(fault(`["${long}",] `)).toMatch(/^at character 405 of 406, near: x{28}",\] $/);
    expect(fault(`{"a":"${long}","b":x,"c":1}`)).toMatch(/^at character 413 of 420, near: x+","b":x,"c":1\}$/);
    expect(fault('{"a":"one\ntwo"}')).toBe('at character 10 of 15, near: {"a":"one\\ntwo"}');
    expect(fault('Sure! Here')).toBe('at character 1 of 10, near: Sure! Here');
    expect(fault('')).toBe('at character 0 of 0, near: nothing');
    expect(fault(`{"a":"${long}`)).toMatch(/^at character 406 of 406, near: x{30}$/);
    // Half a character and a zero character are never shown: the ledger's text column refuses them too.
    expect(fault(`{"a":"\u0000${long}\ud83d`)).not.toMatch(/[\u0000\ud800-\udfff]/u);
    expect(fault(`{"a":x${'\u{1f400}'.repeat(40)}`)).not.toMatch(/\p{Cs}/u);
  });
});

describe('characters the database refuses', () => {
  it.each<[name: string, text: string, stored: string, places: string[]]>([
    ['a letter written as a zero character and its two digits', 'V\u0000e4stberga', 'V\u00e4stberga', ['read as \u00e4 in "V\u00e4stberga"']],
    ['the same in capitals, twice', 'caf\u0000E9 \u0000C9tienne', 'caf\u00e9 \u00c9tienne', ['read as \u00e9 in "caf\u00e9 \u00c9tienn"', 'read as \u00c9 in "caf\u00e9 \u00c9tienne"']],
    ['a zero character alone', 'the\u0000 depot', 'the depot', ['in "the depot"']],
    ['a zero character before other digits', 'the \u00001968 case', 'the 1968 case', ['in "the 1968 cas"']],
    ['half a character', 'the depot \ud83d', 'the depot \ufffd', ['in "e depot \ufffd"']],
    ['both', '\udc00 V\u0000e4st', '\ufffd V\u00e4st', ['read as \u00e4 in "\ufffd V\u00e4st"', 'in "\ufffd V\u00e4st"']],
    // The one reading that can be wrong: told apart by nothing but the words around it, so the note shows them.
    ['a zero character for a space, before two letters that read as digits', 'by the\u0000depot\nat ten', 'by the\u00depot\nat ten', ['read as \u00de in "by the\u00depot\\nat "']],
    ['whole characters, line breaks and tabs left alone', 'a \u{1f400}\n\t\u00e4', 'a \u{1f400}\n\t\u00e4', []],
  ])('%s', (_name, text, stored, places) => {
    expect(storableText(text)).toEqual({ text: stored, places });
  });

  it('cleans every text and key of an answer, says where, and gives an answer without them back as it is', () => {
    const answer = { note: 'V\u0000e4st', list: ['a', { 'k\u0000': 'x\ud83d' }], n: 1, none: null, yes: true };
    expect(storable(answer)).toEqual({
      json: { note: 'V\u00e4st', list: ['a', { k: 'x\ufffd' }], n: 1, none: null, yes: true },
      places: ['note: read as \u00e4 in "V\u00e4st"', 'list.1.a key: in "k"', 'list.1.k: in "x\ufffd"'],
    });
    const good = { note: 'V\u00e4st', list: [1] };
    expect(storable(good).json).toBe(good);
  });
});

describe('what the schema refuses', () => {
  const Kind = z.enum(['UNSUPPORTED', 'WRONG_NUMBER', 'OTHER']);
  const Answer = z
    .object({
      kind: Kind,
      shot: z.enum(['CLOSE_UP', 'WIDE', 'LOOKING_AT']).nullable(),
      notes: z.array(z.string().trim().min(1).max(20)).max(3),
      claims: z.array(z.object({ key: z.string().min(1), facts: z.array(z.string()).max(2) }).strict()).max(2),
      castId: z.string().trim().min(1).nullable(),
      title: z.string().trim().min(1).max(12),
      share: z.number().min(0).max(1),
      score: z.number().min(0).max(10),
      item: z.number().int().min(1).max(200),
      x: z.number(),
      floor: z.string().optional(),
    })
    .strict();
  const good = { kind: 'OTHER', shot: 'WIDE', notes: ['a'], claims: [{ key: 'C1', facts: ['f'] }], castId: 'M1', title: 'One', share: 0.5, score: 7, item: 3, x: 0.4 };
  const mend = (slip: Record<string, unknown>, mending: Mending = {}) => {
    const answer = { ...good, ...slip };
    const before = structuredClone(answer);
    const { parsed: result, notes } = mendAnswer(mayMend(Answer.clone(), mending), answer);
    expect(answer).toEqual(before); // the answer itself is never changed
    if (!result.success) expect(notes).toEqual([]);
    return { result, notes };
  };
  const ALL: Mending = { cut: ['notes', 'claims.facts'], loose: true };

  it('leaves an answer the schema takes as it is, without a note', () => {
    expect(mend({}, ALL)).toEqual({ result: { success: true, data: good }, notes: [] });
  });

  it.each<[name: string, slip: Record<string, unknown>, mended: Record<string, unknown>, note: string]>([
    ['a word in lower case', { kind: 'other' }, { kind: 'OTHER' }, '1 word(s) matched to their list (kind: "other" as OTHER)'],
    ['a word with a space', { kind: 'Wrong number' }, { kind: 'WRONG_NUMBER' }, '1 word(s) matched to their list (kind: "Wrong number" as WRONG_NUMBER)'],
    ['a word with its hyphen or underscore left out', { shot: 'CLOSEUP' }, { shot: 'CLOSE_UP' }, '1 word(s) matched to their list (shot: "CLOSEUP" as CLOSE_UP)'],
    ['a text over its limit', { title: 'One long title' }, { title: 'One long…' }, '1 over-long text field(s) clipped to their limits (title)'],
    ['empty items', { notes: ['', 'a', '  '] }, { notes: ['a'] }, '1 list(s) with empty items (notes: 2 left out)'],
    ['an empty text where there may be none', { castId: '' }, { castId: null }, '1 empty text(s) read as none (castId)'],
    ['an empty word where there may be none', { shot: '' }, { shot: null }, '1 empty text(s) read as none (shot)'],
    ['a rounding error at the top', { share: 1.004 }, { share: 1 }, '1 number(s) set to the limit they passed by a rounding error (share: 1.004 to 1)'],
    ['a rounding error at the bottom', { share: -0.0001 }, { share: 0 }, '1 number(s) set to the limit they passed by a rounding error (share: -0.0001 to 0)'],
    ['a key that may be left out, in capitals', { Floor: 'the vault' }, { floor: 'the vault' }, '1 key(s) matched to their name (Floor as floor)'],
  ])('mends %s for every caller', (_name, slip, mended, note) => {
    const { result, notes } = mend(slip);
    expect(result).toMatchObject({ success: true, data: { ...good, ...mended } });
    expect(notes).toEqual([note]);
  });

  it.each<[name: string, slip: Record<string, unknown>, mended: Record<string, unknown>, note: string]>([
    ['a list of remarks too long', { notes: ['a', 'b', 'c', 'd'] }, { notes: ['a', 'b', 'c'] }, '1 list(s) cut to their maximum (notes: 4 to 3)'],
    ['the same with an empty item: only that goes', { notes: ['a', '', 'b', 'c'] }, { notes: ['a', 'b', 'c'] }, '1 list(s) cut to their maximum (notes: 4 to 3)'],
    ['a list inside an item', { claims: [{ key: 'C1', facts: ['a', 'b', 'c'] }] }, { claims: [{ key: 'C1', facts: ['a', 'b'] }] }, '1 list(s) cut to their maximum (claims.0.facts: 3 to 2)'],
    ['a key nobody asked for', { remark: 'x' }, {}, '1 key(s) nobody asked for left out (remark)'],
    ['a number written as text', { x: '0.42' }, { x: 0.42 }, '1 number(s) written as text read as numbers (x)'],
  ])('mends %s where the schema\'s module allows it, and only there', (_name, slip, mended, note) => {
    const { result, notes } = mend(slip, ALL);
    expect(result).toMatchObject({ success: true, data: { ...good, ...mended } });
    expect((result.data as Record<string, unknown>).remark).toBeUndefined();
    expect(notes).toEqual([note]);
    expect(mend(slip).result.success).toBe(false);
  });

  it.each<[name: string, slip: Record<string, unknown>]>([
    ['a word that is on no list', { kind: 'SPOILER' }],
    ['a word near one on the list', { shot: 'LOOKS_AT' }],
    ['half a word of the list', { kind: 'WRONG' }],
    ['no word', { kind: '' }],
    ['an empty text where there must be one', { title: '' }],
    ['a list that carries the answer', { claims: [{ key: 'C1', facts: [] }, { key: 'C2', facts: [] }, { key: 'C3', facts: [] }] }],
    ['a mark a whole step over the scale', { score: 11 }],
    ['a mark on another scale', { score: 85 }],
    ['a number that points at nothing', { item: 0 }],
    ['the same past the end of a long list', { item: 201 }],
    ['a value left out', { score: undefined }],
    ['words for a number', { x: 'about 3' }],
    ['a number with a comma, which may be 1.2 or 1,200', { x: '1,200' }],
    ['a text for a list', { notes: 'a' }],
    ['a key with the name in it of one that may be left out: that one would be missed by nobody', { isFloor: 'the vault' }],
    ['the same with more after it', { floor_name: 'the vault' }],
    ['a key given twice, in two ways', { floor: 'the vault', FLOOR: 'the hall' }],
  ])('still refuses %s, whatever is allowed', (_name, slip) => {
    expect(mend(slip, ALL).result.success).toBe(false);
  });

  it('refuses a word two on the list are the same as', () => {
    const Two = z.object({ w: z.enum(['RE_ACT', 'REACT', 'ACT']) });
    expect(mendAnswer(Two, { w: 're act' }).parsed.success).toBe(false);
    expect(mendAnswer(Two, { w: 'act' }).parsed).toEqual({ success: true, data: { w: 'ACT' } });
  });

  it('reads a key written another way as the schema\'s own, whatever holds it; a key of another object is not made to fit', () => {
    const { castId: _castId, ...rest } = good;
    const { parsed: result, notes } = mendAnswer(Answer, { ...rest, cast_id: 'M2', claims: [{ Key: 'C1', facts: [] }] });
    expect(result.data).toEqual({ ...rest, castId: 'M2', claims: [{ key: 'C1', facts: [] }] });
    expect(notes).toEqual(['2 key(s) matched to their name (claims.0.Key as key, cast_id as castId)']);
    expect(mendAnswer(Answer, { ...good, claims: [{ key: 'C1', facts: [], Title: 'One' }] }).parsed.success).toBe(false);
  });

  it('a list still has to reach its minimum once its empty items are gone', () => {
    const Few = z.object({ titles: z.array(z.string().min(1)).min(2) });
    expect(mendAnswer(Few, { titles: ['a', ''] }).parsed.success).toBe(false);
    expect(mendAnswer(Few, { titles: ['a', '', 'b'] }).parsed).toEqual({ success: true, data: { titles: ['a', 'b'] } });
  });

  it('mends several slips at once, counts them all and names the first three of a kind', () => {
    const Many = mayMend(z.object({ rows: z.array(z.object({ kind: Kind, notes: z.array(z.string().min(1)).max(1) })).max(4) }), { cut: ['notes'] });
    const rows = Array.from({ length: 4 }, () => ({ kind: 'Other', notes: ['', 'a', 'b'] }));
    const { parsed: result, notes } = mendAnswer(Many, { rows });
    expect(result.data!.rows).toEqual(rows.map(() => ({ kind: 'OTHER', notes: ['a'] })));
    expect(notes).toEqual([
      '4 word(s) matched to their list (rows.0.kind: "Other" as OTHER, rows.1.kind: "Other" as OTHER, rows.2.kind: "Other" as OTHER, and 1 more)',
      '4 list(s) cut to their maximum (rows.0.notes: 3 to 1, rows.1.notes: 3 to 1, rows.2.notes: 3 to 1, and 1 more)',
    ]);
    // One slip that cannot be mended: refused whole, and what is still wrong is what the error names.
    const bad = mendAnswer(Many, { rows: [...rows.slice(1), { kind: 'SPOILER', notes: [] }] });
    expect(bad.parsed.error!.issues.map((i) => i.path.join('.'))).toEqual(['rows.3.kind']);
    expect(bad.notes).toEqual([]);
  });

  it('mends what a check shows only once the rest is right', () => {
    const Checked = z
      .object({ kind: Kind, note: z.string() })
      .superRefine((v, ctx) => {
        if (v.note.length > 5) ctx.addIssue({ code: 'too_big', origin: 'string', maximum: 5, inclusive: true, input: v.note, path: ['note'], message: 'too long' });
      });
    expect(mendAnswer(Checked, { kind: 'other', note: 'a long one' }).parsed).toEqual({ success: true, data: { kind: 'OTHER', note: 'a lo…' } });
  });
});
