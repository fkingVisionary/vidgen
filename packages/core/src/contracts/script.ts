import { z } from 'zod';
import {
  CLAIM_VERDICTS,
  DELIVERY_EMOTIONS,
  DELIVERY_ENERGIES,
  DELIVERY_PACES,
  EMPHASIS_LEVELS,
  PAUSE_LENGTHS,
  PAUSE_REASONS,
  PRESENTATIONS,
  PRONUNCIATION_CONFIDENCES,
  SCRIPT_BLOCK_CLASSES,
  SCRIPT_CHANGE_STATUSES,
  SCRIPT_CHANGE_TYPES,
  SCRIPT_ORIGINS,
  SCRIPT_REVIEWERS,
  SCRIPT_SCORES,
  SPEECH_KINDS,
  VISUAL_INTENTS,
  VISUAL_PRIORITIES,
} from '../enums.ts';
import { ChannelGuideRef } from './channel-profile.ts';
import { SegmentKey } from './episode.ts';
import { PRESENTER_EXPRESSIONS, PRESENTER_POSES } from './render-spec.ts';
import { NarrationRecord } from './writing.ts';

/**
 * Script Engine 1.0 — the structured, provider-neutral script. A script
 * version (scripts row) has one section per architecture sequence (scenes),
 * the spoken words of each section per language (scene_narrations), and the
 * narration blocks of those words (script_blocks), each traced to the
 * architecture beats it realises and the approved claims it rests on. The
 * shapes below are what code validates when reading or writing them.
 */

const ClaimKeys = z.array(z.string());

/** A pause before or after a block, and why it is there. */
export const ScriptPause = z.object({ length: z.enum(PAUSE_LENGTHS), reason: z.enum(PAUSE_REASONS).nullable() });
export type ScriptPause = z.infer<typeof ScriptPause>;
export const NO_PAUSE: ScriptPause = { length: 'NONE', reason: null };

/** Stress on a word or phrase: `text` is an exact part of the block's text. */
export const ScriptEmphasis = z.object({ text: z.string().min(1), level: z.enum(EMPHASIS_LEVELS) });
export type ScriptEmphasis = z.infer<typeof ScriptEmphasis>;

/** How a block is performed. Provider-neutral: a voice adapter translates it. */
export const ScriptDelivery = z.object({
  pace: z.enum(DELIVERY_PACES),
  energy: z.enum(DELIVERY_ENERGIES),
  emotion: z.enum(DELIVERY_EMOTIONS),
  emphasis: z.array(ScriptEmphasis),
  pauseBefore: ScriptPause,
  pauseAfter: ScriptPause,
});
export type ScriptDelivery = z.infer<typeof ScriptDelivery>;
export const DEFAULT_DELIVERY: ScriptDelivery = { pace: 'NORMAL', energy: 'MEDIUM', emotion: 'NEUTRAL', emphasis: [], pauseBefore: NO_PAUSE, pauseAfter: NO_PAUSE };

/** How an anthology episode's presenter looks while a frame block is spoken: one of the presenter template's expressions and poses. */
export const ScriptPresenter = z.object({ expression: z.enum(PRESENTER_EXPRESSIONS), pose: z.enum(PRESENTER_POSES) });
export type ScriptPresenter = z.infer<typeof ScriptPresenter>;

/** The handoff to the future storyboard: what the viewer should see while hearing the block. */
export const ScriptVisual = z.object({
  intent: z.enum(VISUAL_INTENTS),
  /** Historical details that must appear, with the claims that ground them. */
  mustShow: z.array(z.object({ detail: z.string(), claimKeys: ClaimKeys })),
  mustAvoid: z.array(z.string()),
  priority: z.enum(VISUAL_PRIORITIES),
  /** A fictional device is in the block: never show it as a historical record. */
  fictional: z.boolean(),
  note: z.string(),
  /** An episode frame block only (the presenter on screen): the presenter's expression and pose. Absent on every film and story block. */
  presenter: ScriptPresenter.optional(),
});
export type ScriptVisual = z.infer<typeof ScriptVisual>;

