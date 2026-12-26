import {
  CARTOON_STYLE_PACK,
  DEFAULT_CAPTION_STYLE,
  DEFAULT_PACING_RULES,
  PRESENTER_HEAD_EXPRESSIONS,
  PRESENTER_MOUTH_KEYS,
  PRESENTER_POSE_FILES,
  THUMBNAIL_COSTUMES,
  type CaptionLook,
  type ChannelFormat,
  type ThumbnailCostume,
  type ChannelNarrator,
  type ChannelNarratorModes,
  type ChannelProfileInput,
  type ChannelSfx,
  type ChannelStaging,
  type ChannelStylePack,
  type CreateChannelInput,
  type EraPolicy,
  type HonestyLabels,
  type FormatPart,
  type MusicTone,
  type MusicToneProfile,
  type PacingRules,
  type PerformanceStrategy,
} from '@docengine/core';
import { brandAssetKey, brandRole } from '../brand-roles.ts';

/**
 * The Say What? channel as its bible decides it (docs/channels/SAY_WHAT.md
 * v1, with DECISIONS SW-001…SW-014 and the look of SW-021): the one canonical
 * configuration the seed writes into the database (seedSayWhat,
 * @docengine/animation/seed) and the test fixture is derived from. When the
 * bible and this file disagree, fix one of them (a unit test holds the
 * decided numbers to the bible).
 *
 * The seed writes it once, as the channel's guide version 1; after that the
 * channel's versions are a person's, and this file never changes them. The
 * two exceptions are the owner's decisions of 2026-12-04, each given once as a
 * new guide version (the earlier versions stay as they are): the look
 * (SW-021; a channel seeded with the first look, SAY_WHAT_FIRST_LOOK, gets
 * it) and the narrator on screen (SW-024 with the defaults of SW-027; a
 * channel none of whose versions has had one gets SAY_WHAT_NARRATOR). The
 * owner's sound effects of 2026-12-05 are given the same way (SW-030: a
 * channel none of whose versions has had them gets SAY_WHAT_SFX), and so are
 * the owner's scenes of 2026-12-05 (SW-031: a channel none of whose versions
 * has had them gets SAY_WHAT_STAGING, no words on the picture and the living
 * narrator, SAY_WHAT_NARRATOR_MOTION). The owner's opening of 2026-12-06 (SW-033: a title flash, then a
 * 20-second spoiler-free intro, SAY_WHAT_OPENING) is in the profile's anthology format; a channel seeded before it
 * gets it only from a seed step that gives it once as a new guide version (withSayWhatOpening).
 * The owner's story eras of 2026-12-06 (SW-036: modern, historic or a mix, SAY_WHAT_ERA, and figures dressed for their
 * story's own time and place) are in the profile too; a channel seeded before them gets them once as a new guide
 * version from the seed's last step (withEraMix, @docengine/animation).
 */

/** The thumbnail styles (SW-035): banner-scene (the owner's drafts, the default), big-reaction, subject-dominant. */
export const SAY_WHAT_THUMBNAIL_LAYOUTS = ['banner-scene', 'big-reaction', 'subject-dominant'] as const;
/** The layouts the seed gave the channel before SW-035 (guide v1 to the one before the thumbnails' version). */
export const SAY_WHAT_THUMBNAIL_LAYOUTS_V1 = ['subject-dominant', 'mascot-reaction', 'character-side'] as const;

export const SAY_WHAT_CHANNEL = {
  slug: 'say-what',
  name: 'Say What?',
  niche: 'Broad, curiosity-driven documentary entertainment: extraordinary true stories, fully illustrated',
} as const;

// ── The brand set (SW-013) ───────────────────────────────────────────────────

/** The approved brand set the registry holds: its name and version (every file of it carries them). */
export const SAY_WHAT_BRAND_SET = { name: 'say-what', version: 1, approved: '2026-12-03', decision: 'SW-013' } as const;

/** An owner's approval of brand files: the decision that records it and its date. */
export interface BrandApproval {
  decision: string;
  date: string;
}
/** The brand set: the vector master, its heads, views and poses, and the logo set (SW-013). */
const SET_APPROVAL: BrandApproval = { decision: SAY_WHAT_BRAND_SET.decision, date: SAY_WHAT_BRAND_SET.approved };
/** The talking mouths, drawn after the set and approved by the owner on their own (SW-014: option b, a short flat line between words for the mouthless skeptical face). */
export const SAY_WHAT_MOUTHS_APPROVAL: BrandApproval = { decision: 'SW-014', date: '2026-12-03' };

const artLicence = (a: BrandApproval | null) => `Owner-commissioned art: the channel owner's own brand, drawn for the owner${a ? ` (${a.decision})` : ''}`;
const LOGO_LICENCE = `${artLicence(SET_APPROVAL)}; its lettering is set in Montserrat (SIL OFL 1.1)`;
const FONT_LICENCE = 'SIL Open Font License 1.1';

/** One file of the brand set as the registry stores it. */
export interface BrandFile {
  /** The registry role (brandRole): what the file is. */
  role: string;
  /** Where it is, relative to the repository root. */
  path: string;
  kind: 'VECTOR' | 'FONT';
  mimeType: 'image/svg+xml' | 'font/ttf';
  /** The role the profile's brand asset entry gives it (mascot-master, mascot-head, …, logo, font). */
  profileRole: string;
  /**
   * Approved by the owner, or registered while it awaits the owner's approval (a reader must not use such a file as
   * approved art). Every file of the set is approved today: the set with SW-013, the talking mouths with SW-014.
   */
  approval: 'approved' | 'awaiting-owner';
  /** The decision that approved it (null while it awaits the owner). */
  approvedBy: BrandApproval | null;
  licence: string;
  /** A font's licence file (the SIL OFL travels with the font), relative to the repository root. */
  licenceFile?: string;
}

