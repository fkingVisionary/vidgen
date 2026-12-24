import { EPISODE_LOOPS, type EpisodeStatus } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { snapshotOf } from '../../../../test/fixtures/episode-director.ts';
import type { ResumeSnap } from './director-ctx.ts';
import { RENDER_AGAIN_IS_YOURS, fixesFromJudge, fixesFromOwner, fixesFromQa, grantsOf, kindOfInstruction, planRoutes, rendersAgain, sendBacksUsed, targetsOf, unmendableQa, type RoutableSegment } from './fix-routes.ts';
import { ASSEMBLER_VERSION, decideAssembling, fixDecision, manifestHashOf, manifestOf, producingFixDecision, type CutState, type FinishState, type SegmentState } from './steps/assembling.ts';
import { decideProducing, type ProducingExtra } from './steps/producing.ts';
import { PILOT_PRIVACY_NOTE, gate2Approval } from './service.ts';
import { decideQa, type QaExtra } from './steps/qa.ts';

const ORDER: RoutableSegment[] = [
  { key: 'COLD_OPEN', role: 'COLD_OPEN', storyProjectId: null },
  { key: 'INTRO', role: 'INTRO', storyProjectId: null },
  { key: 'S1', role: 'STORY', storyProjectId: 'story-1' },
  { key: 'T1', role: 'TRANSITION', storyProjectId: null },
  { key: 'S2', role: 'STORY', storyProjectId: 'story-2' },
  { key: 'CONCLUSION', role: 'CONCLUSION', storyProjectId: null },
];

const segments = (over: Partial<Record<string, Partial<SegmentState>>> = {}): SegmentState[] =>
  ORDER.map((s, position) => ({ key: s.key, role: s.role, position, status: 'RENDERED', assetId: `asset-${s.key}`, inputHash: `hash-${s.key}`, storyProjectId: s.storyProjectId, ...over[s.key] }));

const plainHash = (segs: SegmentState[], reencode: string[] = []) => manifestHashOf({ assemblerVersion: ASSEMBLER_VERSION, segments: segs.map((s) => ({ key: s.key, assetId: s.assetId!, inputHash: s.inputHash! })), reencode });

function cut(version: number, o: Partial<CutState> = {}): CutState {
  const segs = segments();
  return {
    id: `cut-${version}`,
    version,
    orderVersion: 1,
    status: 'READY',
    manifestHash: plainHash(segs),
    manifestSegments: segs.map((s) => ({ key: s.key, assetId: s.assetId!, inputHash: s.inputHash! })),
    reencode: [],
    assembleJobId: null,
    qaReportId: null,
    finalJudgementId: null,
    rejectedBy: null,
    rejectedSource: null,
    rejectionReason: null,
    rejectionTarget: [],
    durationMs: 1_000_000,
    ...o,
  };
}

const finish = (o: Partial<FinishState> = {}): FinishState => ({ segments: segments(), cuts: [cut(1)], jobs: [], fix: null, gate2: null, grants: [], ...o });

function qaExtra(o: Partial<QaExtra> = {}): QaExtra {
  return {
    ...finish(),
    jobs: [{ id: 'qa-1', type: 'EPISODE_QA', status: 'SUCCEEDED', error: null, cutId: 'cut-1', createdAt: new Date() }],
    report: { id: 'r1', blocking: [], reviewDone: true },
    judgement: null,
    package: { shortfall: null },
    packager: true,
    judge: true,
    frame: { capUsd: 6, spentUsd: 2 },
    frameGrantAt: null,
    packaging: { failures: 0, lastError: null, refusedSince: null },
    ...o,
  };
}

const snap = (status: EpisodeStatus = 'QA', resumes: ResumeSnap[] = []) => snapshotOf({ episode: { status }, resumes });
const resume = (key: string): ResumeSnap => ({ id: `r-${key}`, action: 'CONTINUE', escalationKey: key, candidateKey: null, kind: null, code: null, createdAt: new Date() });

