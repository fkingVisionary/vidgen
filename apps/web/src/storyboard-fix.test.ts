import { STORYBOARD_LIMITS, type StoryboardQaFinding, type StoryboardVersionView } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FixBlockingFindings, ReplanBeats } from './components/storyboard-shots.tsx';
import { blockingFix, fixWords, type BlockingFix } from './storyboard-fix.ts';

/**
 * The one-tap fix for blocking storyboard findings (KI-595): the beats they fall in, and the findings as instructions.
 * What the button says is what is sent (NS-7): the number on it is the number of findings the note names, and no beat
 * is re-planned with one of its findings left out of the note.
 */

type V = Pick<StoryboardVersionView, 'qa' | 'shots' | 'beats'>;
const finding = (ref: string | null, kind: StoryboardQaFinding['kind'] = 'DEVICE_UNREALIZED', severity: StoryboardQaFinding['severity'] = 'BLOCKING'): StoryboardQaFinding => ({
  kind,
  severity,
  ref,
  detail: `${ref ?? 'the version'} declares COMPETING_VERSIONS, but the beat shows only one account, and no caption names two`,
});
const version = (live: StoryboardQaFinding[]): V =>
  ({
    qa: { live, saved: live },
    beats: ['VB01', 'VB02', 'VB03', 'VB04'].map((key) => ({ key })),
    shots: [
      { key: 'SH001', beatKey: 'VB01' },
      { key: 'SH002', beatKey: 'VB02' },
      { key: 'SH003', beatKey: 'VB02' },
      { key: 'SH004', beatKey: 'VB04' },
    ],
  }) as unknown as V;