const MASCOT = 'brand/say-what/mascot';
const COSTUMES = 'brand/say-what/costumes';
const LOGO = 'brand/say-what/logo';
const FONTS = 'packages/render/fonts';

const art = (role: string, path: string, profileRole: string, approvedBy: BrandApproval | null = SET_APPROVAL, licence = artLicence(approvedBy)): BrandFile => ({ role, path, kind: 'VECTOR', mimeType: 'image/svg+xml', profileRole, approval: approvedBy ? 'approved' : 'awaiting-owner', approvedBy, licence });
const font = (role: string, file: string, licenceFile: string): BrandFile => ({ role, path: `${FONTS}/${file}`, kind: 'FONT', mimeType: 'font/ttf', profileRole: 'font', approval: 'approved', approvedBy: SET_APPROVAL, licence: FONT_LICENCE, licenceFile: `${FONTS}/${licenceFile}` });

/** The mascot's other views (not part of the presenter rig). */
export const SAY_WHAT_MASCOT_VIEWS = ['three_quarter', 'side', 'back'] as const;
/** The logo set: the role's name and the file (the outlined twins have no live text, so they draw without the font). */
const LOGOS = [
  ['stacked', 'logo_stacked.svg'],
  ['horizontal', 'logo_horizontal.svg'],
  ['wordmark_tagline', 'wordmark_tagline.svg'],
  ['icon_app', 'icon_app.svg'],
  ['icon_profile', 'icon_profile.svg'],
  ['icon_mono', 'icon_mono.svg'],
] as const;
const OUTLINED_LOGOS = [
  ['stacked', 'logo_stacked.svg'],
  ['horizontal', 'logo_horizontal.svg'],
  ['wordmark_tagline', 'wordmark_tagline.svg'],
] as const;

/**
 * The pose the thumbnail's mascot-reaction layout draws (its brand asset's role is "mascot-reaction", the role the
 * Packager looks for first): the channel's name as a pose.
 */
export const SAY_WHAT_REACTION_POSE = 'shocked' satisfies (typeof PRESENTER_POSE_FILES)[number];

/**
 * Every file of the brand set the registry holds: the mascot's vector master, its six expression heads, its three
 * other views, its five poses, its eighteen talking mouths (approved on their own, SW-014), the logo set (live-text and
 * outlined) and the fonts bundled with the renderer. Nothing here is generated.
 */
export const SAY_WHAT_BRAND_FILES: readonly BrandFile[] = Object.freeze([
  art(brandRole.mascotMaster, `${MASCOT}/mascot_front.svg`, 'mascot-master'),
  ...PRESENTER_HEAD_EXPRESSIONS.map((e) => art(brandRole.mascotHead(e), `${MASCOT}/heads/head_${e}.svg`, 'mascot-head')),
  ...SAY_WHAT_MASCOT_VIEWS.map((v) => art(brandRole.mascotView(v), `${MASCOT}/views/mascot_${v}.svg`, 'mascot-view')),
  ...PRESENTER_POSE_FILES.map((p) => art(brandRole.mascotPose(p), `${MASCOT}/poses/pose_${p}.svg`, p === SAY_WHAT_REACTION_POSE ? 'mascot-reaction' : 'mascot-pose')),
  ...PRESENTER_MOUTH_KEYS.map((k) => art(brandRole.mascotMouth(k), `${MASCOT}/mouths/${k}.svg`, 'mascot-mouth', SAY_WHAT_MOUTHS_APPROVAL)),
  ...LOGOS.map(([name, file]) => art(brandRole.logo(name), `${LOGO}/${file}`, 'logo', SET_APPROVAL, LOGO_LICENCE)),
  ...OUTLINED_LOGOS.map(([name, file]) => art(brandRole.logoOutlined(name), `${LOGO}/outlined/${file}`, 'logo', SET_APPROVAL, LOGO_LICENCE)),
  font(brandRole.font('bebas-neue', '400'), 'BebasNeue-Regular.ttf', 'OFL-BebasNeue.txt'),
  font(brandRole.font('montserrat', '100-900'), 'Montserrat-Variable.ttf', 'OFL-Montserrat.txt'),
  font(brandRole.font('montserrat-italic', '100-900'), 'Montserrat-Italic-Variable.ttf', 'OFL-Montserrat.txt'),
]);

/** The decision that brought the topic costumes and the two thumbnail styles (THUMB-1, the owner's drafts of 2026-12-06). */
export const SAY_WHAT_THUMBNAILS_DECISION = { decision: 'SW-035', date: '2026-12-06' } as const;

/**
 * The owner's approval of THUMB-1's eight costumes, in chat on 2026-12-06 (SW-035, amended by COSTUME-2): "I couldnt
 * find anywhere to approve the characters but I approve them" (the characters: the mascot's costumes).
 */
export const SAY_WHAT_COSTUMES_APPROVAL: BrandApproval & { words: string } = {
  decision: SAY_WHAT_THUMBNAILS_DECISION.decision,
  date: '2026-12-06',
  words: 'I couldnt find anywhere to approve the characters but I approve them',
};

/** THUMB-1's eight costumes: the ones the owner approved (SAY_WHAT_COSTUMES_APPROVAL). */
export const SAY_WHAT_APPROVED_COSTUMES: readonly ThumbnailCostume[] = ['detective-fedora', 'explorer-hat', 'miner-helmet', 'laurel-wreath', 'top-hat', 'captain-cap', 'hard-hat', 'lab-goggles'];