/** How a block must present a claim that is not ESTABLISHED (the architecture's instruction for it). */
export const BlockPresentation = z.object({
  claimKey: z.string(),
  verdict: z.enum(CLAIM_VERDICTS),
  presentation: z.enum(PRESENTATIONS),
  instruction: z.string(),
});
export type BlockPresentation = z.infer<typeof BlockPresentation>;

/** One unit of narration: a few spoken sentences with one information class, its evidence, delivery and visual intent. */
export const ScriptBlockContent = z.object({
  /** "<sequence>.<n>", stable within a version. */
  key: z.string(),
  text: z.string(),
  infoClass: z.enum(SCRIPT_BLOCK_CLASSES),
  /** Architecture beats the block realises ("3.2"). */
  beatIds: z.array(z.string()),
  claimKeys: ClaimKeys,
  /** Cast id of the speaker; null = the narrator. */
  speakerId: z.string().nullable(),
  /** RECORDED_QUOTE or INVENTED when a cast member speaks; null for narration. */
  speechKind: z.enum(SPEECH_KINDS).nullable(),
  /** A fictional device (the viewer's POV, a composite, an invented line) is in the block. */
  fictionalDevice: z.boolean(),
  delivery: ScriptDelivery,
  visual: ScriptVisual,
  presentation: z.array(BlockPresentation),
  wordCount: z.number().int().min(0),
  estimatedDurationSec: z.number().min(0),
});
export type ScriptBlockContent = z.infer<typeof ScriptBlockContent>;

/** The planner's intent for one section (scenes.content). */
export const ScriptSectionPlan = z.object({
  purpose: z.string(),
  /** How the section is told: where narration leads and where it steps back. */
  approach: z.string(),
  /** What the pictures can carry instead of words. */
  showNotSay: z.array(z.string()),
  /** The exposition the viewer cannot do without. */
  exposition: z.array(z.string()),
  tension: z.string(),
  reveal: z.string(),
  /** Narration should be sparse here. */
  sparse: z.boolean(),
  targetSec: z.number().min(0),
});
export type ScriptSectionPlan = z.infer<typeof ScriptSectionPlan>;

/** A pronunciation note for a name or term. Anything not HIGH confidence (or not confirmed by the editor) needs review. */
export const Pronunciation = z.object({
  term: z.string().min(1),
  /** A plain-English respelling ("YOHST van KOYK"). */
  respelling: z.string(),
  ipa: z.string().nullable(),
  /** Language the term comes from ("Dutch"), if known. */
  language: z.string().nullable(),
  confidence: z.enum(PRONUNCIATION_CONFIDENCES),
  note: z.string(),
  needsReview: z.boolean(),
  source: z.enum(['MODEL', 'EDITOR']),
});
export type Pronunciation = z.infer<typeof Pronunciation>;

export const ScriptScoreEntry = z.object({ score: z.number().min(0).max(10), why: z.string() });
export type ScriptScoreEntry = z.infer<typeof ScriptScoreEntry>;

/** A problem a reviewer (script editor or fact checker) found, and what became of it. */
export const ScriptIssue = z.object({
  /** Block key ("3.4"), "S3" for a section, or null for the script as a whole. */
  ref: z.string().nullable(),
  severity: z.enum(['CRITICAL', 'MAJOR', 'MINOR']),
  kind: z.string(),
  note: z.string(),
  /** Fixed by the reviewer's own edit (kept), or left for the editor. */
  resolution: z.string(),
  /**
   * The block's narration as the fact checker judged it (absent on issues recorded before it was kept, and on issues
   * without a block). An open critical issue is settled by changing this text, never by a delivery or visual edit,
   * and the changed block must then be fact-checked again.
   */
  checkedText: z.string().optional(),
  /**
   * An open critical issue a version carries from the version before it (its `carriedFactIssues`): the version whose
   * fact check found it. Absent on a version's own issues.
   */
  carriedFrom: z.number().int().min(1).optional(),
});
export type ScriptIssue = z.infer<typeof ScriptIssue>;