describe('blockingFix', () => {
  it('re-plans the beats the blocking findings fall in, in film order, and names each finding', () => {
    const fix = blockingFix(version([finding('SH004'), finding('SH002'), finding('SH003', 'UNCERTAIN_AS_FACT'), finding('SH001', 'MUST_SHOW_DROPPED', 'WARNING')]))!;
    expect(fix.beatKeys).toEqual(['VB02', 'VB04']);
    // In film order, like the beats; shots that have the same thing wrong share a line, the key said once.
    expect(fix.findings.map((f) => f.ref)).toEqual(['SH002', 'SH003', 'SH004']);
    expect(fix.total).toBe(3);
    expect(fix.unplaced).toBe(0);
    expect(fix.instructions).toMatch(/^Fix each blocking finding below\. Keep each beat's range and what its narration says; change only what the findings need\./);
    expect(fix.instructions).toContain('\nFindings:\n- SH002, SH003, SH004: declares COMPETING_VERSIONS, but the beat shows only one account, and no caption names two');
    expect(fix.instructions).not.toContain('SH001');
    // How a doubt is shown is said when a finding is about one, and only then.
    expect(fix.instructions).toMatch(/Never show a disputed or uncertain detail as plain fact/);
    expect(blockingFix(version([finding('SH004', 'TREATMENT_MISSING')]))!.instructions).not.toMatch(/Competing versions|uncertain/);
  });

  it('counts a finding on a beat for that beat, and leaves out those no beat can be named for', () => {
    const fix = blockingFix(version([finding('VB03'), finding('CS07'), finding(null)]))!;
    expect(fix.beatKeys).toEqual(['VB03']);
    expect(fix.unplaced).toBe(2);
  });

  it('offers nothing when nothing blocks, or when no blocking finding falls in a beat', () => {
    expect(blockingFix(version([]))).toBeNull();
    expect(blockingFix(version([finding('SH001', 'MUST_SHOW_DROPPED', 'WARNING')]))).toBeNull();
    expect(blockingFix(version([finding(null)]))).toBeNull();
  });

  it('keeps the instructions within the re-plan limit', () => {
    const many = Array.from({ length: 60 }, () => finding('SH002'));
    const fix = blockingFix(version(many))!;
    expect(fix.instructions.length).toBeLessThanOrEqual(STORYBOARD_LIMITS.instructions);
    expect(fix.beatKeys).toEqual(['VB02']);
  });
});

/** A film of 60 beats of two shots each, with a blocking finding on each of its first `count` shots (every one worded differently unless `same`). */
function film(count: number, o: { same?: boolean } = {}): V {
  const key = (prefix: string, n: number, width: number) => `${prefix}${String(n).padStart(width, '0')}`;
  const shots = Array.from({ length: 120 }, (_, i) => ({ key: key('SH', i + 1, 3), beatKey: key('VB', Math.floor(i / 2) + 1, 2) }));
  const live = shots.slice(0, count).map((s, i): StoryboardQaFinding => ({ kind: 'UNCERTAIN_AS_FACT', severity: 'BLOCKING', ref: s.key, detail: `${s.key}: the caption states claim C${o.same ? 1 : i + 1} as plain fact, though its verdict is PROBABLE and the narration hedges it` }));
  return { qa: { live, saved: live }, beats: Array.from({ length: 60 }, (_, i) => ({ key: key('VB', i + 1, 2) })), shots } as unknown as V;
}

/** The shot or beat keys the note names, a line at a time. */
const named = (fix: BlockingFix) => fix.instructions.split('\n').filter((line) => line.startsWith('- ')).flatMap((line) => line.slice(2, line.indexOf(': ')).split(', '));
/** The number of findings the button says it fixes. */
const shown = (button: string) => (button === 'Fix it' ? 1 : Number(button.match(/^Fix (?:these )?(\d+)/)![1]));

describe('what the one-tap fix says is what it sends (NS-7)', () => {
  it.each([1, 9, 20, 50])('with %i findings: the number on the button is the number of findings sent, and only their beats are re-planned', (count) => {
    const v = film(count);
    const fix = blockingFix(v)!;
    const words = fixWords(fix);
    expect(fix.total).toBe(count);
    // The number shown, the findings said to be sent, and the findings the note names are the same.
    expect(shown(words.button)).toBe(fix.findings.length);
    expect(named(fix).sort()).toEqual(fix.findings.map((f) => f.ref!).sort());
    // A beat is re-planned exactly when every finding in it is in the note.
    const beatOf = new Map(v.shots.map((s) => [s.key, s.beatKey]));
    const sent = new Set(named(fix));
    for (const f of v.qa.live) expect(fix.beatKeys.includes(beatOf.get(f.ref!)!)).toBe(sent.has(f.ref!));
    expect(new Set(fix.findings.map((f) => beatOf.get(f.ref!)))).toEqual(new Set(fix.beatKeys));
    // Within what the server takes.
    expect(fix.instructions.length).toBeLessThanOrEqual(STORYBOARD_LIMITS.instructions);
    expect(fix.beatKeys.length).toBeLessThanOrEqual(STORYBOARD_LIMITS.beatsPerSection);
    if (count <= 9) {
      expect(fix.findings).toHaveLength(count);
      expect(words).toMatchObject(
        count === 1
          ? {
              title: 'Fix the one thing to put right first',
              button: 'Fix it',
              beats: 'beat 1',
              confirm: 'to fix the one thing to put right first',
            }
          : {
              title: `Fix the ${count} things to put right first, in one go`,
              button: `Fix these ${count}`,
              beats: 'beats 1, 2, 3, 4 and 5',
              confirm: `to fix the ${count} things to put right first`,
            },
      );
      expect(words).toMatchObject({ rest: null, elsewhere: null });
    } else {
      // Not all fit: as many as fit (no fewer than the nine the note used to hold), and the words say how many wait.
      const n = fix.findings.length;
      expect(n).toBeGreaterThanOrEqual(9);
      expect(n).toBeLessThan(count);
      expect(words).toEqual({
        title: `Fix ${n} of the ${count} things to put right now`,
        button: `Fix ${n} of these ${count} now; the rest after`,
        beats: expect.stringMatching(/^beats 1, 2, .* and \d+$/),
        confirm: `to fix ${n} of the ${count} things to put right now; the rest after`,
        elsewhere: null,
        rest: `One request has room for ${n} of the ${count}. The other ${count - n} wait: fix them the same way once the new version is saved (a second paid job).`,
      });
    }
  });

  it('fits every finding when shots have the same thing wrong: one line names them all', () => {
    const fix = blockingFix(film(50, { same: true }))!;
    expect(fix.findings).toHaveLength(50);
    expect(fixWords(fix).button).toBe('Fix these 50');
    expect(named(fix)).toHaveLength(50);
    expect(fix.instructions.split('\n').filter((line) => line.startsWith('- '))).toHaveLength(1);
    expect(fix.beatKeys).toHaveLength(25);
    expect(fix.instructions.length).toBeLessThanOrEqual(STORYBOARD_LIMITS.instructions);
  });

  it('never re-plans more beats than one request takes: the findings of the others wait, and the words say so', () => {
    // 120 shots with the same thing wrong, in 60 beats: the note has room for all, the request for 40 beats.
    const fix = blockingFix(film(120, { same: true }))!;
    expect(fix.beatKeys).toHaveLength(STORYBOARD_LIMITS.beatsPerSection);
    expect(fix.findings).toHaveLength(80);
    expect(named(fix)).toHaveLength(80);
    expect(fixWords(fix).button).toBe('Fix 80 of these 120 now; the rest after');
  });

  it('leaves a beat whose findings do not fit whole for later, and still sends a later beat that fits', () => {
    const v = film(3);
    v.qa.live[0]!.detail = `SH001: ${'a very long finding '.repeat(120)}`;
    const fix = blockingFix(v)!;
    // SH001 and SH002 are VB01's: neither is sent, VB01 is not re-planned. SH003 is VB02's.
    expect(fix.beatKeys).toEqual(['VB02']);
    expect(fix.findings.map((f) => f.ref)).toEqual(['SH003']);
    expect(fixWords(fix).button).toBe('Fix 1 of these 3 now; the rest after');
    expect(fixWords(fix).rest).toBe('One request has room for 1 of the 3. The other 2 wait: fix them the same way once the new version is saved (a second paid job).');
  });

  it('sends the first beat with its findings shortened when not even that beat fits whole', () => {
    const v = film(2);
    for (const f of v.qa.live) f.detail = `${f.ref}: ${`${f.ref} is wrong in a long way `.repeat(80)}`;
    const fix = blockingFix(v)!;
    expect(fix.beatKeys).toEqual(['VB01']);
    expect(named(fix)).toEqual(['SH001', 'SH002']);
    expect(fixWords(fix).button).toBe('Fix these 2');
    expect(fix.instructions.length).toBeLessThanOrEqual(STORYBOARD_LIMITS.instructions);
    expect(fix.instructions).toMatch(/…$/);
  });

  it('counts one finding listed twice once', () => {
    const fix = blockingFix(version([finding('SH002'), finding('SH002'), finding('SH004')]))!;
    expect(fix.findings).toHaveLength(2);
    expect(fix.total).toBe(2);
    expect(fixWords(fix).button).toBe('Fix these 2');
  });
});

describe('the box names no key and no “blocking finding”, as the list it stands over (KI-993)', () => {
  const draw = (node: ReturnType<typeof createElement>) =>
    renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, node))
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ');
  const replan = { allowed: true, reason: null };
  const drawn = (live: StoryboardQaFinding[]) => ({
    ...version(live),
    id: 'sb1',
    version: 3,
    actions: { regenerateBeats: replan },
  }) as unknown as StoryboardVersionView;

  it.each([
    [
      [finding('SH001'), finding('SH002'), finding('SH003'), finding('SH004'), finding(null)],
      [
        'Fix the 4 things to put right first, in one go',
        'Re-plans beats 1, 2 and 4 — the beats they are in',
        '1 other thing to put right is not in a beat, so this does not reach it.',
        'I confirm a paid planning job for beats 1, 2 and 4, to fix the 4 things to put right first: model calls only,',
        'Fix these 4',
      ],
    ],
    [
      [finding('VB03'), finding(null), finding('CS07')],
      [
        'Fix the one thing to put right first',
        'Re-plans beat 3 — the beat they are in',
        '2 other things to put right are not in a beat, so this does not reach them.',
        'I confirm a paid planning job for beat 3, to fix the one thing to put right first: model calls only,',
        'Fix it',
      ],
    ],
  ])('%#: says what it fixes, where and what it asks to be paid', (live, said) => {
    const text = draw(createElement(FixBlockingFindings, { version: drawn(live), replan }));
    for (const x of said) expect(text).toContain(x);
    expect(text).not.toMatch(/VB\d|SH\d|blocking/i);
  });

  it('and so does the re-plan of chosen beats', () => {
    const v = { ...drawn([]), beats: [{ key: 'VB01', content: { title: 'The bulb' }, startMs: 0, endMs: 4000 }] };
    const chosen = createElement(ReplanBeats, { version: v as never, preset: ['VB01'], compact: true });
    const text = draw(chosen);
    for (const x of ['Re-plan beat 1…', 'beat 1', 'a paid planning job for beat 1: model calls only,']) {
      expect(text).toContain(x);
    }
    expect(text).not.toMatch(/VB\d/);
  });
});