describe('the FINAL pre-check routes each blocking finding by its target', () => {
  it('a story segment, a connective part, ASSEMBLY and PACKAGE each take their route', () => {
    const qa = fixesFromQa([
      { check: 'freeze', target: 'S2', segmentKey: 'S2', detail: 'S2 freezes for 4 s' },
      { check: 'part-length', target: 'T1', segmentKey: 'T1', detail: 'T1 runs 40 s' },
      { check: 'vision-review', target: 'QA', detail: 'not complete' },
      { check: 'vision-review-budget', target: 'EPISODE', detail: 'over the ceiling' },
    ]);
    expect(qa.map((f) => [f.target, f.kind])).toEqual([
      ['S2', 'visual'],
      ['T1', 'words'],
    ]);
    const plan = planRoutes(qa, ORDER);
    expect(plan.routes.map((r) => [r.kind, r.segments, r.projectId])).toEqual([
      ['STORY_VISUAL', ['S2'], 'story-2'],
      ['FRAME_WORDS', ['T1'], null],
    ]);
    expect(plan.rejectionTarget).toEqual(['S2', 'T1']);

    const assembly = planRoutes(fixesFromQa([{ check: 'segment-av', target: 'ASSEMBLY', segmentKey: 'INTRO', detail: "INTRO's sound runs long" }]), ORDER);
    expect(assembly.routes).toMatchObject([{ kind: 'ASSEMBLY', segments: ['INTRO'] }]);
    expect(assembly.rejectionTarget).toEqual(['ASSEMBLY']);
    // A segment routed makes a new master anyway: ASSEMBLY is not routed beside it.
    expect(planRoutes([...fixesFromQa([{ check: 'av', target: 'ASSEMBLY', detail: 'drift' }]), { target: 'S1', kind: 'visual', instruction: 'x' }], ORDER).routes.map((r) => r.kind)).toEqual(['STORY_VISUAL']);
    expect(planRoutes([{ target: 'PACKAGE', kind: null, instruction: 'one title left' }], ORDER)).toMatchObject({ routes: [{ kind: 'PACKAGE' }], rejectionTarget: ['PACKAGE'] });
  });

  it("a story's words beat its visual fixes; the frame's words take its visual fixes in; a key not in the order is unroutable", () => {
    const plan = planRoutes(
      [
        { target: 'S1', kind: 'visual', instruction: 'a black shot' },
        { target: 'S1', kind: 'words', instruction: 'a claim is overstated' },
        { target: 'INTRO', kind: 'visual', instruction: 'the backdrop' },
        { target: 'CONCLUSION', kind: null, instruction: 'the sign-off drags' },
        { target: 'S4', kind: null, instruction: 'no such story' },
      ],
      ORDER,
    );
    expect(plan.routes.map((r) => [r.kind, r.segments])).toEqual([
      ['STORY_WORDS', ['S1']],
      ['FRAME_WORDS', ['INTRO', 'CONCLUSION']],
    ]);
    expect(plan.unroutable).toEqual(['S4: no such story']);
    expect(planRoutes([{ target: 'INTRO', kind: 'visual', instruction: 'the pose' }], ORDER).routes).toMatchObject([{ kind: 'FRAME_VISUAL', segments: ['INTRO'] }]);
  });

  it("the Judge's fixes are routed by the key they name, a title or a thumbnail to PACKAGE; the owner's by their target and kind", () => {
    expect(targetsOf({ target: 'T1', instruction: 'the join is abrupt' })).toEqual(['T1']);
    expect(targetsOf({ target: null, instruction: 'The second title promises more than S2 says' })).toEqual(['PACKAGE']);
    expect(targetsOf({ target: 'section 3', instruction: 'S2 drags in the middle' })).toEqual(['S2']);
    expect(targetsOf({ target: null, instruction: 'pacing is uneven' })).toEqual([]);
    // KI-910 (J7): a title on the screen of a part is that part's, not the package's.
    expect(targetsOf({ target: null, instruction: "S3's title card misspells the town" })).toEqual(['S3']);
    expect(targetsOf({ target: null, instruction: 'the lower-third title in S2 covers his face' })).toEqual(['S2']);
    expect(targetsOf({ target: 'the title flash', instruction: 'INTRO: it runs too long' })).toEqual(['INTRO']);
    expect(targetsOf({ target: null, instruction: 'the title card is misspelled' })).toEqual([]);
    // The video's own title or thumbnail still is, whatever part the fix speaks of.
    expect(targetsOf({ target: null, instruction: "The title and S3's title card disagree on the year" })).toEqual(['PACKAGE']);
    expect(targetsOf({ target: 'thumbnail', instruction: 'S1 is not the story it shows' })).toEqual(['PACKAGE']);
    expect(kindOfInstruction('the backdrop is off-model')).toBe('visual');
    expect(kindOfInstruction('this line overstates the claim')).toBe('words');
    const { items, unroutable } = fixesFromJudge([
      { target: 'S2', instruction: 'the render has a black shot' },
      { target: null, instruction: 'pacing is uneven' },
    ]);
    expect(items).toEqual([{ target: 'S2', kind: 'visual', instruction: 'the render has a black shot' }]);
    expect(unroutable).toEqual(['pacing is uneven']);
    expect(fixesFromOwner({ target: ['S2', 'T1'], kind: 'words', reason: 'The second story drags.' })).toEqual([
      { target: 'S2', kind: 'words', instruction: 'The second story drags.' },
      { target: 'T1', kind: 'words', instruction: 'The second story drags.' },
    ]);
    expect(fixesFromOwner({ target: ['EPISODE'], reason: 'Not this episode.' })).toEqual([]);
  });

  it("grants: a story route grants its story the estimate less the tail, the frame the tail once", () => {
    const plan = planRoutes([{ target: 'S2', kind: 'visual', instruction: 'x' }, { target: 'PACKAGE', kind: null, instruction: 'y' }], ORDER);
    const grants = grantsOf(plan, 'frame');
    expect(grants).toEqual([
      { projectId: 'story-2', usd: 2.2, why: expect.any(String) },
      { projectId: 'frame', usd: 0.6, why: expect.any(String) },
    ]);
  });

  it('QA blocking findings a re-encode mends send the cut back (rejected_by qa) while the send-backs last, then it is packaged and goes to Gate 2 with its faults', () => {
    const x = qaExtra({ report: { id: 'r1', blocking: [{ check: 'segment-av', target: 'ASSEMBLY', segmentKey: 'INTRO', detail: "INTRO's sound runs long" }], reviewDone: true }, package: null });
    expect(decideQa(snap(), x)).toMatchObject({ kind: 'act', action: { type: 'reject', by: 'qa', plan: { rejectionTarget: ['ASSEMBLY'] }, precheck: { fixes: [{ target: 'ASSEMBLY' }] } } });
    const used = [cut(1, { status: 'REJECTED', rejectedBy: 'qa', rejectedSource: 'qa' }), cut(2)].map((c) => ({ ...c, id: `cut-${c.version}` }));
    const later = qaExtra({ ...x, cuts: used, jobs: [{ id: 'qa-2', type: 'EPISODE_QA', status: 'SUCCEEDED', error: null, cutId: 'cut-2', createdAt: new Date() }] });
    expect(decideQa(snap(), later)).toMatchObject({ kind: 'act', action: { type: 'package' } });
    expect(decideQa(snap(), { ...later, package: { shortfall: null } })).toMatchObject({ kind: 'act', action: { type: 'gate2', faults: { fixes: [{ target: 'ASSEMBLY' }] } } });
  });

  it("SW-049: a QA fault whose fix renders a story or the presenter's parts again is never sent back by the Director: packaged, then Gate 2 with it, no send-back spent", () => {
    const routes = (fixes: Parameters<typeof planRoutes>[0]) => planRoutes(fixes, ORDER);
    expect(rendersAgain(routes([{ target: 'S1', kind: 'visual', instruction: 'x' }]))).toBe(true);
    expect(rendersAgain(routes([{ target: 'S1', kind: 'words', instruction: 'x' }]))).toBe(true);
    expect(rendersAgain(routes([{ target: 'INTRO', kind: 'visual', instruction: 'x' }]))).toBe(true);
    expect(rendersAgain(routes([{ target: 'T1', kind: 'words', instruction: 'x' }]))).toBe(true);
    expect(rendersAgain(routes(fixesFromQa([{ check: 'segment-av', target: 'ASSEMBLY', segmentKey: 'INTRO', detail: 'long' }])))).toBe(false);
    expect(rendersAgain(routes([{ target: 'PACKAGE', kind: null, instruction: 'one title left' }]))).toBe(false);
    for (const blocking of [
      [{ check: 'black', target: 'S1', segmentKey: 'S1', detail: 'black for 3 s' }],
      // Beside a fault a re-encode mends: nothing is sent back, both go to the owner.
      [{ check: 'black', target: 'S1', segmentKey: 'S1', detail: 'black for 3 s' }, { check: 'segment-av', target: 'ASSEMBLY', segmentKey: 'INTRO', detail: "INTRO's sound runs long" }],
    ]) {
      const x = qaExtra({ report: { id: 'r1', blocking, reviewDone: true }, package: null });
      expect(decideQa(snap(), x)).toMatchObject({ kind: 'act', action: { type: 'package' } });
      const d = decideQa(snap(), { ...x, package: { shortfall: null } });
      expect(d).toMatchObject({ kind: 'act', action: { type: 'gate2', judgementId: null, faults: { fixes: expect.arrayContaining([expect.objectContaining({ target: 'S1' })]) } } });
      expect(d.kind === 'act' && d.action.type === 'gate2' && d.action.reason).toContain(`Cut v1 goes to Gate 2 with its faults: ${RENDER_AGAIN_IS_YOURS}`);
    }
  });

  it('a finding a re-encode does not mend (runtime, coverage, captions, duration) is never sent to ASSEMBLY: Gate 2 names it, no send-back spent (review SHOULD-FIX 3)', () => {
    const unmendable = [
      { check: 'runtime', target: 'ASSEMBLY', detail: 'the episode runs 31:02, outside its runtime window of 18–25 min' },
      { check: 'coverage', target: 'ASSEMBLY', segmentKey: 'T1', detail: 'T1 of the running order is not in the cut' },
      { check: 'captions', target: 'ASSEMBLY', detail: 'the captions stop 40 s before the end' },
      { check: 'duration', target: 'ASSEMBLY', detail: 'the master runs 20:00, its segments 20:09' },
    ];
    expect(fixesFromQa(unmendable)).toEqual([]);
    expect(unmendableQa(unmendable).map((b) => b.check)).toEqual(['runtime', 'coverage', 'captions', 'duration']);
    expect(unmendableQa([{ check: 'segment-av', target: 'ASSEMBLY', segmentKey: 'INTRO', detail: 'long' }, { check: 'stream', target: 'ASSEMBLY', detail: 'x' }, { check: 'av', target: 'ASSEMBLY', detail: 'x' }])).toEqual([]);
    // With every send-back left: packaged, then Gate 2 with the findings named, never a rejection.
    const x = qaExtra({ report: { id: 'r1', blocking: unmendable, reviewDone: true }, package: null });
    expect(decideQa(snap(), x)).toMatchObject({ kind: 'act', action: { type: 'package' } });
    const d = decideQa(snap(), { ...x, package: { shortfall: null } });
    expect(d).toMatchObject({ kind: 'act', action: { type: 'gate2', judgementId: null, faults: { fixes: [{ target: 'ASSEMBLY' }, { target: 'ASSEMBLY' }, { target: 'ASSEMBLY' }, { target: 'ASSEMBLY' }] } } });
    expect(d.kind === 'act' && d.action.type === 'gate2' && d.action.reason).toMatch(/^Cut v1 goes to Gate 2 with faults no fix of the Director's mends \(a new cut of the same segments would have them too\): ASSEMBLY: runtime: the episode runs 31:02/);
    // Beside a finding a route mends: the cut is sent back for that one only.
    const mixed = decideQa(snap(), qaExtra({ report: { id: 'r1', blocking: [...unmendable, { check: 'segment-av', target: 'ASSEMBLY', segmentKey: 'INTRO', detail: "INTRO's sound runs long" }], reviewDone: true }, package: null }));
    expect(mixed).toMatchObject({ kind: 'act', action: { type: 'reject', plan: { rejectionTarget: ['ASSEMBLY'] } } });
  });

  it("the pays-off check: a package short of two titles or a thumbnail sends PACKAGE back (rejected_by 'judge'); a full one is judged", () => {
    expect(decideQa(snap(), qaExtra({ package: { shortfall: 'Only one title paid off' } }))).toMatchObject({ kind: 'act', action: { type: 'reject', by: 'judge', plan: { rejectionTarget: ['PACKAGE'] } } });
    expect(decideQa(snap(), qaExtra())).toMatchObject({ kind: 'act', action: { type: 'judge', again: false } });
  });

  it('packaging waits for the frame cap: over it, a budget hold whose answer grants the frame what packaging needs', () => {
    const over = qaExtra({ package: null, frame: { capUsd: 6, spentUsd: 5.8 } });
    const held = decideQa(snap(), over);
    expect(held).toMatchObject({ kind: 'hold', hold: { kind: 'budget', code: 'budget', key: 'package-budget:cut-1' } });
    expect(decideQa(snap('QA', [resume('package-budget:cut-1')]), over)).toMatchObject({ kind: 'act', action: { type: 'package', grantUsd: 0.55, holdKey: 'package-budget:cut-1' } });
  });

  it("one answer is one grant: once the owner's grant is booked, the next shortfall asks again (review MUST-FIX 2)", () => {
    const answered = snap('QA', [{ ...resume('package-budget:cut-1'), createdAt: new Date(1000) }]);
    expect(decideQa(answered, qaExtra({ package: null, frame: { capUsd: 6, spentUsd: 5.5 } }))).toMatchObject({ kind: 'act', action: { type: 'package', grantUsd: 0.25 } });
    // The grant booked (cap 6.25); the package call paid $0.50 and then failed: short again, and the owner is asked.
    const granted = { projectId: 'frame', usd: 0.25, holdKey: 'package-budget:cut-1', createdAt: new Date(2000) };
    const later = decideQa(answered, qaExtra({ package: null, frame: { capUsd: 6.25, spentUsd: 6 }, grants: [granted], packaging: { failures: 1, lastError: 'a thumbnail could not be composed', refusedSince: null } }));
    expect(later).toMatchObject({ kind: 'hold', hold: { key: 'package-budget:cut-1', choices: [{ label: 'Grant the frame $0.50 and package it' }] } });
    // A grant for another hold does not spend this answer.
    expect(decideQa(answered, qaExtra({ package: null, frame: { capUsd: 6.25, spentUsd: 6 }, grants: [{ ...granted, holdKey: 'final-budget:j0' }] }))).toMatchObject({ kind: 'act', action: { type: 'package', grantUsd: 0.5 } });
  });

  it(`packaging runs that fail are tried at most ${3} times, then the owner is told; each "go on" allows one more`, () => {
    const failing = (failures: number) => qaExtra({ package: null, packaging: { failures, lastError: 'the presenter pose file could not be read', refusedSince: null } });
    expect(decideQa(snap(), failing(2))).toMatchObject({ kind: 'act', action: { type: 'package' } });
    const held = decideQa(snap(), failing(3));
    expect(held).toMatchObject({ kind: 'hold', hold: { kind: 'job-failed', code: 'job-failed', key: 'package-failed:cut-1:3', choices: [{ action: 'CONTINUE', label: 'Package it once more (about $0.75)' }] } });
    expect(held.kind === 'hold' && held.hold.message).toContain('the presenter pose file could not be read');
    expect(decideQa(snap('QA', [resume('package-failed:cut-1:3')]), failing(3))).toMatchObject({ kind: 'act', action: { type: 'package' } });
    expect(decideQa(snap('QA', [resume('package-failed:cut-1:3')]), failing(4))).toMatchObject({ kind: 'hold', hold: { key: 'package-failed:cut-1:4' } });
  });
});

describe('the QA rerun rule', () => {
  const qaJobs = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `qa-${i + 1}`, type: 'EPISODE_QA' as const, status: 'SUCCEEDED' as const, error: null, cutId: 'cut-1', createdAt: new Date() }));
  const notComplete = { id: 'r1', blocking: [{ check: 'vision-review', target: 'QA', detail: 'the review did not answer' }], reviewDone: false };

  it(`runs QA again while every blocking finding targets QA, at most ${EPISODE_LOOPS.qaReruns} times, then holds`, () => {
    for (let n = 1; n <= EPISODE_LOOPS.qaReruns; n++) expect(decideQa(snap(), qaExtra({ jobs: qaJobs(n), report: notComplete }))).toMatchObject({ kind: 'act', action: { type: 'qa' } });
    const n = EPISODE_LOOPS.qaReruns + 1;
    expect(decideQa(snap(), qaExtra({ jobs: qaJobs(n), report: notComplete }))).toMatchObject({ kind: 'hold', hold: { kind: 'qa', code: 'rounds-exhausted', key: `qa-reruns:cut-1:${n}` } });
    expect(decideQa(snap('QA', [resume(`qa-reruns:cut-1:${n}`)]), qaExtra({ jobs: qaJobs(n), report: notComplete }))).toMatchObject({ kind: 'act', action: { type: 'qa' } });
  });

  it("vision-review-budget is the owner's (a budget hold), never a rerun or a send-back; a live QA job waits", () => {
    const report = { id: 'r1', blocking: [{ check: 'vision-review-budget', target: 'EPISODE', detail: 'over the ceiling' }], reviewDone: false };
    // The frame can afford the review ($2 of $6 spent, the review's ceiling $1): a grant changes nothing, and the hold says what must change.
    const plain = decideQa(snap(), qaExtra({ report }));
    expect(plain).toMatchObject({ kind: 'hold', hold: { kind: 'budget', key: 'qa-budget:cut-1:1', choices: [{ action: 'CONTINUE', label: "Run QA again: the review's ceiling or the model's price was changed (up to $1.00)" }, { action: 'PROCEED', label: 'Go to approval without it: I will watch the whole video myself' }] } });
    expect(plain.kind === 'hold' && plain.hold.message).toContain('so a grant changes nothing');
    expect(decideQa(snap('QA', [resume('qa-budget:cut-1:1')]), qaExtra({ report }))).toMatchObject({ kind: 'act', action: { type: 'qa', cutId: 'cut-1' } });
    // The frame's cap binds ($5.60 of $6): the answer grants the frame what the review may need, once (review SHOULD-FIX 2).
    const short = qaExtra({ report, frame: { capUsd: 6, spentUsd: 5.6 } });
    expect(decideQa(snap(), short)).toMatchObject({ kind: 'hold', hold: { key: 'qa-budget:cut-1:1', choices: [{ label: 'Grant the frame $0.60 and run QA again' }, { action: 'PROCEED' }] } });
    const answered = snap('QA', [{ ...resume('qa-budget:cut-1:1'), createdAt: new Date(1000) }]);
    expect(decideQa(answered, short)).toMatchObject({ kind: 'act', action: { type: 'qa', grantUsd: 0.6, holdKey: 'qa-budget:cut-1:1' } });
    expect(decideQa(answered, { ...short, grants: [{ projectId: 'frame', usd: 0.6, holdKey: 'qa-budget:cut-1:1', createdAt: new Date(2000) }] })).toMatchObject({ kind: 'hold' });
    expect(decideQa(snap(), qaExtra({ jobs: [{ ...qaJobs(1)[0]!, status: 'RUNNING' }], report: null }))).toMatchObject({ kind: 'wait' });
    expect(decideQa(snap(), qaExtra({ jobs: [], report: null }))).toMatchObject({ kind: 'act', action: { type: 'qa' } });
  });

  it('KI-937 (M2): a QA job that finished with no report it can read is a failed check: the owner is asked, and their answer runs it again', () => {
    const none = qaExtra({ report: null });
    const held = decideQa(snap(), none);
    expect(held).toMatchObject({ kind: 'hold', hold: { kind: 'job-failed', code: 'job-failed', key: 'qa-failed:qa-1', choices: [{ action: 'CONTINUE', label: 'Run QA again (up to $1.00)' }] } });
    expect(held.kind === 'hold' && held.hold.message).toBe('The QA of cut v1 finished without a report that can be read: the cut is not judged without it');
    expect(decideQa(snap('QA', [resume('qa-failed:qa-1')]), none)).toMatchObject({ kind: 'act', action: { type: 'qa', cutId: 'cut-1' } });
    // A job that failed says its price too.
    expect(decideQa(snap(), qaExtra({ report: null, jobs: [{ ...qaJobs(1)[0]!, status: 'FAILED', error: 'boom' }] }))).toMatchObject({ kind: 'hold', hold: { key: 'qa-failed:qa-1', choices: [{ label: 'Run QA again (up to $1.00)' }] } });
  });

  it('KI-937 (H3): the owner may go to approval without the vision review; the cut is then packaged and judged, and its move to Gate 2 says the review was not made', () => {
    const proceed = (key: string): ResumeSnap => ({ ...resume(key), action: 'PROCEED' });
    const report = { id: 'r1', blocking: [{ check: 'vision-review-budget', target: 'EPISODE', detail: 'over the ceiling' }], reviewDone: false };
    // Neither hold comes back for this cut once they chose it, whichever of them they answered: the Judge is asked.
    for (const frame of [{ capUsd: 6, spentUsd: 2 }, { capUsd: 6, spentUsd: 5.6 }]) {
      expect(decideQa(snap('QA', [proceed('qa-budget:cut-1:1')]), qaExtra({ report, frame }))).toMatchObject({ kind: 'act', action: { type: 'judge', cutId: 'cut-1', again: false } });
    }
    // Not packaged yet: packaged first, as any cut is.
    expect(decideQa(snap('QA', [proceed('qa-budget:cut-1:1')]), qaExtra({ report, package: null }))).toMatchObject({ kind: 'act', action: { type: 'package' } });
    // Another cut's answer is not this cut's.
    expect(decideQa(snap('QA', [proceed('qa-budget:cut-9:1')]), qaExtra({ report }))).toMatchObject({ kind: 'hold', hold: { key: 'qa-budget:cut-1:1' } });
    // The reruns' hold offers it too, with what one more run may cost.
    const n = EPISODE_LOOPS.qaReruns + 1;
    const stuck = qaExtra({ jobs: qaJobs(n), report: notComplete });
    expect(decideQa(snap(), stuck)).toMatchObject({ kind: 'hold', hold: { key: `qa-reruns:cut-1:${n}`, choices: [{ action: 'CONTINUE', label: 'Run QA once more (up to $1.00)' }, { action: 'PROCEED', label: 'Go to approval without it: I will watch the whole video myself' }] } });
    expect(decideQa(snap('QA', [proceed(`qa-reruns:cut-1:${n}`)]), stuck)).toMatchObject({ kind: 'act', action: { type: 'judge' } });
    // The Judge's verdict takes it to Gate 2, and the reason kept with the move says the review was not made.
    const judgement = { id: 'j1', verdict: 'PASS' as const, summary: 'Keeps its promises.', score: 8.2, precheck: false, fixes: [], risks: [], createdAt: new Date(1000) };
    const moved = decideQa(snap('QA', [proceed('qa-budget:cut-1:1')]), qaExtra({ report, judgement }));
    expect(moved).toMatchObject({ kind: 'act', action: { type: 'gate2', judgementId: 'j1' } });
    expect(moved.kind === 'act' && moved.action.type === 'gate2' && moved.action.reason).toBe('The Judge passed cut v1 (8.2/10): Keeps its promises. QA did not finish its look at the pictures: the whole video is to be watched before it is approved');
    const reviewed = decideQa(snap(), qaExtra({ judgement }));
    expect(reviewed.kind === 'act' && reviewed.action.type === 'gate2' && reviewed.action.reason).toBe('The Judge passed cut v1 (8.2/10): Keeps its promises.');
  });
});