/** What a version changed and why, in the writer's words. */
export const ScriptChangeLog = z.object({
  summary: z.string(),
  changes: z.array(z.object({ section: z.number().int().nullable(), what: z.string(), why: z.string() })),
  /** A narrative refinement: the strongest lines it kept word for word. */
  kept: z.array(z.string()).optional(),
});
export type ScriptChangeLog = z.infer<typeof ScriptChangeLog>;

/** How a script version came about. */
export const ScriptProvenance = z.object({
  origin: z.enum(SCRIPT_ORIGINS),
  /** The version it was made from (kept unchanged). */
  baseVersion: z.number().int().nullable(),
  baseId: z.string().nullable(),
  /** Sections written in this version; the others were copied from the base unchanged. */
  sections: z.array(z.number().int()),
  /** The editor's brief for this version. */
  brief: z.string().nullable(),
  requestedBy: z.string().nullable(),
  changeLog: ScriptChangeLog.nullable(),
  /** The channel guide version the text was written under (null: the project had no channel; absent on versions made before projects were pinned). */
  guide: ChannelGuideRef.nullable().optional(),
});
export type ScriptProvenance = z.infer<typeof ScriptProvenance>;

/** The script editor's answer to one question of the refinement checklist, judged against the version refined. */
export const ScriptAssessmentItem = z.object({
  question: z.string(),
  answer: z.enum(['YES', 'PARTLY', 'NO']),
  comparedToPrevious: z.enum(['BETTER', 'SAME', 'WORSE']),
  note: z.string(),
});
export type ScriptAssessmentItem = z.infer<typeof ScriptAssessmentItem>;

/**
 * One change a reviewer proposed during a run — the script editor, the fact
 * checker, or the performance pass — and what became of it. Each change is
 * judged on its own: tried on a copy of the script, kept if it breaks no
 * invariant (evidence, classes, claim links, fiction and real-person
 * boundaries, quotations, uncertainty, the architecture, the runtime
 * maximum), rejected with the reason if it does, skipped if it cannot apply.
 */
export const ScriptReviewChange = z.object({
  /** "E3": the script editor's third change; "F1": the fact checker's first; "P2": a performance mark. */
  id: z.string(),
  reviewer: z.enum(SCRIPT_REVIEWERS),
  type: z.enum(SCRIPT_CHANGE_TYPES),
  /** The section it is in, when there is one. */
  section: z.number().int().nullable(),
  /** The block as the reviewer saw it ("3.4"; for an insertion, the block it follows). */
  ref: z.string().nullable(),
  /** Where the block is in the saved version (null when it was removed, or the change was not kept). */
  savedRef: z.string().nullable(),
  originalText: z.string().nullable(),
  proposedText: z.string().nullable(),
  /** The reviewer's reason, in its words. */
  reason: z.string(),
  status: z.enum(SCRIPT_CHANGE_STATUSES),
  /** The rules it touched: findings it resolved, or the ones that rejected it. */
  rulesImpacted: z.array(z.string()),
  /** Why it was rejected or skipped; null when kept. */
  rejectionReason: z.string().nullable(),
});
export type ScriptReviewChange = z.infer<typeof ScriptReviewChange>;

/**
 * A title-flash episode's opening as its frame script records it (SW-033): the title the cold open reads, and each
 * story's specifics the INTRO may not say (lower-case name tokens, the figures as numbers, the calendar dates as keys
 * such as "3 may" or "may 1637").
 */
export const EpisodeOpeningMeta = z.object({
  style: z.literal('TITLE_FLASH'),
  title: z.string().min(1).max(100),
  specifics: z.array(z.object({ story: SegmentKey, names: z.array(z.string()), figures: z.array(z.number()), dates: z.array(z.string()) })),
});
export type EpisodeOpeningMeta = z.infer<typeof EpisodeOpeningMeta>;

