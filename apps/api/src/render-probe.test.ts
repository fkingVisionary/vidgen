import { SAY_WHAT_CAPTION_LOOK } from '@docengine/channel';
import { ChannelProfile, RenderSpec, formatOf } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { aboutMinutes, connectiveSeconds, extrapolate, pilotPlan, presenterSpec, sayWhatAnthology, sayWhatLook, stageSpec, type ProbeRates } from './render-probe.ts';

/** The probe's arithmetic (the pilot's estimate from measured rates) and its synthetic specs, without rendering anything. */

/** Say What?'s anthology before its title flash (SW-033): the teaser cold open of 30-60 s and the intro of 20-40 s. */
const BEFORE_SW_033 = formatOf(ChannelProfile.parse(SAY_WHAT_PROFILE_V1), 'ANTHOLOGY');

const RATES: ProbeRates = { stage: 114, presenter: 60, mixMux: 6, assembly: 12, detectors: 6, bundleSeconds: 30 };

describe('aboutMinutes', () => {
  it('says minutes in plain words: a decimal under 10, whole minutes under two hours, hours beyond', () => {
    expect(aboutMinutes(4.54)).toBe('about 4.5 min');
    expect(aboutMinutes(10)).toBe('about 10 min');
    expect(aboutMinutes(119.4)).toBe('about 119 min');
    expect(aboutMinutes(205)).toBe('about 3.4 h (205 min)');
    expect(aboutMinutes(Number.NaN)).toBe('an unknown time');
  });
});

describe("the pilot's shape", () => {
  it("takes the frame's length from Say What?'s anthology format: its connective parts at their shortest, midpoints and longest", () => {
    const format = sayWhatAnthology();
    // The title flash 3-5 and the intro 15-25 (SW-033), a transition of 5-15 between every two stories, conclusion 45-90.
    expect(connectiveSeconds(format, 3)).toEqual({ min: 3 + 15 + 2 * 5 + 45, mid: 111.5, max: 5 + 25 + 2 * 15 + 90 });
    expect(connectiveSeconds(format, 5)).toEqual({ min: 83, mid: 131.5, max: 180 });
    expect(pilotPlan(format)).toEqual({
      stories: 3,
      storyMinutes: { min: 4, typical: 5, max: 7 },
      frameSeconds: { min: 73, mid: 111.5, max: 150 },
      frameParts: 'cold open 3-5 s, intro 15-25 s, 2 transitions 5-15 s each, conclusion 45-90 s',
    });
    // Before SW-033: cold open 30-60, intro 20-40.
    expect(connectiveSeconds(BEFORE_SW_033, 3)).toEqual({ min: 30 + 20 + 2 * 5 + 45, mid: 162.5, max: 60 + 40 + 2 * 15 + 90 });
  });
});

