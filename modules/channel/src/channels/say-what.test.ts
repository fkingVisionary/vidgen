import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CARTOON_STYLE_PACK,
  CHANNEL_VISUAL_PRESETS,
  ChannelFormat,
  ChannelNarratorModes,
  ChannelProfile,
  ChannelSfx,
  HISTORY_ECONOMICS_PROFILE,
  MusicToneProfile,
  NewChannelGuideContent,
  NewChannelProfile,
  PRESENTER_HEAD_EXPRESSIONS,
  PRESENTER_MOUTH_KEYS,
  PRESENTER_POSE_FILES,
  formatOf,
  openingStyleOf,
  presenterMascotFilesIn,
} from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { BUNDLED_FONTS } from '../../../../packages/render/src/fonts.ts';
import { brandAssetKey, brandRole } from '../brand-roles.ts';
import {
  SAY_WHAT_BRAND_FILES,
  SAY_WHAT_BRAND_SET,
  SAY_WHAT_COSTUME_FILES,
  SAY_WHAT_EPISODE_CAP_USD,
  SAY_WHAT_ERA,
  SAY_WHAT_ERA_DECISION,
  SAY_WHAT_FINISH_DECISION,
  SAY_WHAT_FIRST_LOOK,
  SAY_WHAT_HONESTY_LABELS,
  SAY_WHAT_LABELS_DECISION,
  SAY_WHAT_LOOK_DECISION,
  SAY_WHAT_MODEL_DECISION,
  SAY_WHAT_MOUTHS_APPROVAL,
  SAY_WHAT_MUSIC,
  SAY_WHAT_MUSIC_DECISION,
  SAY_WHAT_NARRATOR,
  SAY_WHAT_NARRATOR_LIVING,
  SAY_WHAT_NARRATOR_DECISION,
  SAY_WHAT_NARRATOR_MODES,
  SAY_WHAT_NARRATOR_MODES_DECISION,
  SAY_WHAT_OPENING_DECISION,
  SAY_WHAT_PACING,
  SAY_WHAT_PROFILE,
  SAY_WHAT_REACTION_POSE,
  SAY_WHAT_SCENES_DECISION,
  SAY_WHAT_SFX,
  SAY_WHAT_SFX_DECISION,
  SAY_WHAT_STAGING,
  SAY_WHAT_VIDEO_CAP_USD,
  SAY_WHAT_VISUAL_PRESET,
  SAY_WHAT_VOICE,
  sayWhatGuide,
  sayWhatMusic,
  sayWhatProfile,
  withSayWhatOpening,
} from './say-what.ts';

/**
 * The canonical Say What? configuration held to its bible
 * (docs/channels/SAY_WHAT.md) and decisions (docs/DECISIONS.md): the numbers
 * are read from the documents, so a change to either side that the other
 * does not follow fails here.
 */

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const doc = (path: string) => readFileSync(`${ROOT}${path}`, 'utf8');
const BIBLE = doc('docs/channels/SAY_WHAT.md');
const DECISIONS = doc('docs/DECISIONS.md');
const profile = NewChannelProfile.parse(SAY_WHAT_PROFILE);

/** A decision's entry in docs/DECISIONS.md, from its heading to the next one. */
const decision = (id: string): string => {
  const start = DECISIONS.indexOf(`\n## ${id}: `);
  expect(start, id).toBeGreaterThanOrEqual(0);
  const next = DECISIONS.indexOf('\n## ', start + 1);
  return DECISIONS.slice(start, next < 0 ? undefined : next);
};
/** A bible section's text, from its heading to the next one of the same level. */
const section = (heading: string): string => {
  const start = BIBLE.indexOf(heading);
  expect(start, heading).toBeGreaterThanOrEqual(0);
  const next = BIBLE.indexOf('\n## ', start + heading.length);
  return BIBLE.slice(start, next < 0 ? undefined : next);
};
/** The rows of the first markdown table in `text` (cells trimmed, header and rule dropped). */
const tableRows = (text: string): string[][] =>
  text
    .split('\n')
    .filter((l) => l.startsWith('|'))
    .map((l) => l.slice(1, -1).split('|').map((c) => c.trim()))
    .filter((cells) => !cells.every((c) => /^-*$/.test(c)))
    .slice(1);

