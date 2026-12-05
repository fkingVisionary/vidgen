import { MOUTH_LEVEL, NARRATOR_AWAY_REASONS, NARRATOR_MOUTH, encodeMouthLevels, narratorMouthOffFrames, presenterMascotFilesIn, type AnimationPresenterReport, type NarratorAwayReason } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { renderFactsOf } from './artifacts.ts';
import * as verdict from './verdict.ts';
import { NARRATOR_CORNER_FIX, narratorCornerFix, narratorFactsOf, precheck, renderPrecheck, type NarratorFacts, type RenderFacts } from './verdict.ts';

/**
 * The render's 'presenter' pre-check (SW-024, PRES design §5): the narrator's code-measurable faults are decided by
 * code before any paid call, a send-back where a render again with his corner kept clear fixes them, an escalation
 * where none does; a render that carries no narrator never trips it.
 */

const OPEN = MOUTH_LEVEL.open;

/** Time away by reason, every reason listed (ms). */
const awayBy = (o: Partial<Record<NarratorAwayReason, number>>) => Object.fromEntries(NARRATOR_AWAY_REASONS.map((k) => [k, o[k] ?? 0])) as Record<NarratorAwayReason, number>;

/** A 100 s story's measured narrator: on screen `coverage` of it (target 75%, floor `min`), away as `away` says (it adds up to the time away). */
function measured(coverage: number, away: Partial<Record<NarratorAwayReason, number>> = {}, overlaps = 0, min = 0.6): AnimationPresenterReport {
  const durationMs = 100_000;
  const onMs = Math.round(durationMs * coverage);
  const awayMs = durationMs - onMs;
  return {
    coverage,
    target: 0.75,
    min,
    onMs,
    awayMs,
    longestAwayMs: awayMs,
    windows: [{ fromMs: 0, toMs: onMs }, ...(awayMs ? [{ fromMs: onMs, toMs: durationMs, reason: 'template' as const }] : [])],
    away: awayBy(away),
    overlaps,
  };
}

const facts = (m: AnimationPresenterReport | null, mouthOffFrames: number | null = 0): NarratorFacts => ({ measured: m, drawn: null, mouthOffFrames, fps: 30 });
const CLEAN: RenderFacts = { failedChecks: [], missingCast: [], emptyScenes: [], lookFailing: [], lookThreshold: 6 };
const render = (n: NarratorFacts, extra: Partial<RenderFacts> = {}): RenderFacts => ({ ...CLEAN, ...extra, narrator: n });
const PRESENTER_FAILED = { name: 'presenter', detail: 'on screen 50% of the story (target 75%); longest away 12.4 s (2 maps); 0 overlaps' };

describe("the 'presenter' pre-check: a render with no narrator never trips it", () => {
  it('reads no narrator without the spec’s, whatever the report says, and judges the render as before', () => {
    const report = { checks: [{ name: 'probe', ok: true, detail: '1920×1080' }, { name: 'presenter', ok: false, detail: PRESENTER_FAILED.detail }], missingCast: [], look: { threshold: 6, scenes: [] }, presenter: measured(0.1, { template: 90_000 }, 9) };
    const spec = { scenes: [{ id: 'SH001', shotKey: 'SH001', template: 'stage', startMs: 0, endMs: 5000, params: { actors: [{}] } }] };
    expect(narratorFactsOf(report, spec)).toBeNull();
    expect(narratorFactsOf(report, { ...spec, narrator: null })).toBeNull();
    expect(narratorFactsOf(report, null)).toBeNull();
    const f = renderFactsOf(report, spec);
    expect(f.narrator).toBeUndefined();
    expect(precheck({ gate: 'ANIMATION', render: f })).toBeNull();
    expect(renderPrecheck(CLEAN)).toBeNull();
  });
});

