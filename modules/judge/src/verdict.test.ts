import { MOUTH_LEVEL, NARRATOR_AWAY_REASONS, NARRATOR_MOUTH, encodeMouthLevels, narratorMouthOffFrames, presenterMascotFilesIn, type AnimationPresenterReport, type NarratorAwayReason } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { renderFactsOf } from './artifacts.ts';
import { SEND_BACK_LIMITS } from './budget.ts';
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

describe("the render's information checks and staging rules as the Judge reads them (KI-320, KI-353)", () => {
  /** A story render of a channel with staging rules and sound effects, its report as the animation job writes it. */
  const PEOPLE = "nobody is on screen of its 3.5 s: stage the story's people in it for most of the shot, doing what the narration says (an absence through onlookers at what is missing, a legend through a teller and listeners, a record through a clerk or a reader)";
  const POPS = 'floating text on the picture ("15 A DAY?", "?"): the channel draws no words, no "?" and no "!" on the picture; tell it with what the people do';
  const PROPS = 'prop clog: it would hang in mid-air: its bottom is at y 0.41, on no surface of the set (the floor line is at 0.82): a prop rests on the floor or a table top (placement "rests"), or is held by a character (a pose), never on a wall, a window sill or a shelf, never in the air';
  // PILOT-FIX-6 (KI-649): story 1's third render dropped its courtroom's clerk and judges, written under keys nobody had.
  const CAST =
    '3 actor(s) dropped ("clerk", "judge1", "judge2"): no character "court-clerk", "court-judge" in the cast: give each of them a key of the cast this shot may use (the-robbers-1, newspaper-reader), or ask newCast.characters for one generic person the shot needs, under the key its actor uses (subjectKey null, basis GENERIC; 1 of the render\'s 5 extra people left)';
  const REASONS = { people: PEOPLE, 'no-pops': POPS, 'props-grounded': PROPS, cast: CAST } as const;
  const WHAT = { people: 'nobody is on screen of its 3.5 s', 'no-pops': 'floating text on the picture ("15 A DAY?", "?")', 'props-grounded': 'prop clog: it would hang in mid-air: its bottom is at y 0.41, on no surface of the set (the floor line is at 0.82)', cast: '3 actor(s) dropped ("clerk", "judge1", "judge2"): no character "court-clerk", "court-judge" in the cast' } as const;
  const RULE = { people: "The people rule (the story's people on screen for most of every shot)", 'no-pops': 'The no-floating-words rule (no words, "?" or "!" drawn on the picture)', 'props-grounded': 'The grounded-props rule (a prop rests on the floor or a table, or is held)', cast: 'The known-cast rule (every person a shot stages is a character of the cast, never one dropped for a key nobody has)' } as const;
  const SHORT = { people: 'people', 'no-pops': 'no-floating-words', 'props-grounded': 'grounded-props', cast: 'known-cast' } as const;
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
      ...(['people', 'no-pops', 'props-grounded', 'cast'] as const).map((name) => ({ name, ok: name !== check, detail: name === check ? failed(name) : 'kept (SH002 re-staged before the render)' })),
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
    // Sounds that could not be had: the render is as designed, nothing to send back (the model judges it).
    expect(renderPrecheck(f)).toBeNull();
    expect(renderFactsOf(storyReport(null, [{ name: 'sfx-levels', ok: false, detail: 'S2 more than 3 dB short of the rule (see the sfx levels report)' }]), spec).failedChecks).toEqual([{ name: 'sfx-levels', detail: 'S2 more than 3 dB short of the rule (see the sfx levels report)' }]);
  });

  it("sends the sound effects' level rule back as the music's: one fix for every scene, then the autopilot's render limit", () => {
    const f = renderFactsOf({ ...storyReport(null), checks: [{ name: 'probe', ok: true, detail: '1920×1080' }, { name: 'sfx-levels', ok: false, detail: 'all effects together break the rule (under the voice, or above the music) (see the sfx levels report)' }] }, spec);
    expect(renderPrecheck(f)).toEqual({
      verdict: 'SEND_BACK',
      summary: "The render is not ready for you: the sound effects' level rule broken",
      fixes: [{ instruction: "The mix breaks the sound effects' level rule: all effects together break the rule (under the voice, or above the music) (see the sfx levels report)", target: '*' }],
      risks: [],
    });
    // As music-levels: a SEND_BACK on every render; the autopilot renders again once (SEND_BACK_LIMITS) and then gives it to the owner.
    expect(renderPrecheck({ ...f, renderNumber: 2 })?.verdict).toBe('SEND_BACK');
    expect(SEND_BACK_LIMITS.ANIMATION).toBe(1);
  });

  for (const check of ['people', 'no-pops', 'props-grounded', 'cast'] as const) {
    it(`a shot still breaking '${check}' after the render's re-staging: rendered again once with the reason, then held for the owner, never a loop`, () => {
      const first = renderFactsOf(storyReport(check), spec);
      expect(first.failedChecks).toEqual([{ name: check, detail: failed(check) }]);
      expect(first.staging).toEqual([{ check, shotKey: 'SH002', reason: REASONS[check] }]);
      // Render 1: sent back, the shot's own reason in the render's words, for that shot.
      const sent = renderPrecheck({ ...first, renderNumber: 1 });
      expect(sent).toEqual({
        verdict: 'SEND_BACK',
        summary: `The render is not ready for you: SH002 breaking the ${SHORT[check]} rule`,
        fixes: [{ instruction: `${check.toUpperCase()}: ${REASONS[check]} (still broken after the render's own re-staging)`.slice(0, 500), target: 'SH002' }],
        risks: [],
      });
      // Not known which render it is: read as the first (the autopilot's limit still stops a third).
      expect(renderPrecheck(first)?.verdict).toBe('SEND_BACK');
      // Render 2, still broken: held for the owner in plain words, the shot and the rule named, the fix kept.
      const held = renderPrecheck({ ...first, renderNumber: 2 });
      expect(held).toEqual({
        verdict: 'ESCALATE',
        summary: `${RULE[check]} is still broken in shot SH002 (${WHAT[check]}). The render re-staged it itself and it was rendered again once with the reason (this is render 2): watch the shot and decide whether to accept it as it is or re-plan the shot in the storyboard`,
        fixes: sent!.fixes,
        risks: [],
      });
      // Never a third render for it: any later render is held the same way.
      expect(renderPrecheck({ ...first, renderNumber: 3 })?.verdict).toBe('ESCALATE');
    });
  }

  it('names every shot and rule on the hold, with what a new render would also fix; a report without staging is read from the check', () => {
    const r: RenderFacts = {
      ...CLEAN,
      failedChecks: [{ name: 'people', detail: 'x' }, { name: 'props-grounded', detail: 'y' }],
      lookFailing: [{ id: 'SH009', shotKey: 'SH009', score: 4, issues: ['too dark'] }],
      staging: [
        { check: 'people', shotKey: 'SH002', reason: PEOPLE },
        { check: 'people', shotKey: 'SH005', reason: "people are on screen for only 1.2 s of its 4.0 s: stage the story's people in it" },
        { check: 'props-grounded', shotKey: 'SH005', reason: PROPS },
      ],
      renderNumber: 2,
    };
    expect(renderPrecheck(r)?.summary).toBe(
      `${RULE.people} is still broken in shots SH002 (nobody is on screen of its 3.5 s); SH005 (people are on screen for only 1.2 s of its 4.0 s). ${RULE['props-grounded']} is still broken in shot SH005 (${WHAT['props-grounded']}). The render re-staged them itself and it was rendered again once with the reason (this is render 2): watch those shots and decide whether to accept it as it is or re-plan them in the storyboard. A new render would also fix: 1 scene(s) under the look bar`,
    );
    // A report written before the staging field: the check's detail, every scene's.
    const old: RenderFacts = { ...CLEAN, failedChecks: [{ name: 'no-pops', detail: '1 shot(s) still break it after the re-staging: SH003 (floating text on the picture ("?"))' }] };
    expect(renderPrecheck(old)).toMatchObject({ verdict: 'SEND_BACK', summary: 'The render is not ready for you: a shot breaking the no-floating-words rule', fixes: [{ target: '*' }] });
    expect(renderPrecheck({ ...old, renderNumber: 2 })?.summary).toBe(
      `${RULE['no-pops']} is still broken: 1 shot(s) still break it after the re-staging: SH003 (floating text on the picture ("?")). The render re-staged it itself and it was rendered again once with the reason (this is render 2): watch the render and decide whether to accept it as it is or re-plan the shot in the storyboard`,
    );
  });

  it('a channel without staging rules or sound effects: its facts and pre-check are as they were', () => {
    const report = { checks: [{ name: 'probe', ok: true, detail: '1920×1080' }, { name: 'music', ok: false, detail: 'no music: narration only' }, { name: 'music-levels', ok: false, detail: 'a cue breaks the level rule' }], missingCast: [], look: { threshold: 6, scenes: [] } };
    const f = renderFactsOf(report, spec);
    expect(f).toEqual({ failedChecks: [{ name: 'music-levels', detail: 'a cue breaks the level rule' }], missingCast: [], emptyScenes: [], lookFailing: [], lookThreshold: 6 });
    expect(Object.keys(f)).toEqual(['failedChecks', 'missingCast', 'emptyScenes', 'lookFailing', 'lookThreshold']);
    for (const n of [undefined, 1, 2]) {
      expect(renderPrecheck({ ...f, ...(n ? { renderNumber: n } : {}) })).toEqual({ verdict: 'SEND_BACK', summary: 'The render is not ready for you: the music level rule broken', fixes: [{ instruction: 'The mix breaks the level rule: a cue breaks the level rule', target: '*' }], risks: [] });
    }
  });
});