describe('the canonical Say What? profile against its bible', () => {
  it('is a valid new profile and a valid first guide version', () => {
    expect(NewChannelGuideContent.safeParse(sayWhatGuide()).success).toBe(true);
    expect(sayWhatGuide().scriptStyle).toBe('CURIOSITY_DOCUMENTARY');
    // The template names nothing stored yet; the seed fills in the ids.
    expect(profile.brand.assets.every((a) => a.assetId === null)).toBe(true);
    expect(profile.visual.visualProfileFamilyId).toBeNull();
  });

  it('commissions with the six weighted criteria, the bands at 8.5 and 7.5 and the hard failures (§3)', () => {
    const weights = tableRows(section('## 3. Commissioning profile')).map(([label, weight]) => [label, Number(weight!.replace('%', '')) / 100]);
    expect(weights).toEqual([
      ['Curiosity and clickability', 0.2],
      ['Narrative depth', 0.2],
      ['Evidence quality', 0.2],
      ['Visual potential', 0.15],
      ['Originality', 0.15],
      ['Runtime viability', 0.1],
    ]);
    const c = profile.editorial.commissioning;
    expect(c.criteria.map((x) => [x.label, x.weight])).toEqual(weights);
    expect(c.criteria.reduce((s, x) => s + x.weight, 0)).toBeCloseTo(1, 10);
    const bands = /\*\*(\d+(?:\.\d+)?)–10\*\* strong candidate · \*\*(\d+(?:\.\d+)?)–/.exec(BIBLE);
    expect([c.strongAt, c.reviewAt]).toEqual([Number(bands![1]), Number(bands![2])]);
    // Each of the bible's hard failures, in its order.
    const failures = /reject when (.+?)\.\n\n/s.exec(section('## 3. Commissioning profile'))![1]!.replace(/\s+/g, ' ');
    expect(failures.split(/, (?:or )?/)).toHaveLength(c.hardFailures.length);
    for (const [phrase, failure] of [
      ['central claims cannot be supported', 0],
      ['evidence is insufficient', 1],
      ['runtime would need padding', 2],
      ['title would need exaggeration', 3],
      ['duplicates existing work without a meaningful new angle', 4],
      ['rights/policy issues cannot be resolved', 5],
    ] as const) {
      expect(failures).toContain(phrase);
      expect(c.hardFailures[failure]!.toLowerCase()).toContain(phrase.replace('rights/policy', 'rights or policy').split(' ').slice(-3).join(' '));
    }
  });

  it('tells modern and historic stories alike, its topic ideas spread across the last 50 years and before (§1, §3, SW-036)', () => {
    expect(profile.editorial.commissioning.era).toEqual(SAY_WHAT_ERA);
    expect(SAY_WHAT_ERA.mix).toBe('mixed');
    expect(tableRows(section('## 1. Identity')).find(([label]) => label === 'Eras')![1]).toContain('Modern and historic alike');
    const eras = section('## 3. Commissioning profile').replace(/\s+/g, ' ');
    expect(eras).toContain('**Story eras (SW-036):** any: modern and historic stories alike.');
    expect(eras).toContain(`"Modern" is the last ${SAY_WHAT_ERA.recentYears} years`);
    expect(eras).toContain(`no more than ${SAY_WHAT_ERA.maxBandShare * 100}% of a set from either side`);
    // The owner's words, and the date the seed's note gives.
    const sw036 = decision(SAY_WHAT_ERA_DECISION.decision).replace(/\s+/g, ' ');
    expect(sw036).toContain(`Date: ${SAY_WHAT_ERA_DECISION.date}.`);
    expect(sw036).toContain("it's only taking old stories when it can be a mixture of modern and old yanno or all one or the other");
    expect(sw036).toContain('so we have to future proof the system');
  });

  it('marks honesty in words, not a corner tag; a drawn document keeps "Illustration" (§7 Scenes, SW-039)', () => {
    expect(profile.visual.honestyLabels).toBe('spoken');
    expect(SAY_WHAT_HONESTY_LABELS).toBe('spoken');
    const scenes = section('### Scenes').replace(/\s+/g, ' ');
    expect(scenes).toContain('No honesty tag in the corner (SW-039, 2026-12-05)');
    expect(scenes).toContain('A drawn document keeps its small "Illustration" tag');
    // The owner's words, and the date the seed's note gives.
    const sw039 = decision(SAY_WHAT_LABELS_DECISION.decision).replace(/\s+/g, ' ');
    expect(sw039).toContain(`Date: ${SAY_WHAT_LABELS_DECISION.date}.`);
    expect(sw039).toContain("Okay so I don't like the a later tale in the top corner but it's getting so fucking close now");
    expect(sw039).toContain('`visual.honestyLabels`');
    expect(sw039).toContain('the words are checked by code');
  });

  it('is the five-story anthology of 25–36 minutes with its parts (§2)', () => {
    const parts = tableRows(section('### Flagship: the five-story anthology')).map(([part, length]) => [part, length]);
    const anthology = formatOf(profile, null);
    expect(anthology.key).toBe('ANTHOLOGY');
    const stories = anthology.stories!;
    expect(BIBLE).toContain(`Episode runtime **${anthology.totalMinutes.min}–${anthology.totalMinutes.max} minutes**`);
    expect(parts).toEqual([
      ['Cold open', `${anthology.parts[0]!.seconds!.min}–${anthology.parts[0]!.seconds!.max} s`],
      ['Introduction', `${anthology.parts[1]!.seconds!.min}–${anthology.parts[1]!.seconds!.max} s`],
      [`Stories ×${stories.min} (${stories.max} allowed)`, `${stories.minutesEach.min}–${stories.minutesEach.max} min each`],
      ['Transitions', `${anthology.parts[3]!.seconds!.min}–${anthology.parts[3]!.seconds!.max} s each`],
      ['Conclusion', `${anthology.parts[4]!.seconds!.min}–${anthology.parts[4]!.seconds!.max} s`],
    ]);
  });

  it('opens with a 3–5 s title flash, then a spoiler-free intro of about 20 s; the rest of the format as it was (SW-033)', () => {
    const anthology = formatOf(profile, null);
    expect(anthology.parts.slice(0, 2)).toEqual([
      { part: 'COLD_OPEN', seconds: { min: 3, max: 5 }, style: 'TITLE_FLASH' },
      { part: 'INTRO', seconds: { min: 15, max: 25 } },
    ]);
    expect(openingStyleOf(anthology)).toBe('TITLE_FLASH');
    expect(anthology.parts.slice(2)).toEqual([
      { part: 'STORY', seconds: null },
      { part: 'TRANSITION', seconds: { min: 5, max: 15 } },
      { part: 'CONCLUSION', seconds: { min: 45, max: 90 } },
    ]);
    // A channel seeded before SW-033 (the teaser and the 20–40 s intro) gets exactly this format from withSayWhatOpening.
    const before = ChannelFormat.parse({ ...anthology, parts: [{ part: 'COLD_OPEN', seconds: { min: 30, max: 60 } }, { part: 'INTRO', seconds: { min: 20, max: 40 } }, ...anthology.parts.slice(2)] });
    expect(openingStyleOf(before)).toBe('TEASER');
    expect(ChannelFormat.parse(withSayWhatOpening(before))).toEqual(anthology);
    expect(SAY_WHAT_OPENING_DECISION.decision).toBe('SW-033');
    expect(decision('SW-033')).toContain('title flash');
  });

  it('caps a story at $16 and a five-story episode at $110 (SW-012), the pilot scaled from it', () => {
    expect(profile.production).toMatchObject({ videoCapUsd: SAY_WHAT_VIDEO_CAP_USD, episodeCapUsd: SAY_WHAT_EPISODE_CAP_USD });
    expect([SAY_WHAT_VIDEO_CAP_USD, SAY_WHAT_EPISODE_CAP_USD]).toEqual([16, 110]);
    expect(DECISIONS).toContain(`with a $${SAY_WHAT_EPISODE_CAP_USD} cap`);
    expect(doc('docs/design/ANTHOLOGY_EPISODES.md')).toContain(`\`production.videoCapUsd = ${SAY_WHAT_VIDEO_CAP_USD}\``);
    // About $66 for the three-story pilot: 110 × 3/5.
    expect(Math.round((SAY_WHAT_EPISODE_CAP_USD * 3) / 5)).toBe(66);
  });

  it("draws with the owner's image model and passes a scene's look at 8 of 10 (SW-050)", () => {
    expect(SAY_WHAT_MODEL_DECISION).toEqual({ decision: 'SW-050', date: '2026-12-07', imageModel: 'bytedance:seedream@5.5', lookThreshold: 8 });
    expect(profile.production).toMatchObject({ imageModel: SAY_WHAT_MODEL_DECISION.imageModel, lookThreshold: SAY_WHAT_MODEL_DECISION.lookThreshold });
    const entry = decision(SAY_WHAT_MODEL_DECISION.decision);
    expect(entry).toContain('## SW-050: Say What? is drawn with Seedream 5.5');
    expect(entry).toContain(`Date: ${SAY_WHAT_MODEL_DECISION.date}`);
    expect(entry).toContain(`\`${SAY_WHAT_MODEL_DECISION.imageModel}\``);
  });

  it("makes each episode's master in 2160p and asks the viewer to subscribe once, after the first story (SW-055)", () => {
    expect(SAY_WHAT_FINISH_DECISION).toEqual({ decision: 'SW-055', date: '2026-12-10', subscribeAsk: 'after-first-story', resolution: '2160p' });
    expect(profile.publishing).toMatchObject({ subscribeAsk: SAY_WHAT_FINISH_DECISION.subscribeAsk, resolution: SAY_WHAT_FINISH_DECISION.resolution });
    const entry = decision(SAY_WHAT_FINISH_DECISION.decision).replace(/\s+/g, ' ');
    expect(entry).toContain('## SW-055: ');
    expect(entry).toContain(`Date: ${SAY_WHAT_FINISH_DECISION.date}.`);
    expect(entry).toContain(`\`publishing.resolution = '${SAY_WHAT_FINISH_DECISION.resolution}'\``);
    expect(entry).toContain(`\`publishing.subscribeAsk = '${SAY_WHAT_FINISH_DECISION.subscribeAsk}'\``);
    expect(entry).toContain('4k scaling and telling people to subscribe');
  });

  it('narrates only with the owner\'s chosen voice, through its own family (§6, SW-008, SW-011)', () => {
    const voiceId = /\(`([A-Za-z0-9]{20})`\)/.exec(section('## 6. Voice'))![1];
    expect(SAY_WHAT_VOICE.voiceId).toBe(voiceId);
    expect(SAY_WHAT_VOICE.voiceId).toBe('c6SfcYrb2t09NHXiT80T');
    expect(profile.voice.requireExplicit).toBe(true);
    const delivery = /Delivery: ([^\n]+(?:\n {2}[^\n]+)*)/.exec(section('## 6. Voice'))![1]!.replace(/\s+/g, ' ');
    expect(profile.voice.delivery!.toLowerCase()).toBe(delivery.toLowerCase());
    expect(SAY_WHAT_VOICE.description).toContain(profile.voice.delivery);
  });

  it('is the cut-out cartoon look in flat even light with no shading, and the presenter only (§7, SW-021)', () => {
    // The cartoon look's own values (the ones History & Economics reads), with the presenter only on the stage.
    const { medium, lighting, shading } = HISTORY_ECONOMICS_PROFILE.visual;
    expect([medium, lighting, shading]).toEqual(['cut-out cartoon', 'flat-even', 'none']);
    // SW-036 (ERA-1): the figures wear their story's own time and place, not a period costume always.
    expect(profile.visual).toMatchObject({ medium, lighting, shading, presence: 'presenter-only', periodCostume: false, burnInCaptions: true });
    expect(profile.identity.presenter).toMatchObject({ castKey: 'say-what-presenter' });
    // The locked traits are in the presenter's look.
    for (const trait of ['yellow casing', 'white screen', 'black facial features', 'red mouth', 'antennae with round tips', 'side speaker vents', 'yellow hoodie with a red question mark', 'dark backpack', 'white gloves', 'light chunky shoes']) {
      expect(profile.identity.presenter!.look).toContain(trait);
    }
    // The style pack is the cartoon look's wording, word for word, as the bible's section lists it.
    const look = sayWhatGuide().visualStyle;
    expect(look.promptFragment).toBe(CARTOON_STYLE_PACK.promptFragment);
    const bible = section('## 7. Visual style profile').replace(/\s+/g, ' ').toLowerCase();
    for (const words of ['simple 2D cartoon', 'giant round heads', 'stick-thin arms and legs', 'dot eyes', 'flat colours', 'no shading', 'wobbly black outline']) {
      expect(look.promptFragment).toContain(words);
      expect(bible).toContain(words.toLowerCase());
    }
    // Its banned looks: the cartoon look's and the channel's own; flat vector art is no longer banned (it is the look).
    expect(look.bannedLooks).toEqual([...CARTOON_STYLE_PACK.bannedLooks, 'photorealistic background', 'photograph', 'cartoon character pasted on a photo']);
    expect(look.bannedLooks.join(' ')).not.toMatch(/vector|clip ?art/i);
    expect(bible).not.toMatch(/not flat vector/);
    // The template names no anchors: the seed sets the cartoon look's approved drawings once they are stored.
    expect(look.anchors).toEqual({ character: null, set: null });
    // No words are drawn on the picture (SW-031: the owner's "floating words"); the captions carry the narration.
    expect(sayWhatGuide().pacing).toEqual(SAY_WHAT_PACING);
    expect(SAY_WHAT_PACING.onScreenText).toBe('none');
    expect(bible).toContain('no words on the picture');
    // The storyboard preset the look resolves to exists, and is not the first look's.
    expect(CHANNEL_VISUAL_PRESETS.map((p) => p.key)).toContain(SAY_WHAT_VISUAL_PRESET);
    expect(SAY_WHAT_VISUAL_PRESET).not.toBe(SAY_WHAT_FIRST_LOOK.visualPreset);
    // The owner's decision is on record in the bible, with its date.
    expect(SAY_WHAT_LOOK_DECISION).toEqual({ decision: 'SW-021', date: '2026-12-04' });
    expect(bible).toContain(`the owner decided the look on ${SAY_WHAT_LOOK_DECISION.date} (decisions ${SAY_WHAT_LOOK_DECISION.decision.toLowerCase()})`);
    // The first look is what the canonical look no longer is.
    expect(profile.visual).not.toMatchObject(SAY_WHAT_FIRST_LOOK.visual);
    expect(look.promptFragment).not.toBe(SAY_WHAT_FIRST_LOOK.stylePack.promptFragment);
  });

  it('narrates every story from his corner: the narrator on screen with the defaults of SW-027 (SW-024)', () => {
    // The profile parses with him (a narrator needs a presenter-only stage and a presenter) and carries the four numbers.
    expect(ChannelProfile.safeParse(profile).success).toBe(true);
    expect(SAY_WHAT_NARRATOR).toEqual({ targetCoverage: 0.75, minCoverage: 0.6, height: 0.42, maxAwayMs: 15_000 });
    expect(profile.visual.narrator).toEqual({ ...SAY_WHAT_NARRATOR, ...SAY_WHAT_NARRATOR_LIVING, modes: SAY_WHAT_NARRATOR_MODES });
    expect(profile.visual).toMatchObject({ presence: 'presenter-only' });
    expect(profile.identity.presenter).toMatchObject({ castKey: 'say-what-presenter' });
    expect(NewChannelGuideContent.parse(sayWhatGuide()).profile.visual.narrator).toEqual({ ...SAY_WHAT_NARRATOR, ...SAY_WHAT_NARRATOR_LIVING, modes: SAY_WHAT_NARRATOR_MODES });
    // Each number is the one SW-027 gives, as a share of the story or of the frame's height, and in seconds.
    expect(SAY_WHAT_NARRATOR_DECISION).toEqual({ decision: 'SW-024', defaults: 'SW-027', date: '2026-12-04' });
    const defaults = decision(SAY_WHAT_NARRATOR_DECISION.defaults).replace(/\s+/g, ' ');
    expect(defaults).toContain(`Date: ${SAY_WHAT_NARRATOR_DECISION.date}.`);
    expect(defaults).toContain(`the figure ${SAY_WHAT_NARRATOR.height} of the frame height`);
    expect(defaults).toContain(`a target of ${SAY_WHAT_NARRATOR.targetCoverage * 100}% of each story, with a ${SAY_WHAT_NARRATOR.minCoverage * 100}% floor`);
    expect(defaults).toContain(`The longest time away: ${SAY_WHAT_NARRATOR.maxAwayMs / 1000} s.`);
    const owner = decision(SAY_WHAT_NARRATOR_DECISION.decision).replace(/\s+/g, ' ');
    expect(owner).toContain(`Date: ${SAY_WHAT_NARRATOR_DECISION.date}. Decided by: the owner.`);
    // The decision records it built, naming the guide version production's channel got it in.
    expect(owner).toMatch(/- \*\*Built\*\* \(PRES-6, \d{4}-\d{2}-\d{2}\): .*production's channel got him as guide v\d+ on the deploy of/);
    // The bible says so: he narrates every story from his corner, and is never cast into a scene.
    const bible = section('## 7. Visual style profile').replace(/\s+/g, ' ');
    expect(bible).toContain('narrates every story from the bottom-left corner of the frame');
    expect(bible).toContain(`(${SAY_WHAT_NARRATOR_DECISION.decision}, with the defaults of ${SAY_WHAT_NARRATOR_DECISION.defaults})`);
    expect(bible).toContain('never cast or painted into a story scene');
  });

  it("steps out of his corner as the story asks, the scene behind him still: the owner's pick of option B (SW-042)", () => {
    expect(ChannelNarratorModes.parse(SAY_WHAT_NARRATOR_MODES)).toEqual(SAY_WHAT_NARRATOR_MODES);
    expect(profile.visual.narrator?.modes).toEqual(SAY_WHAT_NARRATOR_MODES);
    // A copy: a profile built from it never shares the constant.
    expect(sayWhatProfile().visual?.narrator?.modes).not.toBe(SAY_WHAT_NARRATOR_MODES);
    // Pops only: no whole-frame punch on Say What?; the staging makes a presenter beat's room.
    expect(SAY_WHAT_NARRATOR_MODES.reaction.kind).toBe('pop');
    expect(SAY_WHAT_NARRATOR_MODES.reaction).not.toHaveProperty('zoom');
    expect(SAY_WHAT_NARRATOR_MODES.presenter.room).toBe('staging');
    expect(SAY_WHAT_NARRATOR_MODES.returns).toBe('pop');
    // History & Economics has none.
    expect(HISTORY_ECONOMICS_PROFILE.visual.narrator).toBeUndefined();
    // The decision quotes the owner and states the numbers; the bible says so.
    const { presenter, reaction, peek, actions } = SAY_WHAT_NARRATOR_MODES;
    const d = decision(SAY_WHAT_NARRATOR_MODES_DECISION.decision).replace(/\s+/g, ' ');
    expect(d).toContain(`## ${SAY_WHAT_NARRATOR_MODES_DECISION.decision}: The narrator steps out of his corner as the story asks`);
    expect(d).toContain(`Date: ${SAY_WHAT_NARRATOR_MODES_DECISION.date}. Decided by: the owner`);
    expect(d).toContain('"I prefer option B. The mascot popping up from the bottom feels much more like an actual character interacting with the scene rather than a static overlay.');
    expect(d).toContain('Use your judgment on how best to integrate this into the existing composition system."');
    expect(d).toContain('No whole-frame punch on Say What?');
    expect(d).toContain(`${presenter.perStory.min} to ${presenter.perStory.max} presenter beats a story, ${presenter.ms.min / 1000} to ${presenter.ms.max / 1000} s each`);
    expect(d).toContain(`at most ${reaction.maxPerStory} pops a story, ${reaction.gapMs / 1000} s apart`);
    expect(d).toContain(`at most ${peek.maxPerStory} peeks`);
    expect(d).toContain(`at most ${actions.maxPerStory} actions, ${actions.gapMs / 1000} s apart`);
    expect(d).toContain(`a presenter beat ${presenter.height} of the frame's height`);
    const bible = section('### Scenes').replace(/\s+/g, ' ');
    expect(bible).toContain(`He steps out of his corner as the story asks (${SAY_WHAT_NARRATOR_MODES_DECISION.decision}, ${SAY_WHAT_NARRATOR_MODES_DECISION.date}`);
    expect(bible).toContain(`a presenter beat at ${presenter.height} of the frame's height`);
    expect(bible).toContain(`at most ${reaction.maxPerStory} a story, ${reaction.gapMs / 1000} s apart`);
  });

  it("has subtle sound effects in every story, with the lead's defaults (SW-030)", () => {
    expect(SAY_WHAT_SFX).toEqual({ ambience: { underSpeechDbBelowVoice: 30, betweenSpeechDbBelowVoice: 18 }, spot: { dbBelowVoice: 20, maxPerMinute: 4 }, fadeMs: { min: 300, max: 800 }, toleranceDb: 2, sectionClearMs: 2500 });
    expect(ChannelSfx.parse(SAY_WHAT_SFX)).toEqual(SAY_WHAT_SFX);
    expect(profile.sfx).toEqual(SAY_WHAT_SFX);
    expect(NewChannelGuideContent.parse(sayWhatGuide()).profile.sfx).toEqual(SAY_WHAT_SFX);
    // A copy: a profile built from it never shares the frozen constant.
    expect(sayWhatProfile().sfx).not.toBe(SAY_WHAT_SFX);
    // History & Economics has none.
    expect(HISTORY_ECONOMICS_PROFILE).not.toHaveProperty('sfx');
    // The bible states each number.
    const { ambience, spot, fadeMs, toleranceDb, sectionClearMs } = SAY_WHAT_SFX;
    const bible = section('### Sound effects').replace(/\s+/g, ' ');
    expect(bible).toContain(`(${SAY_WHAT_SFX_DECISION.decision}, ${SAY_WHAT_SFX_DECISION.date})`);
    expect(bible).toContain(`the ambience **${ambience.underSpeechDbBelowVoice} dB** below the voice under speech and **${ambience.betweenSpeechDbBelowVoice} dB** below it between speech`);
    expect(bible).toContain(`a spot effect **${spot.dbBelowVoice} dB** below the voice; never above the music`);
    expect(bible).toContain(`at most **${spot.maxPerMinute} a minute**`);
    expect(bible).toContain(`more than **${toleranceDb} dB** short of its target fails the render's \`sfx-levels\` check`);
    expect(bible).toContain(`over **${fadeMs.min}–${fadeMs.max} ms**`);
    expect(bible).toContain(`first **${sectionClearMs / 1000} s** of each section`);
    // The decision quotes the owner and states the same numbers.
    const d = decision(SAY_WHAT_SFX_DECISION.decision).replace(/\s+/g, ' ');
    expect(d).toContain(`## ${SAY_WHAT_SFX_DECISION.decision}: Subtle sound effects`);
    expect(d).toContain(`Date: ${SAY_WHAT_SFX_DECISION.date}. Decided by: the owner ("I think sound effects are extremely important`);
    expect(d).toContain("a background addition that you wouldn't notice until it's not there.\")");
    expect(d).toContain(`the ambience ${ambience.underSpeechDbBelowVoice} dB below the voice under speech and ${ambience.betweenSpeechDbBelowVoice} dB below it between speech; a spot effect ${spot.dbBelowVoice} dB below the voice`);
    expect(d).toContain(`at most ${spot.maxPerMinute} a minute`);
    expect(d).toContain(`beds fade over ${fadeMs.min} to ${fadeMs.max} ms; nothing over the narrator's first ${sectionClearMs / 1000} s of a section`);
    expect(d).toContain(`more than ${toleranceDb} dB short of a target fails`);
  });

  it("scores every story with the whole Emporium, under the whole story, one track held through each section (SW-045)", () => {
    expect(SAY_WHAT_MUSIC).toEqual({ allowedTones: ['curious', 'wonder', 'dramatic', 'tense', 'serious', 'melancholy', 'playful', 'uplifting'], bannedTones: [], underSpeechDbBelowVoice: 18, betweenSpeechDbBelowVoice: 8, wallToWall: true, holdPerSection: true, levelsAsHeard: true });
    expect(MusicToneProfile.parse(sayWhatMusic())).toEqual(sayWhatMusic());
    expect(NewChannelGuideContent.parse(sayWhatGuide()).musicTone).toEqual(sayWhatMusic());
    // A copy: a guide built from it never shares the frozen constant.
    expect(sayWhatMusic().allowedTones).not.toBe(SAY_WHAT_MUSIC.allowedTones);
    // The bible states each number.
    const { underSpeechDbBelowVoice: under, betweenSpeechDbBelowVoice: between } = SAY_WHAT_MUSIC;
    const bible = section('### Music').replace(/\s+/g, ' ');
    expect(bible).toContain(`(${SAY_WHAT_MUSIC_DECISION.decision}, ${SAY_WHAT_MUSIC_DECISION.date})`);
    expect(bible).toContain('No tone is banned');
    expect(bible).toContain('**one track held through each section**');
    expect(bible).toContain(`the music never closer than **${under} dB** below the voice while he talks and **${between} dB** below it in his pauses`);
    expect(bible).toContain('Levels, as heard (measured against the narration, with no duck under his words)');
    // The decision quotes the owner and states the same numbers.
    const d = decision(SAY_WHAT_MUSIC_DECISION.decision).replace(/\s+/g, ' ');
    expect(d).toContain(`## ${SAY_WHAT_MUSIC_DECISION.decision}: Lud and Schlatt's music under the whole story, one track a section`);
    expect(d).toContain(`Date: ${SAY_WHAT_MUSIC_DECISION.date}. Decided by: the owner ("Also the lud and schlatt music is all copyright free`);
    expect(d).toContain(`The music never closer than ${under} dB below the voice while he talks and ${between} dB below it in his pauses, as heard`);
    expect(d).toContain("the guide's 20 dB never reached it");
    expect(d).toContain('holds back US$1 of its cost cap');
  });

  it('stages every story with people, no floating words and props on the floor or a table, the narrator alive in his corner (SW-031)', () => {
    expect(SAY_WHAT_STAGING).toEqual({ peopleInEveryShot: true, textPops: false, propsGrounded: true });
    expect(profile.visual.staging).toEqual(SAY_WHAT_STAGING);
    expect(profile.visual.narrator?.motion).toBe('living');
    expect(NewChannelGuideContent.parse(sayWhatGuide()).profile.visual.staging).toEqual(SAY_WHAT_STAGING);
    expect(sayWhatGuide().pacing.onScreenText).toBe('none');
    // History & Economics has none: its scenes are staged as they always were.
    expect(HISTORY_ECONOMICS_PROFILE.visual).not.toHaveProperty('staging');
    expect(HISTORY_ECONOMICS_PROFILE.visual.narrator).toBeUndefined();
    // The bible says so, and the decision quotes the owner.
    const bible = section('### Scenes').replace(/\s+/g, ' ');
    expect(bible).toContain(`(${SAY_WHAT_SCENES_DECISION.decision}, ${SAY_WHAT_SCENES_DECISION.date})`);
    for (const rule of ['at least one person of the story', 'no words on the picture', 'rests on the floor, the ground or a table top', 'breathes, sways']) expect(bible).toContain(rule);
    const d = decision(SAY_WHAT_SCENES_DECISION.decision).replace(/\s+/g, ' ');
    expect(d).toContain(`## ${SAY_WHAT_SCENES_DECISION.decision}: Scenes with people, no floating words, a living narrator`);
    expect(d).toContain('"Some issues with the preview that need to get caught like why is there just mostly empty images without characters or anything going on and also the floating words.');
  });

  it('has the brand tokens and the fonts of §7, each font a stored brand asset of role font', () => {
    const tokens = tableRows(section('### Brand tokens'));
    const hexes = tokens.flatMap(([, value]) => [...value!.matchAll(/`(#[0-9A-F]{6})`/g)].map((m) => m[1]));
    expect(profile.brand.colors.map((c) => c.hex)).toEqual(hexes);
    expect(hexes).toEqual(['#FFD700', '#FFFFFF', '#0B0B0E', '#E53935', '#F2AE00', '#D4DEE8']);
    expect(tokens.filter(([, value]) => /SIL OFL 1\.1/.test(value!)).map(([use, value]) => [use, value!.replace(' (SIL OFL 1.1)', '')])).toEqual([
      ['Titles, thumbnails', 'Bebas Neue'],
      ['Headlines', 'Montserrat ExtraBold'],
      ['Support text', 'Montserrat Regular / Medium'],
    ]);
    expect(profile.brand.fonts.map((f) => [f.role, f.family, f.weights])).toEqual([
      ['titles', 'Bebas Neue', [400]],
      ['headlines', 'Montserrat', [800]],
      ['support', 'Montserrat', [400, 500]],
    ]);
    for (const f of profile.brand.fonts) expect(profile.brand.assets.find((a) => a.key === f.assetKey)).toMatchObject({ role: 'font', licence: expect.stringMatching(/^SIL Open Font License 1\.1 \(packages\/render\/fonts\/OFL-/) });
    expect(profile.thumbnail).toMatchObject({ layouts: ['banner-scene', 'big-reaction', 'subject-dominant'], fontFamily: '"Bebas Neue", sans-serif', mascot: 'optional' });
    expect(profile.publishing.honestTitles).toBe(true);
  });
});

describe('the brand set the registry holds', () => {
  it('is every approved file, each on disk, with a role the presenter rig can read without a table of its own', () => {
    const roles = SAY_WHAT_BRAND_FILES.map((f) => f.role);
    expect(new Set(roles).size).toBe(roles.length);
    for (const f of SAY_WHAT_BRAND_FILES) {
      expect(existsSync(`${ROOT}${f.path}`), f.path).toBe(true);
      if (f.licenceFile) expect(existsSync(`${ROOT}${f.licenceFile}`), f.licenceFile).toBe(true);
    }
    // The presenter rig's files, laid out as the brand folder lays them out, are exactly the registry's mascot files of those roles.
    const rig = presenterMascotFilesIn('brand/say-what/mascot');
    const pathOf = (role: string) => SAY_WHAT_BRAND_FILES.find((f) => f.role === role)?.path;
    expect(pathOf(brandRole.mascotMaster)).toBe(rig.master);
    for (const e of PRESENTER_HEAD_EXPRESSIONS) expect(pathOf(brandRole.mascotHead(e))).toBe(rig.heads[e]);
    for (const p of PRESENTER_POSE_FILES) expect(pathOf(brandRole.mascotPose(p))).toBe(rig.poses[p]);
    for (const k of PRESENTER_MOUTH_KEYS) expect(pathOf(brandRole.mascotMouth(k))).toBe(rig.mouths[k]);
    // Every file approved by the owner, none awaiting: the set with SW-013, the talking mouths on their own with SW-014.
    expect(SAY_WHAT_BRAND_FILES.filter((f) => f.approval !== 'approved' || !f.approvedBy).map((f) => f.role)).toEqual([]);
    expect(SAY_WHAT_MOUTHS_APPROVAL).toEqual({ decision: 'SW-014', date: '2026-12-03' });
    expect(SAY_WHAT_BRAND_FILES.filter((f) => f.approvedBy === SAY_WHAT_MOUTHS_APPROVAL).map((f) => f.role)).toEqual(PRESENTER_MOUTH_KEYS.map((k) => brandRole.mascotMouth(k)));
    for (const f of SAY_WHAT_BRAND_FILES.filter((x) => x.approvedBy !== SAY_WHAT_MOUTHS_APPROVAL)) expect(f.approvedBy, f.role).toEqual({ decision: SAY_WHAT_BRAND_SET.decision, date: SAY_WHAT_BRAND_SET.approved });
    for (const f of SAY_WHAT_BRAND_FILES.filter((x) => x.kind === 'VECTOR')) expect(f.licence, f.role).toContain(`drawn for the owner (${f.approvedBy!.decision})`);
    // Each approval is on record in docs/DECISIONS.md, with the date the registry gives it.
    expect(decision(SAY_WHAT_BRAND_SET.decision)).toContain(`- **Date:** ${SAY_WHAT_BRAND_SET.approved}`);
    const mouths = decision(SAY_WHAT_MOUTHS_APPROVAL.decision);
    expect(mouths).toContain('## SW-014: The talking mouths are approved');
    expect(mouths).toContain(`- **Date:** ${SAY_WHAT_MOUTHS_APPROVAL.date}`);
    expect(mouths).toContain(`The owner approved the ${PRESENTER_MOUTH_KEYS.length} talking-mouth files`);
    expect(SAY_WHAT_BRAND_FILES.filter((f) => f.kind === 'FONT').map((f) => f.role)).toEqual(['font.bebas-neue-400', 'font.montserrat-100-900', 'font.montserrat-italic-100-900']);
    expect(SAY_WHAT_BRAND_FILES).toHaveLength(1 + 6 + 3 + 5 + 18 + 6 + 3 + 3);
  });

  it('is named in the profile, one brand asset per file, the reaction pose as the thumbnail mascot', () => {
    expect(profile.brand.assets.map((a) => a.key)).toEqual(SAY_WHAT_BRAND_FILES.map((f) => brandAssetKey(f.role)));
    expect(profile.brand.assets.find((a) => a.key === 'mascot-master')).toMatchObject({ role: 'mascot-master', version: 1 });
    expect(profile.brand.assets.filter((a) => a.role === 'mascot-reaction').map((a) => a.key)).toEqual([brandAssetKey(brandRole.mascotPose(SAY_WHAT_REACTION_POSE))]);
    expect(profile.brand.assets.find((a) => a.key === 'mascot-mouth-default-closed')!.source).toBe('brand/say-what/mascot/mouths/default_closed.svg (Say What? brand set v1, approved 2026-12-03, SW-014)');
    expect(profile.brand.assets.find((a) => a.key === 'mascot-master')!.source).toBe('brand/say-what/mascot/mascot_front.svg (Say What? brand set v1, approved 2026-12-03, SW-013)');
    // With the seed's ids, each entry names its file's asset.
    const ids = new Map(SAY_WHAT_BRAND_FILES.map((f, i) => [f.role, `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`]));
    const stored = NewChannelProfile.parse(sayWhatProfile({ assets: ids, visualProfileFamilyId: '00000000-0000-4000-8000-999999999999' }));
    expect(stored.brand.assets.map((a) => a.assetId)).toEqual([...ids.values()]);
    expect(stored.visual.visualProfileFamilyId).toBe('00000000-0000-4000-8000-999999999999');
  });

  it("is in the runtime image: the Dockerfile's runtime stage copies every file the seed reads", () => {
    // The runtime stage's COPY --from=build lines (WORKDIR /app, the seed's root), their sources expanded against the
    // repository as the build stage has it (COPY . .).
    const dockerfile = doc('Dockerfile');
    const runtime = dockerfile.slice(dockerfile.indexOf('\nFROM base AS runtime'));
    expect(runtime.length).toBeLessThan(dockerfile.length);
    const walk = (dir: string): string[] => readdirSync(join(ROOT, dir)).flatMap((n) => (statSync(join(ROOT, dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
    const inImage = new Set<string>();
    for (const m of runtime.matchAll(/^COPY --from=build ((?:\S+ )+)(\S+)$/gm)) {
      const sources = m[1]!.trim().split(' ').map((s) => s.replace(/^\/app\//, ''));
      const dest = m[2]!.replace(/\/$/, '');
      for (const src of sources) {
        const at = src.lastIndexOf('/');
        if (src.includes('*')) {
          const name = new RegExp(`^${src.slice(at + 1).replace(/\./g, '\\.').replace(/\*/g, '[^/]*')}$`);
          for (const n of readdirSync(join(ROOT, src.slice(0, at)))) if (name.test(n) && statSync(join(ROOT, src.slice(0, at), n)).isFile()) inImage.add(join(dest, n));
        } else if (existsSync(join(ROOT, src)) && statSync(join(ROOT, src)).isDirectory()) {
          for (const f of walk(src)) inImage.add(join(dest, f.slice(src.length + 1)));
        } else if (existsSync(join(ROOT, src))) {
          inImage.add(m[2]!.endsWith('/') || sources.length > 1 ? join(dest, src.slice(at + 1)) : dest);
        }
      }
    }
    // The brand set and the thumbnails' costumes (the seed's thumbnails step reads those; KI-755: they were left out).
    const files = [...SAY_WHAT_BRAND_FILES, ...SAY_WHAT_COSTUME_FILES];
    const read = [...new Set(files.flatMap((f) => [f.path, ...(f.licenceFile ? [f.licenceFile] : [])]))];
    expect(read).toHaveLength(files.length + 2);
    expect(SAY_WHAT_COSTUME_FILES.length).toBeGreaterThan(0);
    expect(read.filter((p) => !inImage.has(p))).toEqual([]);
    // Nor does .dockerignore keep one of them out of the build stage.
    const ignored = doc('.dockerignore')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && !l.startsWith('!'))
      .map((p) => new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '\0').replace(/\*/g, '[^/]*').replace(/\0/g, '(?:.*/)?')}(?:/.*)?$`));
    expect(read.filter((p) => ignored.some((re) => re.test(p)))).toEqual([]);
  });

  it('registers exactly the fonts the renderer bundles, with their licences', () => {
    const fonts = SAY_WHAT_BRAND_FILES.filter((x) => x.kind === 'FONT');
    expect(fonts.map((f) => f.path)).toEqual(BUNDLED_FONTS.map((b) => `packages/render/fonts/${b.file}`));
    expect(fonts.map((f) => f.licenceFile)).toEqual(['packages/render/fonts/OFL-BebasNeue.txt', 'packages/render/fonts/OFL-Montserrat.txt', 'packages/render/fonts/OFL-Montserrat.txt']);
    for (const f of fonts) expect(readFileSync(`${ROOT}${f.licenceFile}`, 'utf8')).toMatch(/SIL OPEN FONT LICENSE Version 1\.1/);
  });
});