describe("the 'presenter' pre-check of a render that carries the narrator", () => {
  it('passes him to the model when he is on screen for his share, over nothing, his mouth in time', () => {
    expect(renderPrecheck(render(facts(measured(0.76, { template: 24_000 }))))).toBeNull();
    // The floor itself is enough (the check is ok at coverage ≥ min).
    expect(renderPrecheck(render(facts(measured(0.6, { zone: 40_000 }))))).toBeNull();
    // The mouth not measured (an episode's story carries no word timings): nothing to decide on, no fault.
    expect(renderPrecheck(render(facts(measured(0.76, { template: 24_000 }), null)))).toBeNull();
  });

  it('below the floor because his corner was not clear: sent back, his corner kept clear in every scene', () => {
    const r = renderPrecheck(render(facts(measured(0.5, { zone: 30_000, look: 20_000 }))));
    expect(r).toEqual({
      verdict: 'SEND_BACK',
      summary: 'The render is not ready for you: the narrator on screen for 50% of the story (floor 60%)',
      fixes: [
        {
          instruction: `The narrator was on screen for 50% of the story, under its floor of 60%, mostly because his corner was not clear (away 30.0 s for people, props or words in it and 20.0 s where the look judge found him in the way): ${NARRATOR_CORNER_FIX}`,
          target: '*',
        },
      ],
      risks: [],
    });
    // Just under the floor is a fault; the floor is not.
    expect(renderPrecheck(render(facts(measured(0.599, { zone: 40_100 }))))?.verdict).toBe('SEND_BACK');
    expect(renderPrecheck(render(facts(measured(0.599, { zone: 40_100 }))))?.summary).toMatch(/on screen for 59\.9% of the story \(floor 60%\)$/);
    expect(renderPrecheck(render(facts(measured(0.6, { zone: 40_000 }))))).toBeNull();
    // The floor is the one the render was planned to (its report's), not a constant.
    expect(renderPrecheck(render(facts(measured(0.5, { zone: 50_000 }, 0, 0.45))))).toBeNull();
  });

  it('below the floor because of shots that need the whole frame: escalated to a person', () => {
    const r = renderPrecheck(render(facts(measured(0.5, { template: 30_000, zone: 20_000 }))));
    expect(r).toEqual({
      verdict: 'ESCALATE',
      summary: 'The narrator was on screen for only 50% of the story (its floor is 60%), and most of his time away (30.0 s of 50.0 s) is shots the storyboard planned to fill the whole frame, such as maps and documents, which a new render cannot change: decide whether to re-plan the storyboard or accept it',
      fixes: [],
      risks: [],
    });
    // Half his time away for the corner is enough to send it back; a millisecond less is not.
    expect(renderPrecheck(render(facts(measured(0.5, { template: 25_000, zone: 20_000, look: 5000 }))))?.verdict).toBe('SEND_BACK');
    expect(renderPrecheck(render(facts(measured(0.5, { template: 25_001, zone: 20_000, look: 4999 }))))?.verdict).toBe('ESCALATE');
    // The optional step-asides (the climax, wide shots, inserts) are not the corner either.
    expect(renderPrecheck(render(facts(measured(0.5, { climax: 6000, wide: 20_000, insert: 4000, look: 20_000 }))))?.verdict).toBe('ESCALATE');
    // Nothing away for the corner at all.
    expect(renderPrecheck(render(facts(measured(0.4, { template: 60_000 }))))?.verdict).toBe('ESCALATE');
  });

  it('his corner over a face, a pop or a label: sent back, his corner kept clear in every scene', () => {
    const r = renderPrecheck(render(facts(measured(0.8, { template: 20_000 }, 12))));
    expect(r).toEqual({
      verdict: 'SEND_BACK',
      summary: "The render is not ready for you: the narrator's corner over a face, a pop or a label in 12 frame(s)",
      fixes: [{ instruction: `The narrator's corner met a story face, a pop or a label in 12 frame(s): ${NARRATOR_CORNER_FIX}`, target: '*' }],
      risks: [],
    });
    expect(renderPrecheck(render(facts(measured(0.8, { template: 20_000 }, 1))))?.verdict).toBe('SEND_BACK');
    expect(renderPrecheck(render(facts(measured(0.8, { template: 20_000 }, 0))))).toBeNull();
  });

  it('his mouth moving with no narration heard: escalated (code timed it; a render again times it the same)', () => {
    expect(NARRATOR_MOUTH).toEqual({ slackMs: 300, faultMs: 500 });
    // 15 frames at 30 fps is half a second: a fault; 14 frames is noise.
    expect(renderPrecheck(render(facts(measured(0.8, { template: 20_000 }), 15)))).toEqual({
      verdict: 'ESCALATE',
      summary: "The narrator's mouth moves for 0.5 s while no narration is heard, so it is out of time with the voice, and a new render would draw it the same way: look at it yourself",
      fixes: [],
      risks: [],
    });
    expect(renderPrecheck(render(facts(measured(0.8, { template: 20_000 }), 14)))).toBeNull();
    expect(renderPrecheck(render({ ...facts(measured(0.8, { template: 20_000 }), 25), fps: 50 }))?.verdict).toBe('ESCALATE');
    expect(renderPrecheck(render({ ...facts(measured(0.8, { template: 20_000 }), 24), fps: 50 }))).toBeNull();
  });

  it('a render that shows him without measuring him: escalated', () => {
    expect(renderPrecheck(render(facts(null)))).toEqual({
      verdict: 'ESCALATE',
      summary: 'The render shows the narrator, but its report does not measure him (how much of the story he was on screen, what he covered): look at it yourself',
      fixes: [],
      risks: [],
    });
  });

  it("a failed 'presenter' check his measurements do not explain: escalated; one they explain is decided on them", () => {
    expect(renderPrecheck(render(facts(measured(0.8, { template: 20_000 })), { failedChecks: [PRESENTER_FAILED] }))).toEqual({
      verdict: 'ESCALATE',
      summary: `The narrator's automatic check failed (${PRESENTER_FAILED.detail}), but his measurements do not say why: look at it yourself`,
      fixes: [],
      risks: [],
    });
    expect(renderPrecheck(render(facts(measured(0.5, { zone: 50_000 })), { failedChecks: [PRESENTER_FAILED] }))?.verdict).toBe('SEND_BACK');
    expect(renderPrecheck(render(facts(measured(0.8, { template: 20_000 }, 3)), { failedChecks: [PRESENTER_FAILED] }))?.verdict).toBe('SEND_BACK');
    // Without the narrator the check is not his to decide (as before: only the digest shows it).
    expect(renderPrecheck({ ...CLEAN, failedChecks: [PRESENTER_FAILED] })).toBeNull();
  });

  it('an escalation keeps what a render again would also fix, and its fixes', () => {
    const r = renderPrecheck(render(facts(measured(0.8, { template: 20_000 }, 4), 30), { missingCast: ['character thijs'] }))!;
    expect(r.verdict).toBe('ESCALATE');
    expect(r.summary).toBe(
      "The narrator's mouth moves for 1.0 s while no narration is heard, so it is out of time with the voice, and a new render would draw it the same way: look at it yourself. A new render would also fix: 1 cast item(s) missing, the narrator's corner over a face, a pop or a label in 4 frame(s)",
    );
    expect(r.fixes.map((x) => x.target)).toEqual(['*', '*']);
    // Two escalations at once: each its own sentence.
    const both = renderPrecheck(render(facts(measured(0.4, { template: 60_000 }), 15)))!;
    expect(both.verdict).toBe('ESCALATE');
    expect(both.summary).toMatch(/^The narrator was on screen for only 40% .* accept it\. The narrator's mouth moves for 0\.5 s .* look at it yourself$/);
  });

  it('sends his faults back with the other faults, his fixes ahead of the per-scene ones so the cap never drops them', () => {
    const lookFailing = Array.from({ length: 25 }, (_, i) => ({ id: `SH${100 + i}`, shotKey: `SH${100 + i}`, score: 3, issues: ['a grey card'] }));
    const r = renderPrecheck(render(facts(measured(0.8, { template: 20_000 }, 2)), { missingCast: ['pose thijs:shocked'], lookFailing }))!;
    expect(r.verdict).toBe('SEND_BACK');
    expect(r.fixes).toHaveLength(20);
    expect(r.fixes.slice(0, 2).map((x) => x.instruction)).toEqual([expect.stringMatching(/^Characters missing/), expect.stringMatching(/^The narrator's corner met/)]);
    expect(r.summary).toBe("The render is not ready for you: 1 cast item(s) missing, 25 scene(s) under the look bar, the narrator's corner over a face, a pop or a label in 2 frame(s)");
  });

  it("his corner hint reads the corner he is drawn in (KI-357): Say What?'s v6 narrator, larger and past the edges, is given x 0.33; one without a scale or a bleed keeps the fixed text", () => {
    expect(NARRATOR_CORNER_FIX).toBe('stage people, props and words right of x 0.27, keeping the left fifth of the frame below the shoulders free for the narrator');
    const v6 = { height: 0.42, scale: 1.4, bleed: { left: 0.1, below: 0.18 } };
    expect(narratorCornerFix(v6)).toBe("stage people, props and words right of x 0.33, keeping the frame's left 0.24 below y 0.45 free for the narrator, who is drawn larger there");
    expect(narratorCornerFix({ height: 0.42 })).toBe(NARRATOR_CORNER_FIX);
    expect(narratorCornerFix(null)).toBe(NARRATOR_CORNER_FIX);
    const framed: NarratorFacts = { ...facts(measured(0.8, { template: 20_000 }, 3)), drawn: { ...v6, windows: [], reactions: [] } };
    expect(renderPrecheck(render(framed))?.fixes).toEqual([{ instruction: `The narrator's corner met a story face, a pop or a label in 3 frame(s): ${narratorCornerFix(v6)}`, target: '*' }]);
  });

  it('a broken file still escalates first', () => {
    expect(renderPrecheck(render(facts(measured(0.4, { zone: 60_000 })), { failedChecks: [{ name: 'probe', detail: 'no audio stream' }] }))).toMatchObject({ verdict: 'ESCALATE', summary: 'The video file fails its probe: no audio stream' });
  });
});

describe('the narrator facts of a render (narratorFactsOf)', () => {
  /** 3 s at 30 fps: the mouth open throughout. */
  const levels = Array.from({ length: 90 }, () => OPEN);
  const narrator = {
    files: presenterMascotFilesIn('mascot'),
    height: 0.42,
    windows: [{ fromMs: 0, toMs: 2000, halo: false, enter: 'cut', exit: 'slide' }],
    track: [
      { fromMs: 0, expression: 'default', pose: 'front' },
      { fromMs: 1500, expression: 'shocked', pose: 'shocked' },
    ],
    mouth: { levels: encodeMouthLevels(levels) },
  };
  const spec = {
    fps: 30,
    durationMs: 3000,
    scenes: [
      { id: 'SH001', shotKey: 'SH001', template: 'stage', startMs: 0, endMs: 1000 },
      { id: 'SH002', shotKey: 'SH002', template: 'map', startMs: 1000, endMs: 3000 },
    ],
    captions: { words: [{ text: 'Say', startMs: 0, endMs: 1000 }], style: 'bold' },
    narrator,
  };
  const report = { presenter: measured(0.67, { template: 1000 }) };

  it('reads his measurements, his windows and reactions (each with the scene it starts in), and his mouth against the words', () => {
    expect(narratorFactsOf(report, spec)).toEqual({
      measured: report.presenter,
      drawn: {
        height: 0.42,
        windows: [{ fromMs: 0, toMs: 2000 }],
        reactions: [
          { fromMs: 0, expression: 'default', pose: 'front', sceneId: 'SH001' },
          { fromMs: 1500, expression: 'shocked', pose: 'shocked', sceneId: 'SH002' },
        ],
      },
      // On screen for frames 0–59; the word is heard (with the slack) to 1300 ms, frame 39: frames 40–59 are open with nothing said.
      mouthOffFrames: 20,
      fps: 30,
    });
    // The render's facts carry them only through the Judge (artifacts.ts reads no narrator).
    expect(renderFactsOf(report, spec).narrator).toBeUndefined();
  });

  it('reads his scale and bleed where the spec has them (SW-031), and none where it has not', () => {
    const framed = narratorFactsOf(report, { ...spec, narrator: { ...narrator, scale: 1.4, bleed: { left: 0.1, below: 0.18 } } })!;
    expect(framed.drawn).toMatchObject({ height: 0.42, scale: 1.4, bleed: { left: 0.1, below: 0.18 } });
    expect(Object.keys(narratorFactsOf(report, spec)!.drawn!)).toEqual(['height', 'windows', 'reactions']);
  });

  it('a report without readable measurements, a spec without word timings or an unreadable narrator: each read as not known', () => {
    expect(narratorFactsOf({}, spec)?.measured).toBeNull();
    expect(narratorFactsOf({ presenter: { coverage: 2 } }, spec)?.measured).toBeNull();
    const { captions: _captions, ...noCaptions } = spec;
    expect(narratorFactsOf(report, noCaptions)?.mouthOffFrames).toBeNull();
    expect(narratorFactsOf(report, { ...spec, captions: { words: [], style: 'bold' } })?.mouthOffFrames).toBeNull();
    const broken = narratorFactsOf(report, { ...spec, narrator: { height: 0.42 } })!;
    expect(broken).toMatchObject({ measured: report.presenter, drawn: null, mouthOffFrames: null });
  });

  it("his mouth: the report's count wins over the spec's words; null or absent, the words are measured as before", () => {
    const { captions: _captions, ...noCaptions } = spec;
    // The animation job's count (members included: no captions in the spec) is read as it is, 0 too.
    expect(narratorFactsOf({ presenter: { ...report.presenter, mouthOffFrames: 7 } }, spec)?.mouthOffFrames).toBe(7);
    expect(narratorFactsOf({ presenter: { ...report.presenter, mouthOffFrames: 7 } }, noCaptions)?.mouthOffFrames).toBe(7);
    expect(narratorFactsOf({ presenter: { ...report.presenter, mouthOffFrames: 0 } }, spec)?.mouthOffFrames).toBe(0);
    // Not measured by the job (null) or a report written before the count (absent): the spec's words, as before.
    expect(narratorFactsOf({ presenter: { ...report.presenter, mouthOffFrames: null } }, spec)?.mouthOffFrames).toBe(20);
    expect(report.presenter).not.toHaveProperty('mouthOffFrames');
    expect(narratorFactsOf(report, spec)?.mouthOffFrames).toBe(20);
    // Neither: not measured.
    expect(narratorFactsOf({ presenter: { ...report.presenter, mouthOffFrames: null } }, noCaptions)?.mouthOffFrames).toBeNull();
    expect(narratorFactsOf(report, noCaptions)?.mouthOffFrames).toBeNull();
    // A count in a report that cannot be read is not taken (the measurements are missing: the render escalates on them).
    expect(narratorFactsOf({ presenter: { ...report.presenter, coverage: 2, mouthOffFrames: 3 } }, spec)).toMatchObject({ measured: null, mouthOffFrames: 20 });
    // The pre-check reads whichever it is: the job's count of 15 frames escalates a member's render the words could not measure.
    const member = narratorFactsOf({ presenter: { ...measured(0.8, { template: 20_000 }), mouthOffFrames: 15 } }, noCaptions)!;
    expect(renderPrecheck(render(member))).toMatchObject({ verdict: 'ESCALATE', summary: expect.stringMatching(/^The narrator's mouth moves for 0\.5 s while no narration is heard/) });
    expect(renderPrecheck(render({ ...member, mouthOffFrames: 14 }))).toBeNull();
  });

  it('measures the words with the shared core function and its thresholds (no copy in the judge)', () => {
    const words = [{ startMs: 0, endMs: 1000 }];
    expect(narratorFactsOf(report, spec)?.mouthOffFrames).toBe(narratorMouthOffFrames(levels, [{ fromMs: 0, toMs: 2000 }], words, 30));
    expect(NARRATOR_MOUTH).toEqual({ slackMs: 300, faultMs: 500 });
    expect(Object.keys(verdict)).not.toContain('narratorMouthOffFrames');
    expect(Object.keys(verdict)).not.toContain('NARRATOR_MOUTH');
  });
});