/**
 * The hand-made topic costumes (SW-035): vector pieces drawn in the master's units to sit on his head in thumbnails.
 * THUMB-1's eight (a detective fedora, an explorer hat, a miner's helmet with a lamp, a Roman laurel wreath, a top hat,
 * a captain's cap, a hard hat, lab goggles), approved by the owner on 2026-12-06 (SAY_WHAT_COSTUMES_APPROVAL), and
 * COSTUME-2's twelve (modern and historic), registered awaiting the owner's approval (thumbnails may wear them
 * meanwhile, since the owner sees every thumbnail at Gate 2 before anything is published). Since COSTUME-2 every
 * episode's costume is designed for its own theme and setting; these are the designer's examples and the fallback.
 * Separate pieces over his approved art, never part of it: the master, heads and poses are unchanged. Not in the
 * profile's brand assets and not in SAY_WHAT_BRAND_FILES (the seed's thumbnails step registers them).
 */
export const SAY_WHAT_COSTUME_FILES: readonly BrandFile[] = Object.freeze(
  THUMBNAIL_COSTUMES.map((c) =>
    SAY_WHAT_APPROVED_COSTUMES.includes(c)
      ? art(brandRole.costume(c), `${COSTUMES}/costume_${c}.svg`, 'costume', SAY_WHAT_COSTUMES_APPROVAL, `Drawn for the channel by the studio from the owner's brand set (${SAY_WHAT_THUMBNAILS_DECISION.decision}); approved by the owner on ${SAY_WHAT_COSTUMES_APPROVAL.date}`)
      : art(brandRole.costume(c), `${COSTUMES}/costume_${c}.svg`, 'costume', null, `Drawn for the channel by the studio from the owner's brand set (${SAY_WHAT_THUMBNAILS_DECISION.decision}, COSTUME-2); awaiting the owner's approval`),
  ),
);

/** The brand file of a role (one of SAY_WHAT_BRAND_FILES). */
export function sayWhatBrandFile(role: string): BrandFile {
  const file = SAY_WHAT_BRAND_FILES.find((f) => f.role === role);
  if (!file) throw new Error(`No Say What? brand file has the role ${role}`);
  return file;
}

const FONT_KEYS = { bebas: brandAssetKey(brandRole.font('bebas-neue', '400')), montserrat: brandAssetKey(brandRole.font('montserrat', '100-900')) };

// ── The presenter (§7) ───────────────────────────────────────────────────────

/** What sets the mascot apart (its head and face) and what it wears: the locked traits. */
export const SAY_WHAT_PRESENTER_LOOK = {
  features: 'a retro television set for a head: yellow casing, white screen with black facial features, red mouth and accents, two short antennae with round tips, side speaker vents, strong black outlines',
  costume: 'a yellow hoodie with a red question mark, a dark backpack, white gloves, light chunky shoes',
} as const;

export const SAY_WHAT_PRESENTER = {
  castKey: 'say-what-presenter',
  name: 'The Say What? presenter',
  aliases: ['the Say What? mascot', 'retro television presenter'],
  look: `${SAY_WHAT_PRESENTER_LOOK.features}; ${SAY_WHAT_PRESENTER_LOOK.costume}`,
} as const;

// ── The voice (§6, SW-011) ───────────────────────────────────────────────────

export const SAY_WHAT_DELIVERY = 'Warm, curious, confident and conversational; a lift on reveals; measured and respectful on tragedies.';

/**
 * The channel's own voice profile family (SW-011): the owner's chosen voice (§6), reached only through this family, so
 * its delivery settings can differ from History & Economics' house narrator, which uses the same voice. Version 1 is
 * the expressive strategy (the script's feelings become delivery cues: a lift on reveals, a somber, deliberate read on
 * tragedies) with the house's performance words and the provider's default settings; the model and output format are
 * the deployment's (its configured defaults, read when the family is made).
 */
export const SAY_WHAT_VOICE = {
  /** The voice provider the family is for (its key in the provider registry). */
  provider: 'elevenlabs',
  voiceId: 'c6SfcYrb2t09NHXiT80T',
  language: 'en',
  familyName: 'Say What? presenter',
  description: `Say What?'s own voice (SAY_WHAT.md §6, SW-011). Delivery: ${SAY_WHAT_DELIVERY}`,
  strategy: 'EXPRESSIVE' satisfies PerformanceStrategy,
  notes: 'Version 1 from the channel bible (SAY_WHAT.md §6): the owner\'s chosen voice; the expressive strategy, the house performance words (curious, excited on reveals, somber and deliberate on tragedies) and the provider\'s default settings. No auditions in ordinary production.',
} as const;

// ── The look (§7, SW-021) ────────────────────────────────────────────────────

/** The owner's decision of the channel's look: the cut-out cartoon, the hand of the reference film (SW-021). */
export const SAY_WHAT_LOOK_DECISION = { decision: 'SW-021', date: '2026-12-04' } as const;

/** The storyboard library's preset the channel's look resolves to (CHANNEL_VISUAL_PRESETS; KI-54). */
export const SAY_WHAT_VISUAL_PRESET = 'cut-out-cartoon';

/**
 * The cut-out cartoon look as the profile's visual section states it: the medium the prompts name, flat even light and
 * no shading (the cartoon look's own values: the ones a channel that states nothing reads).
 */
export const SAY_WHAT_LOOK = { visual: { medium: 'cut-out cartoon', lighting: 'flat-even', shading: 'none' } } as const;

// ── The narrator on screen (SW-024, SW-027) ──────────────────────────────────

/** The owner's decision that the presenter is on screen most of every video (SW-024), and the lead's defaults for it (SW-027). */
export const SAY_WHAT_NARRATOR_DECISION = { decision: 'SW-024', defaults: 'SW-027', date: '2026-12-04' } as const;

/**
 * The presenter narrates every story from the bottom-left corner of the frame (SW-024): small (0.42 of the frame's
 * height), facing into the picture, talking with the story's narration and reacting to it, stepping aside only where a
 * shot needs the whole frame. The four numbers are SW-027's defaults, the profile's to change: on screen for 75% of
 * each story (a render under 60% fails its 'presenter' check), and never away longer than 15 s by choice.
 */
export const SAY_WHAT_NARRATOR = { targetCoverage: 0.75, minCoverage: 0.6, height: 0.42, maxAwayMs: 15_000 } as const satisfies ChannelNarrator;