describe('FINAL verdicts and send-back counting', () => {
  const judged = (o: Partial<NonNullable<QaExtra['judgement']>>) => qaExtra({ judgement: { id: 'j1', verdict: 'PASS', summary: 'Keeps its promises.', score: 8.2, precheck: false, fixes: [], risks: [], createdAt: new Date(1000), ...o } });

  it('PASS goes to Gate 2; SEND_BACK routes while allowed; ESCALATE goes to Gate 2; too large holds; a budget refusal is judged again after a grant (KI-121)', () => {
    expect(decideQa(snap(), judged({}))).toMatchObject({ kind: 'act', action: { type: 'gate2', judgementId: 'j1', reason: expect.stringContaining('passed cut v1 (8.2/10)') } });
    expect(decideQa(snap(), judged({ verdict: 'SEND_BACK', fixes: [{ target: null, instruction: 'The second title promises more than S2 says' }] }))).toMatchObject({ kind: 'act', action: { type: 'reject', by: 'judge', plan: { routes: [{ kind: 'PACKAGE' }] } } });
    // SW-049: a fix that renders the presenter's parts (or a story) again is the owner's to ask for.
    const frame = decideQa(snap(), judged({ verdict: 'SEND_BACK', fixes: [{ target: 'T1', instruction: 'the join is abrupt' }] }));
    expect(frame).toMatchObject({ kind: 'act', action: { type: 'gate2', judgementId: 'j1' } });
    expect(frame.kind === 'act' && frame.action.type === 'gate2' && frame.action.reason).toContain(`The Judge would send cut v1 back (8.2/10), but ${RENDER_AGAIN_IS_YOURS}`);
    expect(decideQa(snap(), judged({ verdict: 'SEND_BACK', fixes: [{ target: null, instruction: 'uneven' }] }))).toMatchObject({ kind: 'act', action: { type: 'gate2' } });
    expect(decideQa(snap(), judged({ verdict: 'ESCALATE', summary: 'A person should look' }))).toMatchObject({ kind: 'act', action: { type: 'gate2' } });
    expect(decideQa(snap(), judged({ verdict: 'ESCALATE', precheck: true, summary: 'The episode is too large to judge: …' }))).toMatchObject({ kind: 'hold', hold: { kind: 'final', key: 'final-digest:cut-1' } });
    const refused = { verdict: 'ESCALATE' as const, precheck: true, summary: 'over the cap', risks: [{ flag: 'COST_OVERRUN', severity: 'HIGH', detail: 'x' }] };
    expect(decideQa(snap(), judged(refused))).toMatchObject({ kind: 'hold', hold: { kind: 'budget', key: 'final-budget:j1' } });
    expect(decideQa(snap(), { ...judged(refused), frameGrantAt: new Date(2000) })).toMatchObject({ kind: 'act', action: { type: 'judge', again: true } });
  });

  it("KI-937: the Judge's budget hold grants what the review is short of, as its refusal priced it; the Judge's usual call where it says no price", () => {
    const refused = (summary: string) => judged({ verdict: 'ESCALATE', precheck: true, summary, risks: [{ flag: 'COST_OVERRUN', severity: 'HIGH', detail: 'x' }] });
    const answered = snap('QA', [{ ...resume('final-budget:j1'), createdAt: new Date(1500) }]);
    // $5.95 spent of $6, the call priced at $0.25: $0.20 short.
    const priced = { ...refused("The Judge's call (about $0.25) would take this video to $6.20, over its budget of $6.00"), frame: { capUsd: 6, spentUsd: 5.95 } };
    expect(decideQa(snap(), priced)).toMatchObject({ kind: 'hold', hold: { key: 'final-budget:j1', choices: [{ action: 'CONTINUE', label: 'Grant the frame $0.20 and judge it again' }], numbers: { grantUsd: 0.2 } } });
    expect(decideQa(answered, priced)).toMatchObject({ kind: 'act', action: { type: 'judge', again: true, grantUsd: 0.2, holdKey: 'final-budget:j1' } });
    // No price in its words, and the frame's money does not explain the refusal: the Judge's usual call, as before.
    expect(decideQa(snap(), refused('over the cap'))).toMatchObject({ kind: 'hold', hold: { choices: [{ label: 'Grant the frame $0.15 and judge it again' }] } });
    expect(decideQa(answered, refused('over the cap'))).toMatchObject({ kind: 'act', action: { type: 'judge', again: true, grantUsd: 0.15 } });
  });

  it("KI-937 (M1): when the Judge cannot answer, the owner's \"I'll watch it myself\" takes the cut to Gate 2 unjudged, with a judgement that says so", () => {
    const watch: ResumeSnap = { ...resume('final-judge:cut-1'), action: 'PROCEED' };
    const unjudged = decideQa(snap('QA', [watch]), qaExtra());
    expect(unjudged).toMatchObject({ kind: 'act', action: { type: 'gate2', cutId: 'cut-1', judgementId: null, faults: { summary: 'The Judge could not answer for cut v1, so it was not judged: you chose to watch it yourself', fixes: [] } } });
    // "Ask the Judge again" asks again; an answer about another cut is not this cut's.
    expect(decideQa(snap('QA', [resume('final-judge:cut-1')]), qaExtra())).toMatchObject({ kind: 'act', action: { type: 'judge', again: false } });
    expect(decideQa(snap('QA', [{ ...watch, escalationKey: 'final-judge:cut-0' }]), qaExtra())).toMatchObject({ kind: 'act', action: { type: 'judge' } });
  });

  it("counts the Director's send-backs since the owner's last rejection, by the events' source; the owner's are not counted, whatever the owner is called", () => {
    const c = (version: number, status: string, rejectedSource: 'owner' | 'qa' | 'judge' | null) => ({ version, status, rejectedSource });
    expect(sendBacksUsed([])).toBe(0);
    expect(sendBacksUsed([c(1, 'REJECTED', 'qa'), c(2, 'READY', null)])).toBe(1);
    expect(sendBacksUsed([c(1, 'REJECTED', 'judge'), c(2, 'REJECTED', 'owner'), c(3, 'READY', null)])).toBe(0);
    expect(sendBacksUsed([c(1, 'REJECTED', 'owner'), c(2, 'REJECTED', 'qa'), c(3, 'REJECTED', 'judge')])).toBe(2);
    const exhausted = judged({ verdict: 'SEND_BACK', fixes: [{ target: null, instruction: 'The second title promises more than S2 says' }] });
    expect(decideQa(snap(), { ...exhausted, cuts: [cut(1, { id: 'c0', status: 'REJECTED', rejectedBy: 'judge', rejectedSource: 'judge' }), cut(2, { id: 'cut-1' })] })).toMatchObject({ kind: 'act', action: { type: 'gate2', reason: expect.stringContaining('the send-backs are used up') } });
    // An owner whose actor name is 'judge' rejected cut 1 at Gate 2: it is the owner's, and the Judge may still send cut 2 back.
    expect(decideQa(snap(), { ...exhausted, cuts: [cut(1, { id: 'c0', status: 'REJECTED', rejectedBy: 'judge', rejectedSource: 'owner' }), cut(2, { id: 'cut-1' })] })).toMatchObject({ kind: 'act', action: { type: 'reject', by: 'judge' } });
  });
});