/**
 * Script.content.episode: what an anthology episode's frame script (the cold open, the introduction, the transitions and
 * the conclusion the presenter speaks) was written for. Each part is one section, numbered in playback order (COLD_OPEN
 * 1, INTRO 2, T1 3, …, CONCLUSION last), so revision, the Judge's send-back and the digest address parts by number. It
 * also records what the version was checked against (each part's word budget; each story's cited and payoff claims), so
 * the frame's code checks can be run again from the version alone.
 */
export const EpisodeScriptMeta = z.object({
  episodeId: z.string(),
  orderVersion: z.number().int().min(1),
  /**
   * The parts in playback order: section number, segment key, the word budget the part was written to, the number of
   * words its writer was asked for (KI-999, so a rewrite is not sent after another one; absent: saved before it was
   * kept), and the stories that play after it (whose payoff claims it never cites).
   */
  parts: z.array(
    z.object({
      seq: z.number().int().min(1),
      key: SegmentKey,
      words: z.object({ min: z.number().int().min(0), max: z.number().int().min(0), target: z.number().int().min(0) }),
      aim: z.number().int().min(0).optional(),
      ahead: z.array(SegmentKey),
    }),
  ),
  /**
   * The stories the frame bridges, in playback order (key S1…): the approved script version and the narration it was
   * written against, the claims that script cites, and its payoff claims (cited in the last 20% of the measured
   * narration: never in a part that plays before the story). Claim keys are the story's own ("C014"); the frame's blocks cite them
   * prefixed with the story key ("S2:C014").
   */
  stories: z.array(
    z.object({
      key: SegmentKey,
      projectId: z.string(),
      scriptId: z.string(),
      scriptVersion: z.number().int().min(1),
      voiceAssemblyId: z.string().nullable(),
      cited: z.array(z.string()),
      payoff: z.array(z.string()),
      /**
       * The claims its first two blocks cite (KI-979): one that is a payoff claim as well may be cited by the
       * transition straight into the story, and by no earlier part. Absent (saved before it was kept): none may.
       */
      openers: z.array(z.string()).optional(),
    }),
  ),
  /**
   * What the presenter may say without citing a claim: the channel's name and tagline, the presenter's names, the
   * episode's theme and logline, and the stories' titles (with the number of stories, the frame's own words).
   */
  ownWords: z.array(z.string()),
  /**
   * The parts (section numbers) no fact check that answered has covered (fail closed): a version's fact check covers
   * the parts it rewrote and those its base left unchecked, and when it does not answer they stay unchecked. Approval
   * waits until a fact check of a later version (a revision, or a fact check alone) covers them. Absent or empty:
   * every part was checked.
   */
  unchecked: z.array(z.number().int().min(1)).optional(),
  /**
   * The opening of an episode whose format's COLD_OPEN is a title flash (SW-033): the title the cold open reads aloud
   * (its one block's words, written by code), and what each story's script names (its people and places, its dates,
   * its figures), which the INTRO never says, so the intro spoiler check runs again from the version alone. Absent:
   * a teaser cold open (TEASER), checked as before.
   */
  opening: EpisodeOpeningMeta.optional(),
  /**
   * The part that asks the viewer to subscribe, once (SW-055: the transition after the first story, where the channel
   * asks), so the ask's check runs again from the version alone. Absent: the episode asks nothing, and nothing is
   * checked (every version written before it).
   */
  subscribeAsk: z.object({ key: SegmentKey }).optional(),
  /**
   * The channel's tagline as the presenter says it in the introduction and the sign-off (KI-999), so that check runs
   * again from the version alone. Absent: the channel has none, or the version was saved before it was kept; nothing
   * is checked.
   */
  tagline: z.string().optional(),
});
export type EpisodeScriptMeta = z.infer<typeof EpisodeScriptMeta>;