// ── Sound effects (SW-030) ───────────────────────────────────────────────────

/** The owner's wish for subtle sound effects, with the lead's defaults (SW-030, SFX-1). */
export const SAY_WHAT_SFX_DECISION = { decision: 'SW-030', date: '2026-12-05' } as const;

/**
 * Sound effects in every story's mix (SW-030): an ambience bed for each place and a few spot effects on the actions on
 * screen, "a background addition that you wouldn't notice until it's not there". The bed sits 30 dB below the voice
 * under speech and 18 dB below between it; a spot effect 20 dB below the voice, at most four a minute; beds fade in and
 * out over 300-800 ms; the narrator's first 2.5 s of each section stay clear; and a measure more than 2 dB short of its
 * target fails the render's 'sfx-levels' check.
 */
export const SAY_WHAT_SFX = {
  ambience: { underSpeechDbBelowVoice: 30, betweenSpeechDbBelowVoice: 18 },
  spot: { dbBelowVoice: 20, maxPerMinute: 4 },
  fadeMs: { min: 300, max: 800 },
  toleranceDb: 2,
  sectionClearMs: 2500,
} as const satisfies ChannelSfx;

/** A copy of the sound effects setting a profile may hold (the constant is frozen). */
export const sayWhatSfx = (): ChannelSfx => JSON.parse(JSON.stringify(SAY_WHAT_SFX)) as ChannelSfx;

// ── Scenes with people, no floating words, a living narrator (SW-031) ────────

/**
 * The owner on the first sample (2026-12-05): "Some issues with the preview that need to get caught like why is there
 * just mostly empty images without characters or anything going on and also the floating words. Also the little mascot
 * needs some body movement maybe because it seems a little weird being fully static."
 */
export const SAY_WHAT_SCENES_DECISION = { decision: 'SW-031', date: '2026-12-05' } as const;

/**
 * How a story's scenes are staged (SW-031): every shot shows at least one of the story's people doing what the
 * narration says (an absence, a legend or a record is told through people: onlookers, a teller and listeners, a clerk
 * at a ledger); no floating words (no pops, no words in a bubble: the captions carry the narration); a prop rests on
 * the floor, the ground or a table, or is held, never on a wall, a sill or a shelf high on a wall.
 */
export const SAY_WHAT_STAGING = { peopleInEveryShot: true, textPops: false, propsGrounded: true } as const satisfies ChannelStaging;

/** The narrator's restrained living motion (SW-031): breathing, a sway, the antennae, nods, a settle and a blink. */
export const SAY_WHAT_NARRATOR_MOTION = 'living' as const satisfies ChannelNarrator['motion'];

/**
 * His lively mouth (SW-031, the owner on the same sample: "on the first pass I felt like his lips weren't animated
 * enough like they weren't lining up with the words much"): the syllabic rule on the narration as heard, replacing the
 * restrained talking the owner chose for this channel (SW-014's option (b)).
 */
export const SAY_WHAT_NARRATOR_MOUTH = 'lively' as const satisfies ChannelNarrator['mouth'];

/**
 * Bigger and a bit off the screen (SW-031, the owner: "I feel like he could be bigger and a bit off the screen"): drawn
 * 1.4 times his height (his head about 248 px at 1080p instead of 177), a tenth of his width past the frame's left edge
 * and 0.18 of his height below its bottom edge (his lower legs and feet), so he leans in from the corner. His face,
 * eyes, mouth and antennae stay on screen at every frame; his corner, which the story and the captions keep clear
 * of, grows to x 0–0.242, y 0.450–1 (from x 0–0.177, y 0.525–1): his figure and his art's whole reach (a held-out
 * hand, the reading pose's question mark on a nod, the halo) plus the margin.
 */
export const SAY_WHAT_NARRATOR_FRAMING = { scale: 1.4, bleed: { left: 0.1, below: 0.18 } } as const satisfies Pick<ChannelNarrator, 'scale' | 'bleed'>;

/** What guide v6 adds to the narrator (SW-031): the living motion, the lively mouth, and his size and place. */
export const SAY_WHAT_NARRATOR_LIVING = { motion: SAY_WHAT_NARRATOR_MOTION, mouth: SAY_WHAT_NARRATOR_MOUTH, ...SAY_WHAT_NARRATOR_FRAMING } as const satisfies Partial<ChannelNarrator>;

// ── His modes inside a story (SW-042) ───────────────────────────────────────

/**
 * The owner (2026-12-06), choosing among NARR-2's prototypes: "I prefer option B. The mascot popping up from the
 * bottom feels much more like an actual character interacting with the scene rather than a static overlay. Explore
 * developing this as the primary presentation approach, with dynamic entrances, exits, scaling and positioning
 * depending on the narrative context. I'd also like the mascot to have independent movement where appropriate, rather
 * than always zooming the entire background with it. The goal is to make the mascot feel like it's participating in
 * the story, while keeping the underlying scenes visually immersive. Use your judgment on how best to integrate this
 * into the existing composition system."
 */
export const SAY_WHAT_NARRATOR_MODES_DECISION = { decision: 'SW-042', date: '2026-12-06' } as const;

/**
 * Say What?'s narrator modes (SW-042, docs/design/NARRATOR_MODES.md): every value of the owner's pick in one place.
 * Presenter beats at 0.83 (3 to 5 a story, 2.5 to 8 s), the shot staged right of him (the camera ease only where the
 * staging cannot fit); big reactions pop up from the frame's foot at 0.84 asked (at most 4 a story, 30 s apart, 1 to
 * 2 s); peeks at 0.62 on hedged lines (at most 2); his actions in place at most 12 a story, 4 s apart; he comes back
 * from away by a pop; at least 4 s in his corner between moments, 3 s between any two changes. No punch: the scene
 * behind him stays still.
 */