describe('extrapolate', () => {
  // The arithmetic, on the format before SW-033 (its numbers were worked out on it; the rule is the same).
  const plan = pilotPlan(BEFORE_SW_033);

  it('scales each rate by the minutes of video it applies to, one job at a time', () => {
    const x = extrapolate(RATES, plan);
    // A story: 5 min × (114 + 6) s a minute = 600 s.
    expect(x.story).toEqual({ minutes: 5, renderMinutes: 10 });
    // The pilot: 3 × 5 min of stories and a 162.5 s frame = 17.708 min of video.
    expect(x.pilot.videoMinutes).toBeCloseTo(15 + 162.5 / 60, 9);
    expect(x.pilot.breakdown.storiesMinutes).toBeCloseTo(30, 9);
    expect(x.pilot.breakdown.frameMinutes).toBeCloseTo(((162.5 / 60) * 66) / 60, 9);
    expect(x.pilot.breakdown.assemblyMinutes).toBeCloseTo(((15 + 162.5 / 60) * 12) / 60, 9);
    expect(x.pilot.breakdown.detectorsMinutes).toBeCloseTo(((15 + 162.5 / 60) * 6) / 60, 9);
    expect(x.pilot.breakdown.bundleMinutes).toBe(0.5);
    expect(x.pilot.renderMinutes).toBeCloseTo(30 + 2.9791667 + 3.5416667 + 1.7708333 + 0.5, 6);
    // The range: 3 stories of 4 min with the shortest frame, 3 of 7 min with the longest.
    expect(x.range.low).toMatchObject({ storyMinutes: 4, frameSeconds: 105, videoMinutes: 13.75 });
    expect(x.range.low.renderMinutes).toBeCloseTo(24 + 1.925 + 2.75 + 1.375 + 0.5, 9);
    expect(x.range.high).toMatchObject({ storyMinutes: 7, frameSeconds: 220 });
    expect(x.range.high.renderMinutes).toBeCloseTo(42 + (220 / 60) * 1.1 + ((21 + 220 / 60) * 18) / 60 + 0.5, 9);
  });

  it('says it in plain words, with the numbers it used', () => {
    const x = extrapolate(RATES, plan);
    expect(x.summary).toBe('a 5-minute story renders in about 10 min; the 3-story pilot with its frame in about 39 min');
    expect(x.lines[0]).toBe('A 5-minute story renders in about 10 min; the 3-story pilot with its frame in about 39 min (17.7 min of video: 3 stories of 5 min and a frame of 162.5 s).');
    expect(x.lines[1]).toBe('Range: from about 31 min (3 stories of 4 min, the frame at its shortest 105 s: 13.8 min of video) to about 54 min (3 stories of 7 min, the frame at its longest 220 s: 24.7 min of video).');
    expect(x.lines[2]).toBe("The pilot's 39 min: the stories about 30 min, the frame about 3 min, the assembly about 3.5 min, QA's detectors about 1.8 min, and the renderer's bundle about 0.5 min once after a deploy.");
    expect(x.lines[3]).toBe('A story the look review re-stages is rendered a second time: up to about 20 min for that story.');
    expect(x.numbersUsed).toContain('the frame 162.5 s: the midpoints of the anthology format\'s connective parts for 3 stories (cold open 30-60 s, intro 20-40 s, 2 transitions 5-15 s each, conclusion 45-90 s); the range 105-220 s');
    expect(x.numbersUsed.at(-1)).toBe("rates, seconds of wall time per minute of video: stage 114, presenter 60, mix and mux 6, assembly 12, QA's detectors 6; the bundle 30 s once");
  });

  it('is linear in the rates, says hours for a slow machine, and leaves out a bundle that was reused', () => {
    const slow = extrapolate({ stage: 1140, presenter: 600, mixMux: 60, assembly: 120, detectors: 60, bundleSeconds: 0 }, plan);
    const fast = extrapolate({ ...RATES, bundleSeconds: 0 }, plan);
    expect(slow.pilot.renderMinutes).toBeCloseTo(10 * fast.pilot.renderMinutes, 9);
    expect(slow.summary).toBe(`a 5-minute story renders in about 100 min; the 3-story pilot with its frame in about ${(Math.round(slow.pilot.renderMinutes / 6) / 10).toString()} h (${Math.round(slow.pilot.renderMinutes)} min)`);
    expect(slow.pilot.breakdown.bundleMinutes).toBe(0);
    expect(slow.lines[2]).not.toContain('bundle');
  });
});

describe("the probe's synthetic specs", () => {
  const look = sayWhatLook();

  it("renders in Say What?'s look: its render style and its caption look (SW-041), cut by the bold rules", () => {
    expect(look.style.name).toBe('Say What?');
    expect(look.style.fonts.display).toContain('Bebas Neue');
    expect(look.captions).toBe('bold');
    expect(look.captionLook).toEqual(SAY_WHAT_CAPTION_LOOK);
    expect(stageSpec(10, 1920, 1080, look).captions?.look).toEqual(SAY_WHAT_CAPTION_LOOK);
    // A portrait frame keeps its own layout.
    expect(stageSpec(10, 1080, 1920, look).captions).not.toHaveProperty('look');
  });

  it.each([2, 3, 10, 30, 47, 120])('a %i-second stage part and presenter part are valid specs at 1920×1080', (seconds) => {
    const stage = stageSpec(seconds, 1920, 1080, look);
    expect(RenderSpec.safeParse(stage).success).toBe(true);
    expect(stage.durationMs).toBe(seconds * 1000);
    expect(stage.scenes).toHaveLength(Math.max(1, Math.round(seconds / 5)));
    expect(stage.scenes.every((s) => s.template === 'stage')).toBe(true);
    expect(stage.captions?.words.length).toBeGreaterThan(0);
    // The narrator: on screen, his windows inside the video, away for every third shot of a longer part.
    const windows = stage.narrator!.windows;
    expect(windows.length).toBeGreaterThan(0);
    expect(windows.at(-1)!.toMs).toBeLessThanOrEqual(stage.durationMs);
    if (stage.scenes.length >= 3) expect(windows.reduce((n, w) => n + w.toMs - w.fromMs, 0)).toBeLessThan(stage.durationMs);

    const presenter = presenterSpec(seconds, 1920, 1080, look.style);
    expect(RenderSpec.safeParse(presenter).success).toBe(true);
    expect(presenter.scenes).toHaveLength(1);
    expect(presenter.scenes[0]!.template).toBe('presenter');
    expect(presenter.boundary).toEqual({ fadeInMs: 200, dipOutMs: 267 });
  });
});
