import { SCOPE_END, SCOPE_START, STORY_CAST_LIMITS } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import type { StoryboardDraft } from './draft.ts';
import { markUnplanned, resolveBeats, resolveShots } from './normalize.ts';
import { planStoryboard } from './plan.ts';
import { beatsPrompt, blockBrief, clock, markedText, repairPrompt, shotAsIs, shotsPrompt } from './render.ts';
import { ShotOutput } from './schemas.ts';
import { cutPointsIn, domainFilm, fakeBeats, fakeShot, sketchDraft, subject } from './testing.ts';

/**
 * The planning calls' briefs: the narration's words with the cut points
 * between them in clock order (never beside an untimed word), each block's
 * class, beats, claims with verdict and presentation, the treatments its
 * class allows and its obligations; a shots brief names only its own
 * beats; a repair brief carries what the checks found. A brief made from
 * the facts is enough to plan from: a plan of its cut points resolves with
 * nothing dropped.
 */

describe('the planning briefs', () => {
  it('mark every cut point between the words, in clock order, from the start of the scope to its end', () => {
    const { facts } = domainFilm('history');
    const prompt = beatsPrompt(facts, { title: 'Corvel (test)' });
    const ids = cutPointsIn(prompt);
    expect(ids[0]).toBe(SCOPE_START);
    expect(ids.at(-1)).toBe(SCOPE_END);
    const positions = ids.map((id) => facts.spine.point(id)!.position);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(new Set(ids)).toEqual(new Set(facts.spine.points.map((p) => p.id)));
    // A brief is enough to plan from: the beats of its cut points resolve with nothing dropped.
    const notes: string[] = [];
    const { beats } = resolveBeats(fakeBeats(prompt), facts, notes);
    expect(notes).toEqual([]);
    expect(beats.map((b) => b.narration.to)).toEqual(facts.spine.blocks.map((b) => facts.spine.at(b.last + 1)!.id));
  });

  it('never offers a cut beside a word the narration did not time, and says which words are untimed', () => {
    const { facts } = domainFilm('history', { untimed: ['1.2:3'] });
    const b = facts.spine.block('1.2')!;
    const text = markedText(facts, b);
    expect(text).toMatch(/fire° /);
    expect(text).not.toMatch(/⟦1\.2:3 /);
    expect(text).not.toMatch(/⟦1\.2:4 /);
  });

  it('give each block its class, beats, claims with verdict and presentation, the treatments it allows and its obligations', () => {
    const { facts } = domainFilm('history');
    const brief = blockBrief(facts, facts.spine.block('2.1')!);
    expect(brief).toMatch(/^### Block 2\.1 · UNCERTAIN · \d:\d\d\.\d–\d:\d\d\.\d \(\d+\.\d s\)/);
    expect(brief).toMatch(/Architecture beats: 2\.1 REVEAL \(UNCERTAIN; cast R1\)/);
    expect(brief).toMatch(/- H2 \(PROBABLE, \w+ confidence; present as HEDGE: [^)]*\)?.*: The harbourmaster Elias Brandt probably ordered the warehouses opened\./);
    expect(brief).toMatch(/Treatments allowed over UNCERTAIN words: [A-Z_, ]*CINEMATIC_RECONSTRUCTION/);
    expect(brief).not.toMatch(/FICTION/);
    const mira = blockBrief(facts, facts.spine.block('1.3')!);
    expect(mira).toMatch(/· fictional device/);
    expect(mira).toMatch(/Label obligation: the script promised an on-screen label/);
    expect(clock(61_250)).toBe('1:01.3');
  });

  it('a shots brief names only the beats it plans, and carries the editor\'s instructions and the current shots of a re-plan', () => {
    const { facts } = domainFilm('investigation');
    const notes: string[] = [];
    const { beats, subjects } = resolveBeats(fakeBeats(beatsPrompt(facts, { title: 'Aster (test)' })), facts, notes);
    const section = beats.slice(1, 3);
    const prompt = shotsPrompt(facts, { title: 'Aster (test)', beats: section, subjects, approach: 'B', instructions: 'Show the inquiry report (test).', current: [] });
    expect([...new Set([...prompt.matchAll(/\bVB\d+\b/g)].map((m) => m[0]))]).toEqual(section.map((b) => b.key));
    expect(prompt).toMatch(/## The beats to plan \(approach B: Evidence-led\)/);
    expect(prompt).toMatch(/## The editor's instructions\nShow the inquiry report \(test\)\./);
    // Only the narration those beats cover.
    expect(prompt).not.toMatch(/### Block 1\.1 /);
  });

  it('give the period and place of the story candidates behind the sections planned, as era context and never a claim', () => {
    const { facts } = domainFilm('history');
    const sequences = [...new Set(facts.spine.blocks.map((b) => b.sequence))];
    expect(sequences.length).toBeGreaterThan(1);
    const [first, second] = sequences as [number, number];
    // The architecture's sequences name the candidates they were built from.
    facts.scope.sequences.get(first)!.candidateIds.push('cand-1');
    facts.scope.sequences.get(second)!.candidateIds.push('cand-2');
    const candidates = [
      { id: 'cand-1', key: 'C01', timePeriod: 'Late summer, 1771', setting: 'A harbour town (test)', visualEnvironment: 'Warehouses along a stone quay (test)' },
      { id: 'cand-2', key: 'C02', timePeriod: 'The following winter', setting: 'The town court (test)', visualEnvironment: null },
      { id: 'cand-9', key: 'C09', timePeriod: '1802', setting: 'Nowhere this film goes (test)', visualEnvironment: null },
    ];
    const plain = beatsPrompt(facts, { title: 'Corvel (test)' });
    const prompt = beatsPrompt(facts, { title: 'Corvel (test)', candidates });
    expect(prompt).toMatch(new RegExp(`## Period and place \\(the story candidates these sections tell: era context for the look, never a claim to depict\\)\\n- section ${first}: C01 — Late summer, 1771; A harbour town \\(test\\); on screen: Warehouses along a stone quay \\(test\\)\\n- section ${second}: C02 — The following winter; The town court \\(test\\)\\n`));
    expect(prompt).not.toMatch(/C09/);
    expect(plain).not.toMatch(/## Period and place/);
    expect(cutPointsIn(prompt)).toEqual(cutPointsIn(plain));
    // A shots brief carries only the era of the sections its beats are in.
    const notes: string[] = [];
    const { beats, subjects } = resolveBeats(fakeBeats(plain), facts, notes);
    const own = beats.filter((b) => facts.spine.block(facts.spine.words[facts.spine.point(b.narration.from)!.position]!.blockKey)!.sequence === second);
    const shots = shotsPrompt(facts, { title: 'Corvel (test)', beats: own, subjects, approach: 'C', candidates });
    expect(shots).toMatch(/- section \d+: C02 — /);
    expect(shots).not.toMatch(/C01 — /);
  });

  it('a repair brief gives each beat its shots as they are and the blocking findings that name it', () => {
    const { facts } = domainFilm('history');
    const notes: string[] = [];
    const { beats, subjects } = resolveBeats(fakeBeats(beatsPrompt(facts, { title: 'Corvel (test)' })), facts, notes);
    const draft: StoryboardDraft = { approach: 'C', beats, shots: [], subjects, normalization: notes };
    const shots = resolveShots(beats.map((b) => fakeShot(b.key, b.narration, b.key === 'VB02' ? { treatment: 'ARCHIVAL_IMAGE', method: null, claims: [{ claimKey: 'H1', role: 'DEPICTS' }] } : {})), beats, draft, facts, notes).shots;
    const planned = planStoryboard({ ...draft, shots }, facts);
    const prompt = repairPrompt(facts, { title: 'Corvel (test)', beats: beats.filter((b) => b.key === 'VB02'), shots, subjects, approach: 'C', findings: planned.qa, partition: [] });
    expect(prompt).toMatch(/^## VB02 "[^"]*" \S+ → \S+ \(ENVIRONMENT\)$/m);
    expect(prompt).toMatch(/Shots now:\n- \{"key":"SH002"/);
    expect(prompt).toMatch(/# Task\nReturn replacement shots for VB02/);
  });
});

describe('the briefs of a channel with staging rules (KI-977)', () => {
  const people = () => domainFilm('history', { people: true }).facts;

  it('give the second of every cut point, and say how short a shot may be; a plan is still read from them', () => {
    const facts = people();
    const prompt = beatsPrompt(facts, { title: 'Corvel (test)' });
    for (const p of facts.spine.points) if (p.kind !== 'SCOPE_EDGE') expect(prompt, p.id).toContain(`⟦${p.id} ${p.kind.toLowerCase()} · at ${(p.atMs / 1000).toFixed(1)} s`);
    expect(prompt).toContain('A shot lasts at least 1.5 s, never under 1 s');
    expect(prompt).toContain('never return one');
    // The seconds are not cut points: what a planner may copy is the same list, and plans with nothing dropped.
    const plain = beatsPrompt(domainFilm('history').facts, { title: 'Corvel (test)' });
    expect(cutPointsIn(prompt)).toEqual(cutPointsIn(plain));
    const notes: string[] = [];
    resolveBeats(fakeBeats(prompt), facts, notes);
    expect(notes).toEqual([]);
    expect(plain).not.toMatch(/ · at \d|1\.5 s/);
  });

  it('tell the beats call, and only it, how much a film holds and how much is proposed so far', () => {
    const facts = people();
    const subjects = [subject('CS01', { name: 'Mira', kind: 'CHARACTER' }), subject('CS02', { name: 'The crowd', kind: 'CHARACTER' }), subject('CS03', { name: 'The quay', kind: 'LOCATION' }), subject('CS04', { name: 'A bucket', kind: 'OBJECT' })];
    const prompt = beatsPrompt(facts, { title: 'Corvel (test)', subjects });
    const { people: most, things, places } = STORY_CAST_LIMITS;
    expect(prompt).toContain(`At most ${most} people, ${things} things and ${places} places are drawn. Proposed so far: 2 people, 1 things, 1 places.`);
    expect(prompt).toMatch(/Group anonymous people .*; never merge two parties the story contrasts\./);
    const draft = sketchDraft(facts, [{ to: '1.2:end' }, { to: '⟨end⟩' }], { subjects });
    expect(shotsPrompt(facts, { title: 'Corvel (test)', beats: draft.beats, subjects, approach: 'C' })).not.toContain('What the whole film can hold');
    expect(beatsPrompt(domainFilm('history').facts, { title: 'Corvel (test)', subjects })).not.toContain('What the whole film can hold');
  });

  /** Three beats, two shots in the second, which holds everything a shot can. */
  const board = (facts = people()) => {
    const draft = sketchDraft(facts, [
      { to: '1.2:end', shots: [{ spec: { description: 'Warehouses in flames.' } }] },
      {
        to: '1.3:end',
        shots: [
          {
            to: '1.3:9',
            spec: {
              description: 'Mira runs.', lighting: 'Torchlight.', mood: 'Fear.', environment: { subjectKey: 'CS03', description: 'The quay by night.' }, objects: [{ name: 'a bucket', basis: 'INVENTED', claimKeys: [] }],
              mustShow: [{ detail: 'the full bucket', claimKeys: ['H5'], origin: 'STORYBOARD' }], mustAvoid: [{ text: 'modern clothing', origin: 'STORYBOARD' }, { text: 'electric light', origin: 'SEQUENCE' }], notes: ['Hold on the bucket.'],
              overlays: [{ kind: 'CAPTION', text: 'That night', reason: 'time', claimKeys: [], auto: false }, { kind: 'FICTION_LABEL', text: 'Mira: a fictional character', reason: 'fiction', claimKeys: [], auto: true }],
            },
            subjects: [{ subjectKey: 'CS01', detail: { role: 'PRIMARY', action: 'runs', interactions: [], likeness: 'PERIOD_GENERIC', speaks: null } }],
            claims: [{ claimKey: 'H5', role: 'CONTEXT' }],
          },
          { spec: { description: 'The bucket is empty.' } },
        ],
      },
      { to: '⟨end⟩', shots: [{ spec: { description: 'Brandt at his desk.' } }] },
    ], { subjects: [subject('CS01', { name: 'Mira', kind: 'CHARACTER' }), subject('CS03', { name: 'The quay', kind: 'LOCATION' })] });
    return { facts, draft };
  };

  it('write a shot as it is with every field its answer has, so it can be returned unchanged', () => {
    const { draft } = board();
    const { key, ...shot } = shotAsIs(draft.shots[1]!);
    expect(key).toBe('SH002');
    expect(Object.keys(shot).sort()).toEqual(Object.keys(ShotOutput.shape).sort());
    expect(ShotOutput.parse(shot)).toEqual(shot);
    expect(shot).toMatchObject({ lighting: 'Torchlight.', mood: 'Fear.', environment: { subjectKey: 'CS03', description: 'The quay by night.' }, mustShow: [{ detail: 'the full bucket', claimKeys: ['H5'] }], mustAvoid: ['modern clothing'], notes: ['Hold on the bucket.'], subjects: [{ subjectKey: 'CS01', action: 'runs' }] });
    // What code adds by itself (a label, what the sequence avoids) is not the planner's to write.
    expect(shot.overlays.map((o) => o.text)).toEqual(['That night']);
  });

  const LOST = [{ beatKey: 'VB02', from: '1.3:9', to: '1.3:16', description: 'The bucket spills.' }];
  it('a repair is given each shot whole between the two beside it, what was lost, the owner’s notes, and what not to change', () => {
    const { facts, draft } = board();
    const findings = [
      { kind: 'CLAIM_INVALID' as const, severity: 'BLOCKING' as const, ref: 'SH002', detail: 'A finding (test)' },
      { kind: 'WRITTEN_DEVICE' as const, severity: 'WARNING' as const, ref: 'SH003', detail: 'Written words (test)' },
      { kind: 'ANACHRONISM_RISK' as const, severity: 'WARNING' as const, ref: 'SH003', detail: 'Not for the repair (test)' },
    ];
    const prompt = repairPrompt(facts, { title: 'Corvel (test)', beats: draft.beats.slice(1, 2), shots: draft.shots, subjects: draft.subjects, approach: 'C', findings, partition: [], lost: LOST, ownerNotes: ['Fewer torches (test).'] });
    expect(prompt).toContain(JSON.stringify(shotAsIs(draft.shots[1]!)));
    expect(prompt).toMatch(/The shot before it, in another beat: SH001, ENVIRONMENT — Warehouses in flames\.\nShots now:/);
    expect(prompt).toMatch(/\nThe shot after it, in another beat: SH004, ENVIRONMENT — Brandt at his desk\./);
    expect(prompt).toContain('- CLAIM_INVALID (SH002): A finding (test)\n- WRITTEN_DEVICE (SH003): Written words (test)');
    expect(prompt).not.toContain('Not for the repair (test)');
    expect(prompt).toContain('A shot planned over 1.3:9 → 1.3:16 could not be placed there');
    expect(prompt).toContain('The bucket spills.');
    expect(prompt).toContain('Fewer torches (test).');
    expect(prompt).toContain('Keep every field a finding does not name exactly as it is.');
  });

  it('a first and a last beat say that nothing is beside them, and another channel’s repair is as it was', () => {
    const { facts, draft } = board();
    const ends = repairPrompt(facts, { title: 'Corvel (test)', beats: [draft.beats[0]!, draft.beats[2]!], shots: draft.shots, subjects: draft.subjects, approach: 'C', findings: [], partition: [] });
    expect(ends).toContain('The shot before it, in another beat: none, the narration starts here');
    expect(ends).toContain('The shot after it, in another beat: none, the narration ends here');
    const plain = domainFilm('history').facts;
    const other = repairPrompt(plain, { title: 'Corvel (test)', beats: draft.beats.slice(1, 2), shots: draft.shots, subjects: draft.subjects, approach: 'C', findings: [], partition: [], lost: [], ownerNotes: ['Fewer torches (test).'] });
    for (const said of ['The shot before it', 'Keep every field', 'Fewer torches', '"lighting"']) expect(other).not.toContain(said);
  });

  it('a re-plan told what to fix is shown the shots whole and keeps the rest; one told nothing plans afresh', () => {
    const { facts, draft } = board();
    const o = { title: 'Corvel (test)', beats: draft.beats.slice(1, 2), subjects: draft.subjects, approach: 'C' as const, current: draft.shots.slice(1, 3), all: draft.shots };
    const told = shotsPrompt(facts, { ...o, instructions: 'Fix the bucket (test).' });
    expect(told).toContain(JSON.stringify(shotAsIs(draft.shots[1]!)));
    expect(told).toContain('The shot before it, in another beat: SH001, ENVIRONMENT — Warehouses in flames.');
    // No other beat is named, so none is planned again by mistake.
    expect([...new Set(told.match(/\bVB\d+\b/g))]).toEqual(['VB02']);
    expect(told).toContain('Keep every field a finding or the instructions do not name exactly as it is.');
    const afresh = shotsPrompt(facts, o);
    expect(afresh).toContain('## Their shots now (to be replaced)');
    expect(afresh).not.toContain('"lighting"');
    const other = shotsPrompt(domainFilm('history').facts, { ...o, instructions: 'Fix the bucket (test).' });
    expect(other).toContain('## Their shots now (to be replaced)');
    expect(other).not.toContain('Keep every field');
  });

  it('a placeholder is said to be no plan, and never asked to be kept as it is', () => {
    const { facts, draft } = board();
    const { shots } = markUnplanned(draft, ['VB02'], facts, []);
    const [empty] = shots.filter((s) => s.beatKey === 'VB02');
    const instructions = `Findings:\n- ${empty!.key}: covers beat VB02, whose plan could not be made valid: edit or regenerate the beat`;
    const ask = (current: typeof shots) => shotsPrompt(facts, { title: 'Corvel (test)', beats: draft.beats.filter((b) => current.some((s) => s.beatKey === b.key)), subjects: draft.subjects, approach: 'C', instructions, current, all: shots });
    const alone = ask([empty!]);
    expect(alone).toContain('## Their shots now (none is planned yet)');
    expect(alone).toMatch(new RegExp(`\\nThe shot before it, in another beat: SH001, .*\\n- ${empty!.key}: no plan yet; plan these words afresh\\nThe shot after it`));
    expect(alone).not.toMatch(/Keep every field|write them again whole|"treatment":null/);
    // Beside a planned beat, that one is kept and this one planned.
    const both = ask([shots[0]!, empty!]);
    expect(both).toContain(JSON.stringify(shotAsIs(shots[0]!)));
    expect(both).toContain(`- ${empty!.key}: no plan yet; plan these words afresh\n`);
    expect(both).toContain('Keep every field a finding or the instructions do not name exactly as it is.');
    // What a person described there without choosing a treatment is not lost.
    const described = { ...empty!, spec: { ...empty!.spec, description: 'Mira hides the bucket.' } };
    expect(ask([described])).toContain(`- ${empty!.key}: no plan yet; plan these words afresh, from this description of them: Mira hides the bucket.`);
  });
});