export const SAY_WHAT_NARRATOR_MODES = {
  presenter: { height: 0.83, room: 'staging', perStory: { min: 3, max: 5 }, ms: { min: 2500, max: 8000 } },
  reaction: { kind: 'pop', height: 0.84, maxPerStory: 4, gapMs: 30_000, ms: { min: 1000, max: 2000 } },
  peek: { height: 0.62, maxPerStory: 2, ms: { min: 1500, max: 5000 } },
  actions: { maxPerStory: 12, gapMs: 4000 },
  returns: 'pop',
  minCornerMs: 4000,
  changeGapMs: 3000,
  shares: { presenter: { min: 0.06, max: 0.2 }, reaction: { max: 0.05 } },
} as const satisfies ChannelNarratorModes;

/** A copy of Say What?'s modes (a profile built from it never shares the constant). */
export const sayWhatNarratorModes = (): ChannelNarratorModes => JSON.parse(JSON.stringify(SAY_WHAT_NARRATOR_MODES)) as ChannelNarratorModes;

// ── The opening: a title flash, then a 20-second intro (SW-033) ─────────────

/**
 * The owner (2026-12-06), on the guide v6 sample: "we need to make a better intro not like a slideshow intro ... each
 * video also needs its own unique 3-4 seconds quick flash intro that reads the title ... and then go straight into the
 * intro in the script ... there should be a 20 seconds intro explaining the video etc to bring the stories together
 * without spoiling it even explaining any of the stories".
 */
export const SAY_WHAT_OPENING_DECISION = { decision: 'SW-033', date: '2026-12-06' } as const;

/**
 * The episode's opening (SW-033): the cold open is a 3-5 second title flash (the episode's title, read aloud as its
 * words animate onto the screen, and nothing else), then a spoiler-free introduction of about 20 seconds (15-25 s):
 * the presenter's hello and tagline, what the video is about and why its stories belong together, never a story's
 * names, places, dates, figures, events or outcomes. Everything after it is unchanged.
 */
export const SAY_WHAT_OPENING = {
  coldOpen: { part: 'COLD_OPEN', seconds: { min: 3, max: 5 }, style: 'TITLE_FLASH' },
  intro: { part: 'INTRO', seconds: { min: 15, max: 25 } },
} as const satisfies Record<string, FormatPart>;

/**
 * A format with Say What?'s opening (SW-033) in place of its COLD_OPEN and INTRO parts; every other part as it is. The
 * seed gives it once, as a new guide version, to a channel whose versions never had a title flash.
 */
export function withSayWhatOpening(format: ChannelFormat): ChannelFormat {
  const part = (p: FormatPart): FormatPart =>
    p.part === 'COLD_OPEN' ? { part: 'COLD_OPEN', seconds: { ...SAY_WHAT_OPENING.coldOpen.seconds }, style: SAY_WHAT_OPENING.coldOpen.style } : p.part === 'INTRO' ? { part: 'INTRO', seconds: { ...SAY_WHAT_OPENING.intro.seconds } } : { ...p, ...(p.seconds ? { seconds: { ...p.seconds } } : {}) };
  return { ...format, parts: format.parts.map(part) };
}

// ── The era mix (SW-036) ─────────────────────────────────────────────────────

/**
 * The owner (2026-12-06): "we aren't only exclusively doing historic videos yanno like some of our stories can be
 * modern I fear that's a way the system has leaned to heavily for say what it's only taking old stories when it can be
 * a mixture of modern and old yanno or all one or the other".
 */
export const SAY_WHAT_ERA_DECISION = { decision: 'SW-036', date: '2026-12-06' } as const;

/**
 * Say What?'s era policy (SW-036, ERA-1, docs/design/ERA_MIX.md): mixed. An episode may be all modern, all historic or
 * a mix, as its theme decides; across the channel's ideas offered at once, about as many from the last 50 years (very
 * recent, well-documented stories included) as from before, no band holding more than 60% of them.
 */
export const SAY_WHAT_ERA = { mix: 'mixed', recentYears: 50, maxBandShare: 0.6 } as const satisfies EraPolicy;

/** A copy of the era policy a profile may hold (the constant is frozen). */
export const sayWhatEra = (): EraPolicy => ({ ...SAY_WHAT_ERA });

/**
 * The cast's costumes, props and generic figures take the story's own time and place, never "period" by default
 * (visual.periodCostume false: "what they wear for their time, place and station"); the approved look is unchanged.
 * Every Say What? guide version before SW-036 has it true (History & Economics' rule, inherited with the fold).
 */
export const SAY_WHAT_PERIOD_COSTUME = false;

// ── Honesty in words (SW-039) ────────────────────────────────────────────────

/** The owner (2026-12-05), of the "A later tale" tag on the second sample: "Okay so I don't like the a later tale in the top corner but it's getting so fucking close now". */
export const SAY_WHAT_LABELS_DECISION = { decision: 'SW-039', date: '2026-12-05' } as const;

/**
 * Say What?'s honesty labels (SW-039, LABEL-1): spoken. No "A later tale", "Reconstruction" or "Imagined" tag is drawn
 * on a story scene; the narration says it, and the storyboard's rules check the words over each such shot by code (a
 * shot whose words carry no hedge fails as it did without its label). A drawn document keeps its "Illustration" label.
 * Every guide version before SW-039 has no setting ('tag', the default): what is pinned to one keeps its tags.
 */
export const SAY_WHAT_HONESTY_LABELS: HonestyLabels = 'spoken';

// ── The caption look (SW-041, CAPS-1) ───────────────────────────────────────

/** The owner (2026-12-06): "refine subtitle sizing and positioning with a consistent safe area, ensuring they're clear and readable on mobile". */
export const SAY_WHAT_CAPTIONS_DECISION = { decision: 'SW-041', date: '2026-12-06' } as const;