describe('ASSEMBLING', () => {
  it('reuses the cut of the same manifest hash, makes v(N+1) otherwise, takes over a cut with no live job, holds a failed one', () => {
    expect(decideAssembling(snap('ASSEMBLING'), finish())).toMatchObject({ kind: 'status', to: 'QA' });
    expect(decideAssembling(snap('ASSEMBLING'), finish({ cuts: [] }))).toMatchObject({ kind: 'act', action: { type: 'cut', after: 0 } });
    const changed = finish({ segments: segments({ S1: { assetId: 'asset-S1-new' } }) });
    expect(decideAssembling(snap('ASSEMBLING'), changed)).toMatchObject({ kind: 'act', action: { type: 'cut', after: 1 } });
    const assembling = finish({ cuts: [cut(1, { status: 'ASSEMBLING' })], jobs: [{ id: 'a1', type: 'EPISODE_ASSEMBLE', status: 'FAILED', error: 'worker died', cutId: 'cut-1', createdAt: new Date() }] });
    expect(decideAssembling(snap('ASSEMBLING'), assembling)).toMatchObject({ kind: 'act', action: { type: 'job', cutId: 'cut-1' } });
    expect(decideAssembling(snap('ASSEMBLING'), { ...assembling, jobs: [{ ...assembling.jobs[0]!, status: 'RUNNING' }] })).toMatchObject({ kind: 'wait' });
    const failed = finish({ cuts: [cut(1, { status: 'FAILED' })] });
    expect(decideAssembling(snap('ASSEMBLING'), failed)).toMatchObject({ kind: 'hold', hold: { kind: 'job-failed', key: 'cut-failed:cut-1' } });
    expect(decideAssembling(snap('ASSEMBLING', [resume('cut-failed:cut-1')]), failed)).toMatchObject({ kind: 'act', action: { type: 'cut', after: 1 } });
    expect(decideAssembling(snap('ASSEMBLING'), finish({ segments: segments({ S2: { status: 'PLANNED' } }) }))).toMatchObject({ kind: 'status', to: 'PRODUCING' });
  });

  it("a failed cut's hold keeps what its job said without the error's class, and names no program (KI-933, KI-932, review)", () => {
    const job = (error: string | null, n = 1) => ({ id: `a${n}`, type: 'EPISODE_ASSEMBLE' as const, status: 'FAILED' as const, error, cutId: 'cut-1', createdAt: new Date(2026, 0, n) });
    const message = (s: FinishState) => {
      const d = decideAssembling(snap('ASSEMBLING'), s);
      return d.kind === 'hold' ? d.hold.message : null;
    };
    // A run stopped at its deadline, and a disk too full: each is the job's plain sentence, as the job stored it.
    const late = finish({ cuts: [cut(1, { status: 'FAILED' })], jobs: [job('Error: Burning in the captions took more than 3 hours and was stopped.')] });
    expect(message(late)).toBe('Cut v1 of the episode could not be assembled (Burning in the captions took more than 3 hours and was stopped): a failed cut is never assembled again by itself');
    const full = finish({ cuts: [cut(1, { status: 'FAILED' })], jobs: [job('Error: The server does not have enough free disk space to put this episode together: 1.0 GB free, about 9.5 GB needed.')] });
    expect(message(full)).toBe('Cut v1 of the episode could not be assembled (The server does not have enough free disk space to put this episode together: 1.0 GB free, about 9.5 GB needed): a failed cut is never assembled again by itself');
    for (const m of [message(late), message(full)]) expect(m).not.toMatch(/ffmpeg|Error:/);
    // Any other error keeps its own words, less the class; a job that said nothing is said so, as before.
    expect(message(finish({ cuts: [cut(1, { status: 'FAILED' })], jobs: [job("NonRetryableError: Cut v1's master is not what its segments make: 2 s short")] }))).toBe(
      "Cut v1 of the episode could not be assembled (Cut v1's master is not what its segments make: 2 s short): a failed cut is never assembled again by itself",
    );
    expect(message(finish({ cuts: [cut(1, { status: 'FAILED' })] }))).toBe('Cut v1 of the episode could not be assembled (its assembly failed): a failed cut is never assembled again by itself');
    // A cut that several jobs did not finish: the last one's words, the same way.
    const many = finish({ cuts: [cut(1, { status: 'ASSEMBLING' })], jobs: [1, 2, 3].map((n) => job('Error: Joining the picture took more than 30 minutes and was stopped.', n)) });
    expect(message(many)).toBe('Cut v1 of the episode could not be assembled (3 assembly jobs did not finish it; the last: Joining the picture took more than 30 minutes and was stopped): a failed cut is never assembled again by itself');
    // The owner's page still finds the step by the hold's first words.
    expect(message(late)).toMatch(/^Cut v\d+ of the episode could not be assembled/);
  });

  it("carries the re-encodes an ASSEMBLY fix asked for (all segments when it names none), and a rejected cut's own for unchanged segments", () => {
    const rejected = cut(1, { status: 'REJECTED', rejectedBy: 'qa', reencode: ['S2'] });
    const fix = { eventId: 'e', at: new Date(), requested: [true], failed: [{ count: 0, lastError: null }], data: { episodeId: 'x', cutId: 'cut-1', cutVersion: 1, source: 'qa' as const, by: 'qa', routes: [{ kind: 'ASSEMBLY' as const, segments: ['INTRO'], projectId: null, instructions: ['av'] }], grants: [], reason: 'r' } };
    const m = manifestOf({ segments: segments(), cuts: [rejected], fix });
    expect(m).toMatchObject({ reencode: ['INTRO', 'S2'], hash: plainHash(segments(), ['INTRO', 'S2']) });
    const all = manifestOf({ segments: segments(), cuts: [cut(1, { status: 'REJECTED' })], fix: { ...fix, data: { ...fix.data, routes: [{ ...fix.data.routes[0]!, segments: [] }] } } });
    expect('reencode' in all && all.reencode).toEqual([...ORDER.map((s) => s.key)].sort());
    // S2 rendered again since: its re-encode is not carried.
    expect(manifestOf({ segments: segments({ S2: { inputHash: 'new' } }), cuts: [rejected], fix: null })).toMatchObject({ reencode: [] });
  });

  it('an ASSEMBLY fix is kept once its cut exists: no other cut while it is assembled, and the READY cut goes on to QA (review MUST-FIX 1)', () => {
    const v1 = cut(1, { status: 'REJECTED', rejectedBy: 'qa', rejectionTarget: ['ASSEMBLY'] });
    const fix = { eventId: 'e', at: new Date(), requested: [true], failed: [{ count: 0, lastError: null }], data: { episodeId: 'x', cutId: 'cut-1', cutVersion: 1, source: 'qa' as const, by: 'qa', routes: [{ kind: 'ASSEMBLY' as const, segments: ['INTRO'], projectId: null, instructions: ['INTRO sound runs long'] }], grants: [], reason: 'r' } };
    const fixed = plainHash(segments(), ['INTRO']);
    // The first look after the fix: v2 with INTRO re-encoded.
    expect(decideAssembling(snap('ASSEMBLING'), finish({ cuts: [v1], fix }))).toMatchObject({ kind: 'act', action: { type: 'cut', after: 1, manifest: { reencode: ['INTRO'], hash: fixed } } });
    // v2 is being assembled (the newest cut is no longer the rejected one, so no fix is loaded): the look waits.
    const v2 = cut(2, { status: 'ASSEMBLING', reencode: ['INTRO'], manifestHash: fixed });
    const running = { id: 'a2', type: 'EPISODE_ASSEMBLE' as const, status: 'RUNNING' as const, error: null, cutId: 'cut-2', createdAt: new Date() };
    expect(manifestOf({ segments: segments(), cuts: [v1, v2], fix: null })).toMatchObject({ reencode: ['INTRO'], hash: fixed });
    expect(decideAssembling(snap('ASSEMBLING'), finish({ cuts: [v1, v2], jobs: [running] }))).toMatchObject({ kind: 'wait', why: 'cut v2 is being assembled' });
    // Even when a segment changed meanwhile: no new cut while an assembly runs.
    expect(decideAssembling(snap('ASSEMBLING'), finish({ cuts: [v1, v2], jobs: [running], segments: segments({ S1: { assetId: 'asset-S1-new' } }) }))).toMatchObject({ kind: 'wait' });
    // v2 READY: ASSEMBLING moves on to QA, and QA reviews v2 (not "the segments changed").
    const ready = { ...v2, status: 'READY' as const };
    expect(decideAssembling(snap('ASSEMBLING'), finish({ cuts: [v1, ready], jobs: [{ ...running, status: 'SUCCEEDED' }] }))).toMatchObject({ kind: 'status', to: 'QA' });
    expect(decideQa(snap('QA'), qaExtra({ cuts: [v1, ready], jobs: [], report: null, package: null }))).toMatchObject({ kind: 'act', action: { type: 'qa', cutId: 'cut-2' } });
    // A later cut (v2 rejected for a story) keeps INTRO's re-encode while INTRO is the same.
    const v2rejected = { ...v2, status: 'REJECTED' as const, rejectedBy: 'owner' };
    expect(manifestOf({ segments: segments({ S1: { assetId: 'asset-S1-new' } }), cuts: [v1, v2rejected], fix: null })).toMatchObject({ reencode: ['INTRO'] });
  });

  it("a story's and a connective segment's pictures together: the frame's fix waits until the story is made again; a failed request is asked again once, then held (review MUST-FIX 3)", () => {
    const v1 = cut(1, { status: 'REJECTED', rejectedBy: 'owner', rejectionTarget: ['S1', 'COLD_OPEN'] });
    const data = {
      episodeId: 'x',
      cutId: 'cut-1',
      cutVersion: 1,
      source: 'owner' as const,
      by: 'owner',
      grants: [],
      reason: 'r',
      routes: [
        { kind: 'STORY_VISUAL' as const, segments: ['S1'], projectId: 'story-1', instructions: ['S1: sharper'] },
        { kind: 'FRAME_VISUAL' as const, segments: ['COLD_OPEN'], projectId: null, instructions: ['COLD_OPEN: lighter'] },
      ],
    };
    const none = { count: 0, lastError: null };
    const fix = (requested: boolean[], failed: { count: number; lastError: string | null }[] = [none, none]) => ({ eventId: 'e', at: new Date(), data, requested, failed });
    const reopened = segments({ S1: { status: 'PLANNED' } });
    // At Gate 2: the story's render is asked for first.
    expect(fixDecision(snap('AWAITING_APPROVAL'), finish({ cuts: [v1], fix: fix([false, false]) }), 'AWAITING_APPROVAL')).toMatchObject({ kind: 'act', action: { type: 'request-fix', route: 0 } });
    // S1 is being made again: the frame's fix is not asked for (its render refuses to start), the episode goes to production.
    expect(fixDecision(snap('AWAITING_APPROVAL'), finish({ cuts: [v1], fix: fix([true, false]), segments: reopened }), 'AWAITING_APPROVAL')).toMatchObject({ kind: 'status', to: 'PRODUCING' });
    expect(fixDecision(snap('PRODUCING'), finish({ cuts: [v1], fix: fix([true, false]), segments: reopened }), 'PRODUCING')).toBeNull();
    // S1 made again: assembly asks for the frame's fix before it makes a cut.
    const ask = { kind: 'act', action: { type: 'request-fix', cutId: 'cut-1', route: 1 } };
    expect(decideAssembling(snap('ASSEMBLING'), finish({ cuts: [v1], fix: fix([true, false]) }))).toMatchObject(ask);
    // Its render failed once: asked again. Twice: the owner is told, and their answer allows one more.
    expect(decideAssembling(snap('ASSEMBLING'), finish({ cuts: [v1], fix: fix([true, false], [none, { count: 1, lastError: 'stopped (test)' }]) }))).toMatchObject(ask);
    const twice = finish({ cuts: [v1], fix: fix([true, false], [none, { count: 2, lastError: 'stopped (test)' }]) });
    const held = decideAssembling(snap('ASSEMBLING'), twice);
    expect(held).toMatchObject({ kind: 'hold', hold: { kind: 'job-failed', code: 'job-failed', key: 'fix-failed:cut-1:1:2', choices: [{ action: 'CONTINUE', label: 'Try it once more' }] } });
    expect(held.kind === 'hold' && held.hold.message).toBe("Cut v1's fix could not be made (COLD_OPEN: the presenter's parts rendered again with the fixes): it failed 2 times, the last: stopped (test)");
    expect(decideAssembling(snap('ASSEMBLING', [resume('fix-failed:cut-1:1:2')]), twice)).toMatchObject(ask);
    // Both asked for (the frame's render live or done): the next cut is made.
    expect(decideAssembling(snap('ASSEMBLING'), finish({ cuts: [v1], fix: fix([true, true]) }))).toMatchObject({ kind: 'act', action: { type: 'cut', after: 1 } });
  });
});