/** Script.content: everything about a version that is not a section or a block. */
export const ScriptContent = z.object({
  engineVersion: z.literal(1),
  /** The approved architecture the script tells; null for an episode's frame script, which tells none (see `episode`). */
  architecture: z.object({ id: z.string(), version: z.number().int() }).nullable(),
  narrator: z.object({ persona: z.string(), tone: z.string(), approach: z.string() }),
  /** The architecture's central question, and the blocks that pose and answer it. */
  centralQuestion: z.object({ text: z.string(), posedIn: z.string().nullable(), answeredIn: z.string().nullable() }),
  pronunciations: z.array(Pronunciation),
  performanceNotes: z.array(z.string()),
  /** The script editor's verdict (craft), recorded; it never fails the gate. */
  editor: z
    .object({
      verdict: z.string(),
      scores: z.partialRecord(z.enum(SCRIPT_SCORES), ScriptScoreEntry),
      issues: z.array(ScriptIssue),
      /** A narrative refinement: the refinement checklist, answered against the version refined. */
      assessment: z.array(ScriptAssessmentItem).optional(),
    })
    .nullable(),
  /** The fact checker's issues (evidence). */
  factCheck: z.object({ verdict: z.string(), issues: z.array(ScriptIssue) }).nullable(),
  /**
   * KI-997: a short mark of the words the fact checker read, by block key ("2.3"), so that the page can say which words
   * were changed by hand after it. Kept outside `factCheck`: it is nothing the checker said. Absent on older versions.
   */
  factCheckedWords: z.record(z.string(), z.string()).optional(),
  /**
   * Open critical fact issues of the version this one was made from that still stand in it (each with `carriedFrom`,
   * in this version's numbering): its words are unchanged, or they changed and this run did not fact-check them. A
   * later fact check does not settle one by not finding it again; only a change to the narration, then a fact check,
   * does. Absent on versions made before issues were carried, and on a first draft.
   */
  carriedFactIssues: z.array(ScriptIssue).optional(),
  provenance: ScriptProvenance,
  /** Every change the reviewers proposed in the run that made this version, and what became of each (versions before granular review have none). */
  reviewChanges: z.array(ScriptReviewChange).optional(),
  /** Writing Engine 2: the Human Narration Pass of the run that made this version — corpus examples used, diagnostics before and after, money context, names, lineage (versions before it have none). */
  narration: NarrationRecord.optional(),
  /** An anthology episode's frame script: the episode and running order it was written for. Absent on every other script. */
  episode: EpisodeScriptMeta.optional(),
});
export type ScriptContent = z.infer<typeof ScriptContent>;

// ---------------------------------------------------------------------------
// Voice rendering (provider-neutral plan; no audio is generated here)
// ---------------------------------------------------------------------------

/** One request a voice adapter would send: a run of blocks of one section with one pace. */
export const VoiceSegment = z.object({
  sectionKey: z.string(),
  blockKeys: z.array(z.string()),
  /** The text as the provider receives it (with the provider's pause markup). */
  text: z.string(),
  /** Provider speed multiplier for this segment. */
  speed: z.number(),
  characters: z.number().int(),
  previousText: z.string().nullable(),
  nextText: z.string().nullable(),
});
export type VoiceSegment = z.infer<typeof VoiceSegment>;

export const VoiceRenderPlan = z.object({
  /** Adapter that produced the plan ("elevenlabs"). */
  provider: z.string(),
  segments: z.array(VoiceSegment),
  /** Pronunciation rules the provider would apply (confirmed notes only). */
  dictionary: z.array(z.object({ term: z.string(), alias: z.string().nullable(), ipa: z.string().nullable() })),
  /** Metadata the adapter cannot express for this provider (kept for later adapters). */
  unsupported: z.array(z.string()),
  /** Pronunciations still to be confirmed by the editor (not sent). */
  pendingPronunciations: z.array(z.string()),
  characters: z.number().int(),
  notes: z.array(z.string()),
});
export type VoiceRenderPlan = z.infer<typeof VoiceRenderPlan>;