/**
 * Say What?'s one caption look (SW-041): Montserrat ExtraBold (the brand's headline face), white with the words spoken
 * so far in the brand yellow, a thick near-black outline and a hard shadow (no box: the cut-out look reads on any
 * picture), at most two lines of about 17 characters, in one band for the whole video.
 *
 * Size: 0.086 of the frame's height (93 px at 1080p): its capitals are 0.060 of the frame's height, about 13 pt on a
 * phone held upright (a 16:9 video about 220 pt tall on a 390 pt screen), against the old subtitle's 44 px (about
 * 9 pt of type, its capitals about 6 pt). The band: x 0.25–0.75 (clear of the narrator's corner at his largest, x up
 * to 0.242, and well inside title-safe), the last line's baseline at 0.89 of the height (above the phone player's
 * controls and progress bar); two lines reach from 0.714 (the dots of i and j, a slash) to 0.925, below the faces in
 * the middle of the frame.
 */
export const SAY_WHAT_CAPTION_LOOK: CaptionLook = Object.freeze({
  font: 'Montserrat ExtraBold',
  size: 0.086,
  lineHeight: 1.12,
  outline: 0.09,
  shadow: 0.07,
  colours: Object.freeze({ text: '#FFFFFF', spoken: '#FFD700', outline: '#0B0B0E', shadow: '#0B0B0E' }),
  maxLines: 2,
  lineChars: 17,
  band: Object.freeze({ x0: 0.25, x1: 0.75, baseline: 0.89 }),
}) as CaptionLook;

/** A copy of the caption look a profile may hold (the constant is frozen). */
export const sayWhatCaptionLook = (): CaptionLook => ({ ...SAY_WHAT_CAPTION_LOOK, colours: { ...SAY_WHAT_CAPTION_LOOK.colours }, band: { ...SAY_WHAT_CAPTION_LOOK.band } });

// ── The profile ──────────────────────────────────────────────────────────────

/** The episode budget for five stories (SW-012); a pilot's is scaled by its story count (about $66 for three). */
export const SAY_WHAT_EPISODE_CAP_USD = 110;
/** The cap of one story's production (one project of the episode). */
export const SAY_WHAT_VIDEO_CAP_USD = 16;

/** What the seed fills in once it has made them: each brand file's media asset (by registry role) and the cartoon look's visual profile family. */
export interface SayWhatIds {
  assets?: ReadonlyMap<string, string>;
  visualProfileFamilyId?: string | null;
}

/**
 * The owner's decision on the drawing model and the look's pass mark (SW-050, MODEL-2; the owner's words of
 * 2026-12-07: "I feel like we almost certainly go to a better model ... and yeah the judge gate absolutely needs to
 * move up"): after the drawing model comparison (MODEL-1), where Seedream 5.5 passed all ten of story 1's pictures
 * (the model in use six), Say What?'s people, poses, props and places are drawn with Seedream 5.5, and a rendered
 * scene whose lowest look score is under 8 of 10 (6 before) is staged again.
 */
export const SAY_WHAT_MODEL_DECISION = { decision: 'SW-050', date: '2026-12-07', imageModel: 'bytedance:seedream@5.5', lookThreshold: 8 } as const;

/**
 * The owner's decision on the finished episode (SW-055; the owner's words of 2026-12-10: "4k scaling and telling
 * people to subscribe somewhere throughout the video generally in the first 30% I guess but not to early maybe after
 * the first story"): the episode's master is made at 3840×2160 (2160p), and the presenter asks the viewer to
 * subscribe once, in his own words, at the start of the first transition, straight after the first story (about a
 * quarter of the way into a four-story episode).
 */
export const SAY_WHAT_FINISH_DECISION = { decision: 'SW-055', date: '2026-12-10', subscribeAsk: 'after-first-story', resolution: '2160p' } as const;

/**
 * The profile (NewChannelProfile's input: every creative field stated), with the stored brand assets and the visual
 * profile family once the seed has made them; without them, every asset id and the family are null (the template).
 */