describe('PRODUCING on a sent-back cut', () => {
  it("starts the cut's fix and asks for its routes before production goes on; once they are asked for, production leads, to assembly too (A5b3 integration)", () => {
    const v1 = cut(1, { status: 'REJECTED', rejectedBy: 'judge' });
    const story = { kind: 'STORY_VISUAL' as const, segments: ['S1'], projectId: 'story-1', instructions: ['S1: sharper'] };
    const routed = (routes: { kind: 'STORY_VISUAL' | 'ASSEMBLY'; segments: string[]; projectId: string | null; instructions: string[] }[], requested: boolean[], failed = requested.map(() => ({ count: 0, lastError: null as string | null }))) => ({
      eventId: 'e',
      at: new Date(),
      requested,
      failed,
      data: { episodeId: 'x', cutId: 'cut-1', cutVersion: 1, source: 'judge' as const, by: 'judge', grants: [], reason: 'r', routes },
    });
    const reopened = segments({ S1: { status: 'PLANNED' } });
    // Only the fix is read on this path: production's own facts are not needed while the fix decides.
    const producing = (s: FinishState) => decideProducing(snap('PRODUCING'), { fix: s } as unknown as ProducingExtra);
    // The owner's rejection, brought here by REOPEN with its fix not started: started first.
    expect(producing(finish({ cuts: [cut(1, { status: 'REJECTED', rejectedBy: 'owner' })] }))).toMatchObject({ kind: 'act', action: { kind: 'FIX', fix: { type: 'start-fix', cutId: 'cut-1' } } });
    // A route whose request failed once: asked again; twice: the owner is told.
    expect(producing(finish({ cuts: [v1], fix: routed([story], [false], [{ count: 1, lastError: 'stopped' }]), segments: reopened }))).toMatchObject({ kind: 'act', action: { kind: 'FIX', fix: { type: 'request-fix', cutId: 'cut-1', route: 0 } } });
    expect(producing(finish({ cuts: [v1], fix: routed([story], [false], [{ count: 2, lastError: 'stopped' }]), segments: reopened }))).toMatchObject({ kind: 'hold', hold: { key: 'fix-failed:cut-1:0:2' } });
    // Every route asked for: null, production goes on (the story is made again; a stall is the stall watch's, waiting.ts).
    expect(producingFixDecision(snap('PRODUCING'), finish({ cuts: [v1], fix: routed([story], [true]), segments: reopened }))).toBeNull();
    // A fix that makes nothing again (ASSEMBLY): QA sends the episode to assembly; in PRODUCING production leads and goes
    // there itself once every segment is rendered, never to assembly and back with a segment unrendered.
    const reencode = routed([{ kind: 'ASSEMBLY', segments: ['S1'], projectId: null, instructions: ['S1: re-encode'] }], [true]);
    expect(fixDecision(snap('QA'), finish({ cuts: [v1], fix: reencode }), 'QA')).toMatchObject({ kind: 'status', to: 'ASSEMBLING' });
    expect(producingFixDecision(snap('PRODUCING'), finish({ cuts: [v1], fix: reencode, segments: reopened }))).toBeNull();
    // No cut sent back: nothing of the fix's.
    expect(producingFixDecision(snap('PRODUCING'), finish({ cuts: [cut(1, { status: 'READY' })] }))).toBeNull();
  });
});

describe('SW-028: the pilot goes out private; from episode 2 the owner\'s choice passes through', () => {
  it('the pilot is sent private with no publish time, whatever the owner sent, and says why; a later episode is sent as it came', () => {
    const at = '2026-12-10T17:00:00.000Z';
    const sent = { decision: 'APPROVE' as const, cutId: '00000000-0000-7000-8000-00000000000c', title: 'The town that lived 41 days backwards', privacy: 'public' as const, publishAt: at };
    expect(gate2Approval(sent, true)).toEqual({ input: { decision: 'APPROVE', cutId: sent.cutId, title: sent.title, privacy: 'private' }, privacyNote: PILOT_PRIVACY_NOTE });
    expect(gate2Approval({ decision: 'APPROVE', cutId: sent.cutId }, true)).toEqual({ input: { decision: 'APPROVE', cutId: sent.cutId, privacy: 'private' }, privacyNote: 'the pilot, SW-028' });
    expect(gate2Approval(sent, false)).toEqual({ input: sent, privacyNote: null });
    expect(gate2Approval({ decision: 'APPROVE', cutId: sent.cutId }, false)).toEqual({ input: { decision: 'APPROVE', cutId: sent.cutId }, privacyNote: null });
  });
});
