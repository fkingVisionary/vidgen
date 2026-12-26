import { FRAME_CHECKS, frameReport, type FrameFinding } from '@docengine/script';
import { LOOK_BROKEN_MAX, MOUTH_LEVEL, NARRATOR_AWAY_REASONS, NARRATOR_MOUTH, encodeMouthLevels, narratorMouthOffFrames, presenterMascotFilesIn, type AnimationPresenterReport, type NarratorAwayReason } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { renderFactsOf } from './artifacts.ts';
import { renderFaultsMessage } from './autopilot.ts';
import { SEND_BACK_LIMITS } from './budget.ts';
import * as verdict from './verdict.ts';
import { NARRATOR_CORNER_FIX, RENDER_LEFT_LEAD, narratorCornerFix, narratorFactsOf, precheck, renderDecision, renderPrecheck, type NarratorFacts, type RenderFacts } from './verdict.ts';

/**
 * The render's 'presenter' pre-check (SW-024, PRES design §5): the narrator's code-measurable faults are decided by
 * code before any paid call, and every one goes to the owner, as a finished render is never sent back for a new render:
 * a part of what is left, with the fix his corner needs, where staging could have fixed it; its own sentence where no
 * render does. A render that carries no narrator never trips it.
 */

const OPEN = MOUTH_LEVEL.open;
/** How the owner is told what a finished render still has wrong, and what they are asked to decide. */
const LEFT = 'The render fixed what it could while it was made; these are left: ';
const WHOLE = 'Watch the render and decide whether to keep it or re-plan it in the storyboard';
const SHOT = 'Watch the shot and decide whether to keep the render or re-plan the shot in the storyboard';
const SHOTS = 'Watch those shots and decide whether to keep the render or re-plan them in the storyboard';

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

  it('below the floor because his corner was not clear: escalated with what is left, the fix keeping his corner clear in every scene kept', () => {
    const r = renderPrecheck(render(facts(measured(0.5, { zone: 30_000, look: 20_000 }))));
    expect(r).toEqual({
      verdict: 'ESCALATE',
      summary: `${LEFT}the narrator on screen for 50% of the story (floor 60%). ${WHOLE}`,
      fixes: [
        {
          instruction: `The narrator was on screen for 50% of the story, under its floor of 60%, mostly because his corner was not clear (away 30.0 s for people, props or words in it and 20.0 s where the look judge found him in the way): ${NARRATOR_CORNER_FIX}`,
          target: '*',
        },
      ],
      risks: [],
    });
    // Just under the floor is a fault; the floor is not.
    expect(renderPrecheck(render(facts(measured(0.599, { zone: 40_100 }))))?.verdict).toBe('ESCALATE');
    expect(renderPrecheck(render(facts(measured(0.599, { zone: 40_100 }))))?.summary).toMatch(/on screen for 59\.9% of the story \(floor 60%\)\. Watch the render/);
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
    // Half his time away for the corner makes it the corner's fault (a part of what is left, with its fix); a millisecond less does not.
    expect(renderPrecheck(render(facts(measured(0.5, { template: 25_000, zone: 20_000, look: 5000 }))))).toMatchObject({ verdict: 'ESCALATE', summary: expect.stringMatching(/^The render fixed what it could/), fixes: [{ target: '*' }] });
    expect(renderPrecheck(render(facts(measured(0.5, { template: 25_001, zone: 20_000, look: 4999 }))))).toMatchObject({ verdict: 'ESCALATE', summary: expect.stringMatching(/^The narrator was on screen for only 50%/), fixes: [] });
    // The optional step-asides (the climax, wide shots, inserts) are not the corner either.
    expect(renderPrecheck(render(facts(measured(0.5, { climax: 6000, wide: 20_000, insert: 4000, look: 20_000 }))))?.verdict).toBe('ESCALATE');
    // Nothing away for the corner at all.
    expect(renderPrecheck(render(facts(measured(0.4, { template: 60_000 }))))?.verdict).toBe('ESCALATE');
  });

  it('his corner over a face, a pop or a label: escalated with what is left, the fix keeping his corner clear in every scene kept', () => {
    const r = renderPrecheck(render(facts(measured(0.8, { template: 20_000 }, 12))));
    expect(r).toEqual({
      verdict: 'ESCALATE',
      summary: `${LEFT}the narrator's corner over a face, a pop or a label in 12 frame(s). ${WHOLE}`,
      fixes: [{ instruction: `The narrator's corner met a story face, a pop or a label in 12 frame(s): ${NARRATOR_CORNER_FIX}`, target: '*' }],
      risks: [],
    });
    expect(renderPrecheck(render(facts(measured(0.8, { template: 20_000 }, 1))))?.verdict).toBe('ESCALATE');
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
    expect(renderPrecheck(render(facts(measured(0.5, { zone: 50_000 })), { failedChecks: [PRESENTER_FAILED] }))).toMatchObject({ verdict: 'ESCALATE', summary: expect.stringMatching(/^The render fixed what it could/), fixes: [{ target: '*' }] });
    expect(renderPrecheck(render(facts(measured(0.8, { template: 20_000 }, 3)), { failedChecks: [PRESENTER_FAILED] }))).toMatchObject({ verdict: 'ESCALATE', summary: expect.stringMatching(/^The render fixed what it could/), fixes: [{ target: '*' }] });
    // Without the narrator the check is not his to decide (as before: only the digest shows it).
    expect(renderPrecheck({ ...CLEAN, failedChecks: [PRESENTER_FAILED] })).toBeNull();
  });

  it("his faults no render fixes come first, each its own sentence, then what is left, and the fixes are kept", () => {
    const r = renderPrecheck(render(facts(measured(0.8, { template: 20_000 }, 4), 30), { missingCast: ['character thijs'] }))!;
    expect(r.verdict).toBe('ESCALATE');
    expect(r.summary).toBe(
      `The narrator's mouth moves for 1.0 s while no narration is heard, so it is out of time with the voice, and a new render would draw it the same way: look at it yourself. ${LEFT}1 cast item(s) missing; the narrator's corner over a face, a pop or a label in 4 frame(s). ${WHOLE}`,
    );
    expect(r.fixes.map((x) => x.target)).toEqual(['*', '*']);
    // Two escalations at once: each its own sentence.
    const both = renderPrecheck(render(facts(measured(0.4, { template: 60_000 }), 15)))!;
    expect(both.verdict).toBe('ESCALATE');
    expect(both.summary).toMatch(/^The narrator was on screen for only 40% .* accept it\. The narrator's mouth moves for 0\.5 s .* look at it yourself$/);
  });

  it('gives his faults to the owner with the other faults, his fixes ahead of the per-scene ones so the cap never drops them', () => {
    const lookFailing = Array.from({ length: 25 }, (_, i) => ({ id: `SH${100 + i}`, shotKey: `SH${100 + i}`, score: 3, issues: ['a grey card'] }));
    const r = renderPrecheck(render(facts(measured(0.8, { template: 20_000 }, 2)), { missingCast: ['pose thijs:shocked'], lookFailing }))!;
    expect(r.verdict).toBe('ESCALATE');
    expect(r.fixes).toHaveLength(20);
    expect(r.fixes.slice(0, 2).map((x) => x.instruction)).toEqual([expect.stringMatching(/^Characters missing/), expect.stringMatching(/^The narrator's corner met/)]);
    expect(r.summary).toBe(`${LEFT}1 cast item(s) missing; 25 scene(s) the look judge calls broken (SH100, SH101, SH102, SH103, SH104, SH105, …); the narrator's corner over a face, a pop or a label in 2 frame(s). ${SHOTS}`);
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

describe("the render's information checks and staging rules as the Judge reads them (KI-320, KI-353)", () => {
  /** A story render of a channel with staging rules and sound effects, its report as the animation job writes it. */
  const PEOPLE = "nobody is on screen of its 3.5 s: stage the story's people in it for most of the shot, doing what the narration says (an absence through onlookers at what is missing, a legend through a teller and listeners, a record through a clerk or a reader)";
  const POPS = 'floating text on the picture ("15 A DAY?", "?"): the channel draws no words, no "?" and no "!" on the picture; tell it with what the people do';
  const PROPS = 'prop clog: it would hang in mid-air: its bottom is at y 0.41, on no surface of the set (the floor line is at 0.82): a prop rests on the floor or a table top (placement "rests"), or is held by a character (a pose), never on a wall, a window sill or a shelf, never in the air';
  // PILOT-FIX-6 (KI-649): story 1's third render dropped its courtroom's clerk and judges, written under keys nobody had.
  const CAST =
    '3 actor(s) dropped ("clerk", "judge1", "judge2"): no character "court-clerk", "court-judge" in the cast: give each of them a key of the cast this shot may use (the-robbers-1, newspaper-reader), or ask newCast.characters for one generic person the shot needs, under the key its actor uses (subjectKey null, basis GENERIC; 1 of the render\'s 5 extra people left)';
  // KI-739: story 1's fourth render left the fake bombs, the phones and the cash sacks under the burned captions.
  const CAPTIONS =
    "prop p1 (decoy plastic box) under the captions for 100% of its time: the captions are burned over the bottom middle of the picture (x 0.25–0.75, y 0.71–0.93), so keep the story's objects, faces and hands out of it (an object rests on a table top or on the floor right of x 0.80 with the people to its left, or is held in a pose; a seated, kneeling or crouching person is staged right of x 0.80 too, so their hands stay above the captions)";
  const REASONS = { people: PEOPLE, 'no-pops': POPS, 'props-grounded': PROPS, cast: CAST, captions: CAPTIONS } as const;
  const WHAT = { people: 'nobody is on screen of its 3.5 s', 'no-pops': 'floating text on the picture ("15 A DAY?", "?")', 'props-grounded': 'prop clog: it would hang in mid-air: its bottom is at y 0.41, on no surface of the set (the floor line is at 0.82)', cast: '3 actor(s) dropped ("clerk", "judge1", "judge2"): no character "court-clerk", "court-judge" in the cast', captions: 'prop p1 (decoy plastic box) under the captions for 100% of its time' } as const;
  const RULE = { people: "the people rule (the story's people on screen for most of every shot)", 'no-pops': 'the no-floating-words rule (no words, "?" or "!" drawn on the picture)', 'props-grounded': 'the grounded-props rule (a prop rests on the floor or a table, or is held)', cast: 'the known-cast rule (every person a shot stages is a character of the cast, never one dropped for a key nobody has)', captions: 'the captions rule (no object, face or hands of the story under the burned captions)' } as const;
  /** The render's check detail for a rule one shot still breaks (the cast check counts the actors first). */
  const failed = (name: keyof typeof REASONS) => `${name === 'cast' ? '3 actor(s) dropped as unknown cast; ' : ''}1 shot(s) still break it after the re-staging: SH002 (${REASONS[name].split(':')[0]})`;
  const sound = [
    { name: 'sfx-levels', ok: true, detail: '3 effect(s) keep the rule' },
    { name: 'sfx', ok: false, detail: '1 ambience bed(s) and 2 spot effect(s) in the mix (3 generated, 0 reused); 1 could not be had (refused): the story renders without them' },
    { name: 'music', ok: false, detail: 'no music: narration only' },
  ];
  const storyReport = (check: keyof typeof REASONS | null, extra: { name: string; ok: boolean; detail: string }[] = []) => ({
    checks: [
      { name: 'probe', ok: true, detail: '1920×1080' },
      ...sound,
      ...extra,
      ...(['people', 'no-pops', 'props-grounded', 'cast', 'captions'] as const).map((name) => ({ name, ok: name !== check, detail: name === check ? failed(name) : 'kept (SH002 re-staged before the render)' })),
    ],
    missingCast: [],
    look: { threshold: 6, scenes: [] },
    staging: { problems: check ? [{ check, sceneId: 'SH002', shotKey: 'SH002', reason: REASONS[check] }] : [] },
  });
  const spec = { scenes: [{ id: 'SH002', shotKey: 'SH002', template: 'stage', startMs: 0, endMs: 3500, params: { actors: [{}] } }] };

  it("never reads the information checks (music, sfx) as failed; the sound effects' level rule is a failed check", () => {
    const f = renderFactsOf(storyReport(null), spec);
    expect(f.failedChecks).toEqual([]);
    expect(f).not.toHaveProperty('staging');
    // Sounds that could not be had: the render is as designed, nothing for the owner (the model judges it).
    expect(renderPrecheck(f)).toBeNull();
    expect(renderFactsOf(storyReport(null, [{ name: 'sfx-levels', ok: false, detail: 'S2 more than 3 dB short of the rule (see the sfx levels report)' }]), spec).failedChecks).toEqual([{ name: 'sfx-levels', detail: 'S2 more than 3 dB short of the rule (see the sfx levels report)' }]);
  });

  it("gives the sound effects' level rule to the owner as the music's: one fix for every scene, never a new render", () => {
    const f = renderFactsOf({ ...storyReport(null), checks: [{ name: 'probe', ok: true, detail: '1920×1080' }, { name: 'sfx-levels', ok: false, detail: 'all effects together break the rule (under the voice, or above the music) (see the sfx levels report)' }] }, spec);
    expect(renderPrecheck(f)).toEqual({
      verdict: 'ESCALATE',
      summary: `${LEFT}the sound effects' level rule broken. ${WHOLE}`,
      fixes: [{ instruction: "The mix breaks the sound effects' level rule: all effects together break the rule (under the voice, or above the music) (see the sfx levels report)", target: '*' }],
      risks: [],
    });
    // The channel owner's decision: a finished render is never sent back for a new render.
    expect(SEND_BACK_LIMITS.ANIMATION).toBe(0);
  });

  for (const check of ['people', 'no-pops', 'props-grounded', 'cast', 'captions'] as const) {
    it(`a shot still breaking '${check}' after the render's re-staging: held for the owner at once, the shot and the rule named, never a new render`, () => {
      const f = renderFactsOf(storyReport(check), spec);
      expect(f.failedChecks).toEqual([{ name: check, detail: failed(check) }]);
      expect(f.staging).toEqual([{ check, shotKey: 'SH002', reason: REASONS[check] }]);
      // The shot's own reason in the render's words, its fix kept for that shot (for the owner, and a re-plan).
      const held = renderPrecheck(f);
      expect(held).toEqual({
        verdict: 'ESCALATE',
        summary: `${LEFT}${RULE[check]} still broken in shot SH002 (${WHAT[check]}). ${SHOT}`,
        fixes: [{ instruction: `${check.toUpperCase()}: ${REASONS[check]} (still broken after the render's own re-staging)`, target: 'SH002' }],
        risks: [],
      });
      expect(held!.summary).not.toMatch(/render(ed)? again|new render|not ready for you/);
    });
  }

  it('names every shot and rule left; a report without staging is read from the check', () => {
    const r: RenderFacts = {
      ...CLEAN,
      failedChecks: [{ name: 'people', detail: 'x' }, { name: 'props-grounded', detail: 'y' }],
      lookFailing: [{ id: 'SH009', shotKey: 'SH009', score: 4, issues: ['too dark'] }],
      staging: [
        { check: 'people', shotKey: 'SH002', reason: PEOPLE },
        { check: 'people', shotKey: 'SH005', reason: "people are on screen for only 1.2 s of its 4.0 s: stage the story's people in it" },
        { check: 'props-grounded', shotKey: 'SH005', reason: PROPS },
      ],
    };
    expect(renderPrecheck(r)).toMatchObject({
      verdict: 'ESCALATE',
      summary: `${LEFT}1 scene(s) under the look bar (SH009); ${RULE.people} still broken in shots SH002 (nobody is on screen of its 3.5 s) and SH005 (people are on screen for only 1.2 s of its 4.0 s); ${RULE['props-grounded']} still broken in shot SH005 (${WHAT['props-grounded']}). ${SHOTS}`,
    });
    expect(renderPrecheck(r)!.fixes.map((x) => x.target)).toEqual(['SH002', 'SH005', 'SH005', 'SH009']);
    // A report written before the staging field: the check's detail, every scene's.
    const old: RenderFacts = { ...CLEAN, failedChecks: [{ name: 'no-pops', detail: '1 shot(s) still break it after the re-staging: SH003 (floating text on the picture ("?"))' }] };
    expect(renderPrecheck(old)).toMatchObject({
      verdict: 'ESCALATE',
      summary: `${LEFT}${RULE['no-pops']} still broken: 1 shot(s) still break it after the re-staging: SH003 (floating text on the picture ("?")). ${WHOLE}`,
      fixes: [{ target: '*' }],
    });
  });

  it('a channel without staging rules or sound effects: its facts are as they were, its broken level rule goes to the owner', () => {
    const report = { checks: [{ name: 'probe', ok: true, detail: '1920×1080' }, { name: 'music', ok: false, detail: 'no music: narration only' }, { name: 'music-levels', ok: false, detail: 'a cue breaks the level rule' }], missingCast: [], look: { threshold: 6, scenes: [] } };
    const f = renderFactsOf(report, spec);
    expect(f).toEqual({ failedChecks: [{ name: 'music-levels', detail: 'a cue breaks the level rule' }], missingCast: [], emptyScenes: [], lookFailing: [], lookThreshold: 6 });
    expect(Object.keys(f)).toEqual(['failedChecks', 'missingCast', 'emptyScenes', 'lookFailing', 'lookThreshold']);
    expect(renderPrecheck(f)).toEqual({ verdict: 'ESCALATE', summary: `${LEFT}the music level rule broken. ${WHOLE}`, fixes: [{ instruction: 'The mix breaks the level rule: a cue breaks the level rule', target: '*' }], risks: [] });
  });
});

describe('a finished render is never sent back for a new render (the channel owner, 2026-12-07)', () => {
  const RULE_PEOPLE = "the people rule (the story's people on screen for most of every shot)";
  const PEOPLE_SH002 = { check: 'people' as const, shotKey: 'SH002', reason: "nobody is on screen of its 3.5 s: stage the story's people in it" };
  /** Every fault the pre-check knows, alone and together. */
  const FAULTS: Record<string, Partial<RenderFacts>> = {
    cast: { missingCast: ['character thijs'] },
    empty: { emptyScenes: [{ id: 'S3', shotKey: 'SH003' }, { id: 'S7', shotKey: null }] },
    look: { lookFailing: [{ id: 'SH009', shotKey: 'SH009', score: 4, issues: ['too dark'] }] },
    sets: { failedChecks: [{ name: 'sets', detail: '2 scene(s) without a set: give each a set' }] },
    staging: { failedChecks: [{ name: 'people', detail: 'x' }], staging: [PEOPLE_SH002] },
    music: { failedChecks: [{ name: 'music-levels', detail: 'a cue breaks the level rule' }] },
    sfx: { failedChecks: [{ name: 'sfx-levels', detail: 'S2 is too loud' }] },
  };

  it('escalates whatever is left, never SEND_BACK, the fixes kept and no word of a render again', () => {
    for (const [name, extra] of Object.entries(FAULTS)) {
      const r = renderPrecheck({ ...CLEAN, ...extra });
      expect(r, name).toMatchObject({ verdict: 'ESCALATE', summary: expect.stringMatching(/^The render fixed what it could while it was made; these are left: /) });
      expect(r!.fixes.length, name).toBeGreaterThan(0);
      expect(r!.summary, name).not.toMatch(/render(ed)? again|not ready for you/);
    }
    const all = renderPrecheck({ ...CLEAN, ...FAULTS.cast, ...FAULTS.empty, ...FAULTS.look, staging: [PEOPLE_SH002], failedChecks: [...FAULTS.sets!.failedChecks!, { name: 'people', detail: 'x' }, ...FAULTS.music!.failedChecks!, ...FAULTS.sfx!.failedChecks!] })!;
    expect(all.verdict).toBe('ESCALATE');
    expect(all.summary).toBe(
      `${LEFT}1 cast item(s) missing; 2 scene(s) with nobody on stage (SH003, S7); 1 scene(s) under the look bar (SH009); scenes without a set; ${RULE_PEOPLE} still broken in shot SH002 (nobody is on screen of its 3.5 s); the music level rule broken; the sound effects' level rule broken. ${SHOTS}`,
    );
    expect(RENDER_LEFT_LEAD).toBe(LEFT);
  });

  it('says the scenes the look judge calls broken apart from the ones only under its bar, and first (KI-900)', () => {
    // As the look judge gives them: in the story's order, the broken ones among the rest.
    const lookFailing = [
      { id: 'SH010', shotKey: 'SH010', score: 5, issues: ['a little flat'] },
      { id: 'SH011', shotKey: 'SH011', score: 2, issues: ['the cash the line names is not in the picture'] },
      { id: 'SH012', shotKey: 'SH012', score: 7, issues: ['the sign is small'] },
      { id: 'SH013', shotKey: 'SH013', score: LOOK_BROKEN_MAX, issues: ['one man stands over another'] },
      { id: 'SH014', shotKey: 'SH014', score: LOOK_BROKEN_MAX + 1, issues: ['crowded'] },
    ];
    const r = renderPrecheck({ ...CLEAN, lookThreshold: 8, lookFailing })!;
    expect(r.verdict).toBe('ESCALATE');
    expect(r.summary).toBe(`${LEFT}2 scene(s) the look judge calls broken (SH011, SH013); 3 scene(s) under the look bar (SH010, SH012, SH014). ${SHOTS}`);
    // The broken scenes' fixes come first, so the cap of 20 drops the scenes only short of the bar before any broken one.
    expect(r.fixes.map((x) => x.target)).toEqual(['SH011', 'SH013', 'SH010', 'SH012', 'SH014']);
    expect(r.fixes[0]!.instruction).toBe('SH011 is broken for the look judge (2/10, bar 8): the cash the line names is not in the picture');
    expect(r.fixes[2]!.instruction).toBe('SH010 scored 5/10 (bar 8): a little flat');
    const many = [...Array.from({ length: 30 }, (_, i) => ({ id: `SH${200 + i}`, shotKey: `SH${200 + i}`, score: 6, issues: ['flat'] })), { id: 'SH300', shotKey: 'SH300', score: 1, issues: ['an empty card'] }];
    expect(renderPrecheck({ ...CLEAN, lookThreshold: 8, lookFailing: many })!.fixes[0]!.target).toBe('SH300');
    // A hundred scenes a point short never crowd out a fix for the whole render: theirs are the last, the cap drops them first.
    const crowded = renderPrecheck({ ...CLEAN, lookThreshold: 8, lookFailing: many, failedChecks: [{ name: 'sets', detail: 'two scenes have no set' }, { name: 'music-levels', detail: 'a cue breaks the level rule' }] })!;
    expect(crowded.fixes).toHaveLength(20);
    expect(crowded.fixes.slice(0, 3).map((x) => x.instruction)).toEqual(['SH300 is broken for the look judge (1/10, bar 8): an empty card', 'two scenes have no set', 'The mix breaks the level rule: a cue breaks the level rule']);
    expect(crowded.fixes.slice(3).every((x) => / scored 6\/10 \(bar 8\)/.test(x.instruction))).toBe(true);
    // No broken scene: the sentence is the one it was.
    expect(renderPrecheck({ ...CLEAN, lookFailing: [lookFailing[0]!, lookFailing[2]!] })!.summary).toBe(`${LEFT}2 scene(s) under the look bar (SH010, SH012). ${SHOTS}`);
  });

  it('keeps the summary within its bound, the decision asked of the owner whole', () => {
    const lookFailing = Array.from({ length: 30 }, (_, i) => ({ id: `SH${100 + i}`, shotKey: `SH${100 + i}`, score: 2, issues: ['x'.repeat(400)] }));
    const staging = Array.from({ length: 30 }, (_, i) => ({ check: 'people' as const, shotKey: `SH${200 + i}`, reason: `${'nobody is on screen '.repeat(10)}: stage them` }));
    const r = renderPrecheck({ ...CLEAN, lookFailing, staging, failedChecks: [{ name: 'people', detail: 'x' }] })!;
    expect(r.verdict).toBe('ESCALATE');
    expect(r.summary.length).toBeLessThanOrEqual(1800);
    expect(r.summary.startsWith(LEFT)).toBe(true);
    expect(r.summary.endsWith(`…. ${SHOTS}`)).toBe(true);
    expect(r.fixes).toHaveLength(20);
    // With the narrator's own sentences ahead of it, too.
    const withHim = renderPrecheck(render(facts(measured(0.4, { template: 60_000 }), 15), { lookFailing, staging, failedChecks: [{ name: 'people', detail: 'x' }] }))!;
    expect(withHim.summary.length).toBeLessThanOrEqual(1800);
    expect(withHim.summary).toMatch(/^The narrator was on screen for only 40% .* look at it yourself\. The render fixed what it could/);
    expect(withHim.summary.endsWith(SHOTS)).toBe(true);
  });

  it('asks the owner about the shot, those shots, or the render as a whole, by the shots its fixes name', () => {
    expect(renderDecision([])).toBe(WHOLE);
    expect(renderDecision([{ instruction: 'a', target: '*' }, { instruction: 'b', target: null }])).toBe(WHOLE);
    expect(renderDecision([{ instruction: 'a', target: 'SH002' }, { instruction: 'b', target: 'SH002' }, { instruction: 'c', target: '*' }])).toBe(SHOT);
    expect(renderDecision([{ instruction: 'a', target: 'SH002' }, { instruction: 'b', target: 'SH005' }])).toBe(SHOTS);
  });

  it('a render with nothing measured wrong is the model’s to judge; a broken file or no report still escalates on its own', () => {
    expect(renderPrecheck(CLEAN)).toBeNull();
    expect(renderPrecheck({ ...CLEAN, ...FAULTS.cast, failedChecks: [{ name: 'probe', detail: 'no video stream' }] })).toEqual({ verdict: 'ESCALATE', summary: 'The video file fails its probe: no video stream', fixes: [], risks: [] });
    expect(renderPrecheck(undefined)).toEqual({ verdict: 'ESCALATE', summary: 'The render has no report to judge: look at it yourself', fixes: [], risks: [] });
  });
});

describe("the finished file's flash and blank frames (FILECHECK-1, KI-897): the render's fault, never the storyboard's", () => {
  const LEAD = 'A fault of the render, not of the storyboard: ';
  const CURE = 'rendering it again is the cure for now';
  const KEEP_OR_AGAIN = 'or render it again: the storyboard needs no change';
  const BLANK_34 = "SH034: 1 frame blank at 2:36.20 (at the shot's first frames): 88% of the picture one flat colour (#3f5397), 70% or more is blank for this shot";
  const BLANK_37 = 'SH037: 1 frame blank at 2:49.63 (inside the shot): 86% of the picture one flat colour (#8e89a4), 70% or more is blank for this shot';
  const FLASH_05 = "SH005: the picture flashes for 1 frame at 0:17.53 (at the shot's first frames): a change of 28.25 of 255 in a frame where the shot is steady, 20 or more is a flash";
  const blank34 = { kind: 'blank', severity: 'blocking', sceneId: 'SH034', shotKey: 'SH034', fromFrame: 4686, frames: 1, atMs: 156_200, endMs: 156_233, where: 'start', chunk: 5, measured: 0.875, threshold: 0.7, colour: '#3f5397', detail: BLANK_34 };
  const blank37 = { ...blank34, sceneId: 'SH037', shotKey: 'SH037', fromFrame: 5089, where: 'inside', detail: BLANK_37 };
  const flash05 = { kind: 'flash', severity: 'blocking', sceneId: 'SH005', shotKey: 'SH005', fromFrame: 526, frames: 1, atMs: 17_533, endMs: 17_567, where: 'start', chunk: 0, measured: 28.25, threshold: 20, detail: FLASH_05 };
  const BLANK_CHECK = { name: 'blank', ok: false, detail: '2 blank frame(s) in 2 shot(s): SH034 at 2:36.20, SH037 at 2:49.63' };
  const spec = { scenes: [{ id: 'SH001', shotKey: 'SH001', template: 'stage', startMs: 0, endMs: 5000, params: { actors: [{}] } }] };
  const report = (checks: { name: string; ok: boolean; detail: string }[], findings: unknown[]) => ({ checks: [{ name: 'probe', ok: true, detail: '1920×1080' }, ...checks], missingCast: [], look: { threshold: 6, scenes: [] }, fileScan: { ran: true, frames: 14_234, expectedFrames: 14_234, findings } });

  it('reads the faults of a counted check that failed, with their shots; black, frozen and silent stretches and the scan itself only inform', () => {
    const black = { kind: 'black', severity: 'blocking', shotKey: 'SH002', atMs: 10_000, endMs: 11_200, measured: 1200, threshold: 1000, detail: 'SH002: 1.2 s of black at 0:10.0: 1.0 s or more anywhere' };
    const f = renderFactsOf(
      report(
        [BLANK_CHECK, { name: 'flash', ok: true, detail: 'no flash frame in 14234 frames' }, { name: 'file-picture', ok: false, detail: black.detail }, { name: 'file-sound', ok: false, detail: '2.4 s of silence at 1:02.0' }, { name: 'file-scan', ok: true, detail: '14234 frames of the finished file decoded and checked in 66.0 s' }],
        [blank34, blank37, black],
      ),
      spec,
    );
    expect(f.failedChecks).toEqual([{ name: 'blank', detail: BLANK_CHECK.detail }]);
    expect(f.fileFaults).toEqual([
      { kind: 'blank', shotKey: 'SH034', frames: 1, detail: BLANK_34 },
      { kind: 'blank', shotKey: 'SH037', frames: 1, detail: BLANK_37 },
    ]);
  });

  it('names both shots and the count to the owner: the render is at fault, rendering again is the cure, the storyboard is left alone', () => {
    const r = renderPrecheck(renderFactsOf(report([BLANK_CHECK], [blank34, blank37]), spec));
    expect(r).toEqual({
      verdict: 'ESCALATE',
      summary: `${LEFT}2 frame(s) go blank in shots SH034 and SH037 (a fault of the render, not of the storyboard: ${CURE}). Watch those shots and decide whether to keep the render ${KEEP_OR_AGAIN}`,
      fixes: [
        { instruction: `${LEAD}${BLANK_34} (${CURE})`, target: 'SH034' },
        { instruction: `${LEAD}${BLANK_37} (${CURE})`, target: 'SH037' },
      ],
      risks: [],
    });
    expect(verdict.FILE_FAULT_LEAD).toBe(LEAD);
    expect(r!.summary).not.toMatch(/re-plan/);
    // The Autopilot's own sentence on the episode's hold asks the same, from the same fixes.
    const said = renderFaultsMessage('the animated render of storyboard v3 (render 1)', r!.fixes, r!.summary);
    expect(said).toMatch(/^Judge found faults in the animated render of storyboard v3 \(render 1\)\. .*SH034: 1 frame blank at 2:36\.20/);
    expect(said.endsWith(`Watch those shots and decide whether to keep the render ${KEEP_OR_AGAIN}`)).toBe(true);
    expect(said).not.toMatch(/re-plan/);
  });

  it('a flash and a blank together are said in one part; one shot is "the shot"', () => {
    const FLASH_CHECK = { name: 'flash', ok: false, detail: '1 flash(es) of 1 frame(s) in 1 shot(s): SH005 at 0:17.53' };
    const both = renderPrecheck(renderFactsOf(report([FLASH_CHECK, BLANK_CHECK], [flash05, blank34, blank37]), spec))!;
    expect(both.summary).toBe(`${LEFT}3 frame(s) flash or go blank in shots SH005, SH034 and SH037 (a fault of the render, not of the storyboard: ${CURE}). Watch those shots and decide whether to keep the render ${KEEP_OR_AGAIN}`);
    expect(both.fixes.map((x) => x.target)).toEqual(['SH005', 'SH034', 'SH037']);
    const one = renderPrecheck(renderFactsOf(report([FLASH_CHECK], [flash05]), spec))!;
    expect(one.summary).toBe(`${LEFT}1 frame(s) flash in shot SH005 (a fault of the render, not of the storyboard: ${CURE}). Watch the shot and decide whether to keep the render ${KEEP_OR_AGAIN}`);
    expect(one.fixes).toEqual([{ instruction: `${LEAD}${FLASH_05} (${CURE})`, target: 'SH005' }]);
  });

  it('beside a fault of the plan the usual choice stays, and says which faults a new plan does not cure', () => {
    const r = renderPrecheck({ ...CLEAN, emptyScenes: [{ id: 'S3', shotKey: 'SH003' }], failedChecks: [{ name: 'blank', detail: BLANK_CHECK.detail }], fileFaults: [{ kind: 'blank', shotKey: 'SH034', frames: 1, detail: BLANK_34 }] })!;
    expect(r.summary).toBe(
      `${LEFT}1 scene(s) with nobody on stage (SH003); 1 frame(s) go blank in shot SH034 (a fault of the render, not of the storyboard: ${CURE}). ${SHOTS}; the flash and blank frames need a new render, not a new plan`,
    );
    expect(r.fixes.map((x) => x.target)).toEqual(['SH003', 'SH034']);
    expect(renderDecision([{ instruction: `${LEAD}x`, target: '*' }])).toBe(`Watch the render and decide whether to keep it ${KEEP_OR_AGAIN}`);
    expect(renderDecision([{ instruction: `${LEAD}x`, target: 'SH002' }, { instruction: 'a', target: '*' }])).toBe(`${SHOT}; the flash and blank frames need a new render, not a new plan`);
  });

  it('a failed check without its findings is read from its detail; more faults than fixes of their own are all counted', () => {
    const detail = '1 flash(es) of 2 frame(s) in 1 shot(s): SH009 at 0:36.87';
    expect(renderPrecheck({ ...CLEAN, failedChecks: [{ name: 'flash', detail }] })).toEqual({
      verdict: 'ESCALATE',
      summary: `${LEFT}${detail} (a fault of the render, not of the storyboard: ${CURE}). Watch the render and decide whether to keep it ${KEEP_OR_AGAIN}`,
      fixes: [{ instruction: `${LEAD}${detail} (${CURE})`, target: '*' }],
      risks: [],
    });
    const many = Array.from({ length: 12 }, (_, i) => ({ kind: 'blank' as const, shotKey: `SH${100 + i}`, frames: 2, detail: `SH${100 + i}: 2 frames blank` }));
    const r = renderPrecheck({ ...CLEAN, failedChecks: [{ name: 'blank', detail: 'x' }], fileFaults: many })!;
    expect(r.fixes).toHaveLength(8);
    expect(r.summary).toBe(`${LEFT}24 frame(s) go blank in shots SH100, SH101, SH102, SH103, SH104, SH105 and 6 more (a fault of the render, not of the storyboard: ${CURE}). Watch those shots and decide whether to keep the render ${KEEP_OR_AGAIN}`);
  });

  it('nothing is named where the scan counted nothing: it did not run, its file was not as long as its spec, or it found nothing', () => {
    const notRun = renderFactsOf({ ...report([{ name: 'file-scan', ok: false, detail: 'the finished file was not scanned (ffmpeg exited with 1): the render stands as it is, unchecked for flash and blank frames' }], []), fileScan: { ran: false, reason: 'ffmpeg exited with 1' } }, spec);
    expect(notRun).toEqual({ ...CLEAN });
    expect(renderPrecheck(notRun)).toBeNull();
    // A file a few frames short: its findings are kept in the report, its counted checks are left out, so nothing is
    // named.
    const short = renderFactsOf(report([{ name: 'file-scan', ok: false, detail: "14200 frames decoded where the spec plans 14234: the scan's findings could name the wrong shots" }], [blank34, flash05]), spec);
    expect(short.fileFaults).toBeUndefined();
    expect(renderPrecheck(short)).toBeNull();
    const clean = renderFactsOf(report([{ name: 'flash', ok: true, detail: 'no flash frame in 14234 frames' }, { name: 'blank', ok: true, detail: 'no blank frame in 14234 frames' }], []), spec);
    expect(clean).toEqual({ ...CLEAN });
    expect(renderPrecheck(clean)).toBeNull();
    // A report made before the scan existed reads as it always did.
    expect(renderFactsOf({ checks: [{ name: 'probe', ok: true, detail: '1920×1080' }], missingCast: [], look: { threshold: 6, scenes: [] } }, spec)).toEqual({ ...CLEAN });
  });
});

describe('no failed check of a render is left unsaid (KI-908)', () => {
  const spec = { scenes: [{ id: 'SH002', shotKey: 'SH002', template: 'stage', startMs: 0, endMs: 3500, params: { actors: [{}] } }] };
  const MOTION = { name: 'motion', detail: 'SH004 (9000 ms), SH009 (7200 ms) hold still longer than 6000 ms' };
  const ANCHORS = { name: 'style-anchors', detail: 'the character anchor could not be read' };
  const CAST_QA = { name: 'cast-qa', detail: '2 item(s) rejected by the asset QA (character:guard, prop:crate)' };

  it('scenes holding still, drawings rejected and the style drawings not used are each said in plain words, with a fix kept', () => {
    for (const c of [MOTION, ANCHORS, CAST_QA]) {
      const r = renderPrecheck({ ...CLEAN, failedChecks: [c] })!;
      expect(r, c.name).toMatchObject({ verdict: 'ESCALATE' });
      expect(r.summary.startsWith(LEFT), c.name).toBe(true);
      expect(r.summary, c.name).toContain(c.detail);
      // The check's id is never the owner's word for it.
      expect(r.summary, c.name).not.toMatch(/\b(motion|style-anchors|cast-qa)\b/);
      expect(r.fixes, c.name).toEqual([{ instruction: expect.stringContaining(c.detail), target: '*' }]);
    }
    expect(renderPrecheck({ ...CLEAN, failedChecks: [MOTION] })!.summary).toBe(`${LEFT}scenes that hold still too long (${MOTION.detail}). ${WHOLE}`);
  });

  it('a failed check nobody named yet is said by its own name and detail, never passed to the model', () => {
    const r = renderPrecheck({ ...CLEAN, failedChecks: [{ name: 'some-new-check', detail: 'three things are off.' }] })!;
    expect(r.summary).toBe(`${LEFT}the render's "some-new-check" check failed (three things are off). ${WHOLE}`);
    expect(r.fixes).toEqual([{ instruction: 'The render\'s "some-new-check" check failed: three things are off', target: '*' }]);
  });

  it('every counted check a render writes is read when it fails: none reaches the model as a clean render', () => {
    // The counted checks of modules/animation/src/stage/job.ts (the information checks never count as failed).
    const COUNTED = ['probe', 'music-levels', 'motion', 'sets', 'style-anchors', 'cast-qa', 'look', 'sfx-levels', 'flash', 'blank', 'people', 'no-pops', 'props-grounded', 'cast', 'captions', 'apart'];
    for (const name of COUNTED) {
      const f = renderFactsOf({ checks: [{ name: 'probe', ok: name !== 'probe', detail: 'x' }, ...(name === 'probe' ? [] : [{ name, ok: false, detail: `${name} went wrong` }])], missingCast: [], look: { threshold: 6, scenes: [] } }, spec);
      expect(renderPrecheck(f), name).toMatchObject({ verdict: 'ESCALATE' });
    }
    // The narrator's check is read through his measurements: a render that carries no narrator never trips it.
    expect(renderPrecheck({ ...CLEAN, failedChecks: [PRESENTER_FAILED] })).toBeNull();
  });

  it('the drawing check said beside missing cast: one part, not two', () => {
    const r = renderPrecheck({ ...CLEAN, missingCast: ['character thijs'], failedChecks: [CAST_QA] })!;
    expect(r.summary).toBe(`${LEFT}drawings that were rejected or could not be had (${CAST_QA.detail}). ${WHOLE}`);
    expect(r.fixes.map((x) => x.instruction)).toEqual([expect.stringContaining('thijs'), expect.stringContaining(CAST_QA.detail)]);
  });

  it('scenes the look judge never scored: read from the report, and given to the owner as pictures nobody checked', () => {
    const report = { checks: [{ name: 'probe', ok: true, detail: '1920×1080' }, { name: 'look', ok: false, detail: 'every judged scene scores 6+ of 10; 2 scene(s) were not judged: SH004, SH009' }], missingCast: [], look: { threshold: 6, scenes: [], unjudged: [{ id: 'S4', shotKey: 'SH004' }, { id: 'SH009', shotKey: null }] } };
    const f = renderFactsOf(report, spec);
    expect(f.lookUnjudged).toEqual([{ id: 'S4', shotKey: 'SH004' }, { id: 'SH009', shotKey: null }]);
    expect(renderPrecheck(f)).toEqual({
      verdict: 'ESCALATE',
      summary: 'The look judge did not see 2 scene(s) (SH004, SH009), so nobody has checked their pictures: watch them yourself',
      fixes: [],
      risks: [],
    });
    // Beside a fault of the plan it is said first, its own sentence; the usual list and decision follow.
    const both = renderPrecheck({ ...f, emptyScenes: [{ id: 'S3', shotKey: 'SH003' }] })!;
    expect(both.summary).toBe(`The look judge did not see 2 scene(s) (SH004, SH009), so nobody has checked their pictures: watch them yourself. ${LEFT}1 scene(s) with nobody on stage (SH003). ${SHOT}`);
    // A report written before the field existed has none.
    expect(renderFactsOf({ checks: [{ name: 'probe', ok: true, detail: 'x' }], missingCast: [], look: { threshold: 6, scenes: [] } }, spec)).not.toHaveProperty('lookUnjudged');
  });

  it('a look judge that did not run on a real render: nobody checked the pictures, and the owner is told why', () => {
    const r = renderPrecheck({ ...CLEAN, failedChecks: [{ name: 'look', detail: "the look judge's call would pass the render's ceiling." }] })!;
    expect(r).toEqual({ verdict: 'ESCALATE', summary: "The look judge gave no verdict on any scene (the look judge's call would pass the render's ceiling), so nobody has checked the pictures: watch the render yourself", fixes: [], risks: [] });
    // With scenes under its bar the check is read through them, as before.
    const under = renderPrecheck({ ...CLEAN, failedChecks: [{ name: 'look', detail: '1 under the bar' }], lookFailing: [{ id: 'SH009', shotKey: 'SH009', score: 4, issues: ['too dark'] }] })!;
    expect(under.summary).not.toContain('gave no verdict');
  });
});

describe('a frame report check the pre-checks found again is listed once (KI-979)', () => {
  const problem = (kind: FrameFinding['kind'], section: number, part: string, detail: string): FrameFinding => ({ kind, severity: 'PROBLEM', section, part, ref: `${section}.1`, detail: `Section ${section} (${part}), block ${section}.1: ${detail}` });
  const extra = { factCheck: { verdict: 'fine (test)', issues: [] }, carried: [], unavailable: null, stories: [], titleFlash: true, subscribeAsk: true, tagline: true };
  /** The gate's pre-check of a frame whose report failed on `findings`, which the pre-checks found again. */
  const again = (findings: FrameFinding[]) => {
    const report = frameReport(findings, extra);
    const failedChecks = report.checks.filter((c) => c.status === 'FAIL').map((c) => ({ id: c.id, label: c.label, detail: c.detail }));
    return precheck({ gate: 'SCRIPT', qualityPassed: report.passed, failedChecks, rejectedSections: [], frameFindings: findings })!;
  };

  it('every check of the report that holds findings is known to the gate: a new one cannot be left out', () => {
    const ids = frameReport([], extra).checks.map((c) => c.id);
    // The fact check's two rows are settled by a fact check, and the narration row by the stories' own narration.
    const own = ['episode.fact-check', 'episode.fact-checked', 'episode.narration'];
    expect(ids).toEqual(expect.arrayContaining(own));
    expect([...verdict.FRAME_CHECKS_PRECHECKED.keys()].sort()).toEqual(ids.filter((id) => !own.includes(id)).sort());
    for (const c of FRAME_CHECKS) expect(verdict.FRAME_CHECKS_PRECHECKED.get(c.id), c.id).toEqual(c.kinds);
  });

  it("the opening's and the ask's problems are one fix each, of their own part", () => {
    const spoiled = problem('INTRO_SPOILER', 2, 'INTRO', 'names Hanoi, which is S1\'s (test)');
    const title = problem('TITLE', 1, 'COLD_OPEN', 'reads something else than the title (test)');
    const ask = problem('SUBSCRIBE', 3, 'T1', 'asks twice (test)');
    expect(again([spoiled]).fixes).toEqual([{ instruction: "Section 2 (INTRO): block 2.1: names Hanoi, which is S1's (test)", target: '2' }]);
    expect(again([title, spoiled, ask]).fixes.map((x) => x.target)).toEqual(['1', '2', '3']);
    // KI-999: a missing tagline too, so that the parts it is missing from are the ones to write again.
    const hello = problem('HOST_LINES', 2, 'INTRO', "does not say the channel's tagline (test)");
    const goodbye = problem('HOST_LINES', 7, 'CONCLUSION', "does not say the channel's tagline (test)");
    expect(again([hello, goodbye]).fixes.map((x) => x.target)).toEqual(['2', '7']);
  });
});