export function sayWhatProfile(ids: SayWhatIds = {}): ChannelProfileInput {
  return {
    identity: {
      descriptor: 'illustrated documentary entertainment channel of extraordinary true stories',
      tagline: 'That Actually Happened.',
      promise: 'Extraordinary stories and unexpected truths.',
      audience: 'English-speaking general audience, roughly 18–44, who watch long-form documentary entertainment; curious non-specialists who want to come away having learned something genuinely surprising.',
      language: 'en',
      personality: ['conversational', 'intelligent', 'curious', 'entertaining', 'clear', 'dramatically structured', 'occasionally cheeky', 'evidence-led'],
      presenter: { ...SAY_WHAT_PRESENTER, aliases: [...SAY_WHAT_PRESENTER.aliases] },
    },
    editorial: {
      subjects: ['history', 'science', 'business and economics', 'mysteries', 'strange human stories', 'geography', 'discoveries', 'disasters', 'extraordinary true events'],
      formats: [
        {
          key: 'ANTHOLOGY',
          label: 'Five-story anthology',
          totalMinutes: { min: 25, max: 36 },
          stories: { min: 5, max: 6, minutesEach: { min: 4, max: 7 } },
          parts: [
            // The opening (SW-033): a 3-5 s title flash, then a spoiler-free intro of about 20 s.
            { ...SAY_WHAT_OPENING.coldOpen, seconds: { ...SAY_WHAT_OPENING.coldOpen.seconds } },
            { ...SAY_WHAT_OPENING.intro, seconds: { ...SAY_WHAT_OPENING.intro.seconds } },
            { part: 'STORY', seconds: null },
            { part: 'TRANSITION', seconds: { min: 5, max: 15 } },
            { part: 'CONCLUSION', seconds: { min: 45, max: 90 } },
          ],
        },
      ],
      defaultFormat: 'ANTHOLOGY',
      commissioning: {
        criteria: [
          { key: 'curiosity', label: 'Curiosity and clickability', weight: 0.2, guidance: 'would a curious viewer click this story and need to know how it ends?' },
          { key: 'narrative-depth', label: 'Narrative depth', weight: 0.2, guidance: 'does it have a beginning, development, escalation and a payoff?' },
          { key: 'evidence', label: 'Evidence quality', weight: 0.2, guidance: 'can every central claim be supported from good sources?' },
          { key: 'visual-potential', label: 'Visual potential', weight: 0.15, guidance: 'can it be told in strong illustrated scenes?' },
          { key: 'originality', label: 'Originality', weight: 0.15, guidance: "is it fresh against the channel's stories and the obvious takes?" },
          { key: 'runtime', label: 'Runtime viability', weight: 0.1, guidance: 'does it sustain four honest minutes without padding?' },
        ],
        strongAt: 8.5,
        reviewAt: 7.5,
        hardFailures: [
          'The central claims cannot be supported',
          'The evidence is insufficient',
          'The runtime would need padding',
          'The title would need exaggeration',
          'It duplicates existing work without a meaningful new angle',
          'Rights or policy issues cannot be resolved',
        ],
        // Modern, historic or a mix, as the theme decides; the ideas offered spread across both (SW-036).
        era: sayWhatEra(),
      },
      researchFocusAreas: [
        'What actually happened, separated from later retellings',
        'The people involved and what they wanted',
        'The turning point: the "say what?" moment and what explains it',
        'What the records show, what experts argue, and what nobody knows',
        'Where each famous detail comes from and how reliable it is',
      ],
      researchLens: 'general',
    },
    narrative: { framing: 'illustrated true-story documentary', fictionDevices: 'forbidden' },
    voice: { requireExplicit: true, delivery: SAY_WHAT_DELIVERY },
    visual: {
      // The cut-out cartoon look (SW-021): flat colours in flat even light, no shading; time of day is a tint over the stage.
      ...SAY_WHAT_LOOK.visual,
      framing: 'illustrated true-story documentary',
      // The presenter is never cast into a story scene; he narrates each story from his corner (SW-024, SW-027).
      presence: 'presenter-only',
      narrator: { ...SAY_WHAT_NARRATOR, ...SAY_WHAT_NARRATOR_LIVING, modes: sayWhatNarratorModes() },
      // The story's own time and place, never "period" by default (SW-036).
      periodCostume: SAY_WHAT_PERIOD_COSTUME,
      visualProfileFamilyId: ids.visualProfileFamilyId ?? null,
      render: {
        name: 'Say What?',
        palette: { background: '#0B0B0E', surface: '#1a1a20', paper: '#FFFFFF', ink: '#0B0B0E', text: '#FFFFFF', muted: '#b8b8c0', accent: '#FFD700', highlight: '#E53935' },
        fonts: { display: '"Bebas Neue", sans-serif', body: 'Montserrat, sans-serif', caption: 'Montserrat, sans-serif' },
        grain: 0.1,
        vignette: 0.2,
      },
      // Burned in on the owner's choice; the caption files beside the video are made as well (KNOWN_ISSUES KI-56).
      burnInCaptions: true,
      // One caption look for films, the sample and the episode's burn over its whole cut (SW-041).
      captionLook: sayWhatCaptionLook(),
      // People in every shot, no floating words, props on the floor or a table (SW-031).
      staging: { ...SAY_WHAT_STAGING },
      // No honesty tag on a story scene: the narration says it is a later tale, uncertain or imagined (SW-039).
      honestyLabels: SAY_WHAT_HONESTY_LABELS,
    },
    brand: {
      colors: [
        { token: 'primary-yellow', hex: '#FFD700' },
        { token: 'white', hex: '#FFFFFF' },
        { token: 'near-black', hex: '#0B0B0E' },
        { token: 'accent-red', hex: '#E53935' },
        // The mascot's own cel shades (approved with the brand set, SW-013): the vector master's, never the story cast's.
        { token: 'yellow-cel-shade', hex: '#F2AE00' },
        { token: 'white-cel-shade', hex: '#D4DEE8' },
      ],
      fonts: [
        { role: 'titles', family: 'Bebas Neue', weights: [400], licence: FONT_LICENCE, assetKey: FONT_KEYS.bebas },
        { role: 'headlines', family: 'Montserrat', weights: [800], licence: FONT_LICENCE, assetKey: FONT_KEYS.montserrat },
        { role: 'support', family: 'Montserrat', weights: [400, 500], licence: FONT_LICENCE, assetKey: FONT_KEYS.montserrat },
      ],
      assets: SAY_WHAT_BRAND_FILES.map((f) => ({
        role: f.profileRole,
        key: brandAssetKey(f.role),
        assetId: ids.assets?.get(f.role) ?? null,
        version: SAY_WHAT_BRAND_SET.version,
        licence: f.licenceFile ? `${f.licence} (${f.licenceFile})` : f.licence,
        source: `${f.path} (Say What? brand set v${SAY_WHAT_BRAND_SET.version}, ${f.approvedBy ? `approved ${f.approvedBy.date}, ${f.approvedBy.decision}` : "awaiting the owner's approval"})`,
      })),
    },
    thumbnail: {
      // The owner's own drafts first (SW-035): the banner over the painted scene, the big reaction, then the subject.
      layouts: [...SAY_WHAT_THUMBNAIL_LAYOUTS],
      background: '#0B0B0E',
      textFill: '#FFD700',
      textStroke: '#0B0B0E',
      accent: '#E53935',
      fontFamily: '"Bebas Neue", sans-serif',
      maxWords: 4,
      mascot: 'optional',
    },
    // The drawing model and the look's pass mark the owner decided (SW-050).
    production: { videoCapUsd: SAY_WHAT_VIDEO_CAP_USD, animationCapUsd: null, imageModel: SAY_WHAT_MODEL_DECISION.imageModel, lookThreshold: SAY_WHAT_MODEL_DECISION.lookThreshold, episodeCapUsd: SAY_WHAT_EPISODE_CAP_USD },
    // The finished episode the owner decided (SW-055): a 2160p master, and one ask to subscribe after the first story.
    publishing: {
      categoryId: '27',
      defaultPrivacy: 'private',
      madeForKids: false,
      disclosureLine: 'Illustrated and animated with AI-assisted tools; every story is researched from the sources above.',
      honestTitles: true,
      subscribeAsk: SAY_WHAT_FINISH_DECISION.subscribeAsk,
      resolution: SAY_WHAT_FINISH_DECISION.resolution,
    },
    // Subtle sound effects in every story's mix (SW-030).
    sfx: sayWhatSfx(),
  };
}

function deepFreeze<T extends object>(o: T): T {
  for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v);
  return Object.freeze(o);
}

/** The profile as the bible writes it, before the seed has stored anything (every asset id and the visual family null). */
export const SAY_WHAT_PROFILE: ChannelProfileInput = deepFreeze(sayWhatProfile());

// ── The guide ────────────────────────────────────────────────────────────────

/**
 * The cut-out cartoon look (§7, `say-what/cartoon`; the owner's decision of 2026-12-04, SW-021): the cartoon look's own
 * wording, word for word (CARTOON_STYLE_PACK: the hand the approved anchor drawings are in), and its banned looks with
 * the channel's own. Its anchors are the cartoon look's approved drawings, set by the seed once they are stored.
 */
export const SAY_WHAT_STYLE_PACK: ChannelStylePack = {
  name: 'Say What? cartoon',
  promptFragment: CARTOON_STYLE_PACK.promptFragment,
  bannedLooks: [...CARTOON_STYLE_PACK.bannedLooks, 'photorealistic background', 'photograph', 'cartoon character pasted on a photo'],
  anchors: { character: null, set: null },
  modernAnchors: { character: null, set: null },
};

/**
 * The pacing of the cartoon look: no words on the picture (SW-031, the owner: "the floating words"). The captions carry
 * the narration. The look's first version (SW-021) drew short pops ("?", "!!", a date, "THE LEGEND SAYS…"); a guide
 * version of SW-021 through SW-030 keeps them for whatever is pinned to it.
 */
export const SAY_WHAT_PACING: PacingRules = { ...DEFAULT_PACING_RULES, onScreenText: 'none' };

/**
 * The look the seed first gave the channel (its guide version 1 before SW-021): the realistic "graphic novel" look
 * that failed the live look test. Kept only so the seed can tell a channel that still has it (and give it the cartoon
 * look, once, as a new version) from one whose look a person changed.
 */
export const SAY_WHAT_FIRST_LOOK = {
  visual: { medium: 'fully illustrated graphic-novel documentary', lighting: 'dramatic', shading: 'cel' },
  stylePack: {
    name: 'Say What? illustrated',
    promptFragment:
      'premium illustrated documentary, graphic-novel-inspired cartoon environments, fully illustrated people, places and objects, bold controlled black outlines, rich cel shading, dramatic lighting and perspective, depth and atmosphere, cinematic colour, one consistent illustrated language',
  },
  visualPreset: 'illustrated-documentary',
  onScreenText: 'none',
} as const;

/**
 * The tones a story's scenes may ask the score for. Novelty is no longer banned (SW-045): the Emporium's originals
 * (tagged playful and novelty) play under the playful moments; before it only the classical pieces could (§1: never
 * to mock).
 */
const SAY_WHAT_TONES: MusicTone[] = ['curious', 'wonder', 'dramatic', 'tense', 'serious', 'melancholy', 'playful', 'uplifting'];

/** The owner's decision on the music (SW-045). */
export const SAY_WHAT_MUSIC_DECISION = { decision: 'SW-045', date: '2026-12-07' } as const;


/**
 * Say What?'s music (SW-045, MUSIC-2; the owner's words of 2026-12-07: "the lud and schlatt music is all copyright
 * free ... the video didn't really have adequate sound effects or music either"): the whole of Lud and Schlatt's
 * Musical Emporium, its originals with its classical pieces, under the whole story (wall to wall), one track held
 * through each section of it, its levels as heard: never closer than 18 dB under the voice while he talks and 8 dB
 * in his pauses, so a section's bed is heard about 22 dB under him while he talks and 14 dB in his pauses. Before,
 * the bed was set 24 dB under the voice and the voice's duck then took it roughly 10 dB further down wherever he
 * talked: too quiet to hear on a phone. The spot effects (20 dB under the voice) stand just over the bed and the
 * ambience (26 dB) sits under it.
 */
export const SAY_WHAT_MUSIC = Object.freeze({
  allowedTones: Object.freeze([...SAY_WHAT_TONES]),
  bannedTones: Object.freeze([] as MusicTone[]),
  underSpeechDbBelowVoice: 18,
  betweenSpeechDbBelowVoice: 8,
  wallToWall: true,
  holdPerSection: true,
  levelsAsHeard: true,
});

/** A fresh copy of SAY_WHAT_MUSIC, for a guide's content. */
export const sayWhatMusic = (): MusicToneProfile => ({ ...SAY_WHAT_MUSIC, allowedTones: [...SAY_WHAT_MUSIC.allowedTones], bannedTones: [...SAY_WHAT_MUSIC.bannedTones] });

/** The guide version the channel is created with (its version 1): the cartoon look, the curiosity documentary style and the profile. */
export function sayWhatGuide(profile: ChannelProfileInput = SAY_WHAT_PROFILE): CreateChannelInput['guide'] {
  return {
    visualStyle: SAY_WHAT_STYLE_PACK,
    captionStyle: DEFAULT_CAPTION_STYLE,
    musicTone: sayWhatMusic(),
    pacing: SAY_WHAT_PACING,
    scriptStyle: 'CURIOSITY_DOCUMENTARY',
    rules: [],
    profile,
  };
}
