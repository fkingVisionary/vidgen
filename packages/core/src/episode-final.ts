import type { EpisodeStatus } from './enums.ts';
import type { EpisodeCost } from './journey.ts';

/**
 * Watch and approve (V5): what an episode's page shows at Gate 2 (GET /api/episodes/:id/final), what went out (Making's
 * Out tab, GET /api/episodes/out), and the Director's wait sentence on the episode's reads. Views only: the decision
 * itself is EpisodeFinalDecisionInput (contracts/episode.ts), taken by EpisodeService.decideFinal.
 *
 * Every word the owner reads here is in EPISODE_FINAL_WORDS (one table: the API's sentences and the page's labels).
 */

export type EpisodePrivacy = 'public' | 'unlisted' | 'private';

/**
 * The Director's newest wait sentence for an episode (its newest EPISODE_DIRECTOR_WAITING event), in the owner's words.
 * Present only while the episode is not held and its status is still the one the sentence was written for.
 */
export interface EpisodeWaitingView {
  /** In plain words, with "nothing has moved for N min" when nothing is in progress. */
  sentence: string;
  /** The Director's own sentence, for the "Details" fold. */
  why: string;
  /** Nothing is in progress (the Director is counting its looks). */
  idle: boolean;
  /** How long nothing has moved, in whole minutes (null: something is in progress). */
  idleMinutes: number | null;
  /** Since when it waits for this (with nothing moving: since the first idle look). */
  since: string;
  /** When the Director last kept it. */
  at: string;
}

export interface EpisodeFinalCutView {
  id: string;
  version: number;
  /**
   * What the page plays, as /api/media/<id> (ranged: the phone player seeks in it): the master, or its copy to watch
   * when the master is 2160p (KI-751).
   */
  videoUrl: string | null;
  /** The page plays the 2160p master's lighter copy (KI-751): approving still uploads the master. */
  watchCopy?: boolean;
  /** The WebVTT captions, as /api/media/<id>, or null. */
  captionsUrl: string | null;
  durationMs: number | null;
  /** Cold open, introduction, each story under its title, conclusion (a transition folds into the story after it). */
  chapters: { startMs: number; title: string; segmentKey: string }[];
  /** This is not the cut waiting at Gate 2 any more (a newer one is being made, or it was sent back). */
  stale: boolean;
}

/** The Judge's word on the finished episode (its EPISODE_FINAL judgement), in one line. */
export interface EpisodeFinalJudgeView {
  verdict: 'PASS' | 'SEND_BACK' | 'ESCALATE' | 'REJECT';
  /** PASS. */
  ready: boolean;
  /** "The Judge: ready. <its summary>" */
  line: string;
  score: number | null;
}

/** The episode's final check (its QA report), in one line. */
export interface EpisodeFinalQaView {
  passed: boolean;
  line: string;
}

export interface EpisodeFinalPackageView {
  id: string;
  /** The titles that passed the pays-off check (up to three), the proposed one first. */
  titles: string[];
  proposedTitle: string | null;
  /** The thumbnails whose words passed the check (up to three), the proposed one first. */
  thumbnails: { layout: string; url: string; text: string }[];
  /** The proposed thumbnail's layout (null: none was drawn, it goes out without a custom one). */
  proposedThumbnail: string | null;
  description: string;
}

/** What the approval will really send to YouTube. */
export interface EpisodeFinalPrivacyView {
  privacy: EpisodePrivacy;
  /** When it goes public (null: as soon as the upload ends, as its privacy says). */
  publishAt: string | null;
  /** The pilot: private at once, no public date, whatever the card sends (SW-028). The owner cannot change it here. */
  fixed: boolean;
  /** Why it is fixed, in plain words (the pilot's note), else null. */
  note: string | null;
  /** "Private: only you see it", "Public on <date>". */
  sentence: string;
}

export interface EpisodeFinalAccountView {
  /** The server can publish (its YouTube client is set up). */
  configured: boolean;
  connected: boolean;
  /** The YouTube channel's name, when known. */
  name: string | null;
  /** The account may upload videos over 15 minutes (an episode always runs longer). */
  longUploads: boolean;
  /** Where Connect goes (the OAuth start). */
  connectHref: string;
}

export const EPISODE_PUBLICATION_STATUSES = ['SCHEDULED', 'UPLOADING', 'WAITING', 'PUBLISHED', 'FAILED'] as const;
export type EpisodePublicationStatus = (typeof EPISODE_PUBLICATION_STATUSES)[number];

/** The cut's newest publication: its upload, and what it went out as. */
export interface EpisodeFinalPublicationView {
  id: string;
  status: EpisodePublicationStatus;
  /** In plain words: "Uploading to YouTube…", "Out on YouTube, private", "The upload failed: …". */
  sentence: string;
  title: string;
  privacy: EpisodePrivacy;
  publishAt: string | null;
  url: string | null;
  uploadedAt: string | null;
  /**
   * For "Details": when it failed, the failure in plain words (uploadFailureDetails: the platform's or the Publisher's
   * text stays in the record and the logs, KI-383); when it waits, their words; else null.
   */
  error: string | null;
}

/** One place the owner can say is wrong ("Not this one"): what decideFinal's REJECT targets. */
export interface EpisodeSendBackPlace {
  /** Stable within the view: PACKAGE, EPISODE, OPENING, LINKS, ENDING or a story's segment key. */
  key: string;
  label: string;
  /** decideFinal's `target`. */
  target: string[];
  /** A segment target: the owner says whether it is what is said or what is shown (decideFinal's `kind`). */
  segment: boolean;
}

/**
 * GET /api/episodes/:id/final: everything Watch and approve shows and sends, read at once. `canApprove` false says why
 * in the owner's words (`cannotApprove`); watching and "Not this one" do not depend on it.
 */
export interface EpisodeFinalView {
  episodeId: string;
  status: EpisodeStatus;
  title: string;
  channel: { id: string; slug: string; name: string; status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED' };
  /** The channel's first episode to be published (SW-028: it goes out private, at once, no public date). */
  pilot: boolean;
  /** The cut on the page: the newest one with a video (null: none yet). */
  cut: EpisodeFinalCutView | null;
  judge: EpisodeFinalJudgeView | null;
  qa: EpisodeFinalQaView | null;
  package: EpisodeFinalPackageView | null;
  /** The proposed public date as of now (null: no package yet). */
  proposedPublishAt: string | null;
  privacy: EpisodeFinalPrivacyView;
  account: EpisodeFinalAccountView;
  canApprove: boolean;
  cannotApprove: string | null;
  /** "Not this one" works on the cut waiting at Gate 2 (also after its upload failed; not while it uploads: KI-332). */
  canSendBack: boolean;
  cost: EpisodeCost;
  publication: EpisodeFinalPublicationView | null;
  sendBack: { places: EpisodeSendBackPlace[]; kinds: { kind: 'words' | 'visual'; label: string }[] };
}

/** One episode on Making's Out tab: going out next (approved, or published with a public date ahead) or out. */
export interface EpisodeOutView {
  episodeId: string;
  href: string;
  channel: { id: string; slug: string; name: string };
  pilot: boolean;
  /** The title it went out (or goes out) under. */
  title: string;
  thumbnailUrl: string | null;
  durationMs: number | null;
  status: EpisodePublicationStatus;
  privacy: EpisodePrivacy;
  /** When it goes (went) public, else null. */
  publishAt: string | null;
  uploadedAt: string | null;
  url: string | null;
  /** "18 min · private on YouTube". */
  line: string;
  cost: EpisodeCost;
}

/** GET /api/episodes/out. */
export interface EpisodesOutView {
  /** Approved and not yet out, or out with a public date still ahead: soonest first. */
  next: EpisodeOutView[];
  /** Out: newest first. */
  out: EpisodeOutView[];
}

/** The owner's words for Watch and approve and the Out tab. */
export const EPISODE_FINAL_WORDS = {
  /** Under the player when it plays the 2160p master's copy to watch (KI-751). */
  watchCopy: 'You are watching a lighter copy made for your phone. YouTube gets the full 4K video.',
  cannot: {
    notYet: 'It is not finished yet: it comes here once the Judge has watched it',
    approved: 'You approved it: it is being uploaded to YouTube',
    published: 'It is out already',
    closed: 'This episode is closed',
    held: 'The episode is on hold: answer it on this page first',
    noCut: 'There is no finished video to approve yet',
    stale: 'That cut is no longer the one waiting for you: a newer one is being made',
    sentBack: 'You sent it back to be fixed: the next cut comes here when it is ready',
    noJudge: 'The Judge has not watched it yet',
    noPackage: 'The title and thumbnail are not ready yet',
    noTitle: 'No title passed its check: send the title and thumbnail back with "Not this one"',
    noThumbnail: 'No thumbnail passed its check: send the title and thumbnail back with "Not this one"',
    noFile: 'The video file has no size or checksum on record: it must be put together again',
    notConfigured: 'Publishing to YouTube is not set up on this server yet',
    notConnected: 'Connect YouTube first',
    longUploads: 'Your YouTube account cannot take videos over 15 minutes yet: verify it by phone in YouTube Studio',
    paused: '{channel} is paused: resume it to publish it',
    archived: '{channel} is archived: nothing of it is published',
    open: 'It is being uploaded already',
  },
  privacy: {
    public: 'Public',
    unlisted: 'Unlisted: only people with the link',
    private: 'Private: only you see it',
    /** The pilot (SW-028), in plain words. */
    pilotNote: 'The first episode of a channel goes up private, at once, so you can check it on YouTube before anyone sees it. From the next episode, Approve means public on the date you pick.',
    publicOn: 'Public on {date}',
    publicNow: 'Public as soon as the upload ends',
  },
  publication: {
    SCHEDULED: 'Uploading to YouTube…',
    UPLOADING: 'Uploading to YouTube…',
    WAITING: 'YouTube asked us to wait: the upload is tried again shortly',
    PUBLISHED: 'Out on YouTube',
    FAILED: 'The upload did not go through',
  } satisfies Record<EpisodePublicationStatus, string>,
  /** "Not this one": where it is wrong. */
  places: {
    PACKAGE: 'The title or thumbnail',
    OPENING: 'The opening',
    LINKS: 'The links between stories',
    ENDING: 'The ending',
    EPISODE: 'The whole episode: stop it',
  },
  kinds: { words: "What's said", visual: "What's shown" },
  judge: {
    PASS: 'The Judge: ready.',
    SEND_BACK: 'The Judge: not ready.',
    ESCALATE: 'The Judge left it to you.',
    REJECT: 'The Judge: not ready.',
  },
  qa: {
    clean: 'The final check found nothing to fix.',
    notes: 'The final check passed, with {n} small {notes}.',
    blocking: 'The final check found {n} {problems} to fix.',
  },
  idle: 'nothing has moved for {n} min',
} as const;

/**
 * Why an episode's upload did not go through, in the owner's words (KI-383), for Gate 2's Details fold: what to do
 * where there is something to do, never the platform's or the Publisher's text (that stays in the publication's record
 * and the Publisher's logs). The first rule whose pattern the stored error matches says it.
 */
export const UPLOAD_FAILURE_WORDS = {
  rules: [
    { key: 'copy', match: /may already hold a copy/i, words: 'The upload stopped part way, and the video may already be on your channel. Look at the channel before you approve it again, so it does not go up twice.' },
    { key: 'unsaved', match: /the platform holds (?:it|the video) as/i, words: 'The video did go up to your channel, though its upload is marked as failed here. Look at the channel: keep that video, or remove it before you approve the episode again.' },
    { key: 'otherAccount', match: /connected to another account/i, words: 'The channel is now connected to a different account from the one you approved it for, so nothing was sent.' },
    { key: 'signIn', match: /sign-in no longer works|not connected|refresh token|reconnect the channel/i, words: 'The channel’s sign-in to the platform stopped working. Connect it again on the channel’s page.' },
    { key: 'notSetUp', match: /publishing is not set up/i, words: 'Publishing is not set up on this server yet, so nothing was sent.' },
    { key: 'limit', match: /upload limit|API quota/i, words: 'The channel reached the platform’s upload limit for now.' },
    { key: 'refused', match: /the platform refused it/i, words: 'The platform refused the video.' },
    { key: 'busy', match: /the platform answered \d|came back without a location|finished without a video id/i, words: 'The platform kept failing to take the video, even after trying again.' },
    { key: 'withdrawn', match: /withdrawn/i, words: 'It was withdrawn before it was uploaded.' },
    { key: 'mismatch', match: /nothing is sent|has no master|uploaded only as its cut approved|no Gate 2 approval|another publication of cut|another channel than|not a render of its project|configuration cannot be read/i, words: 'Nothing was sent: what was to go up no longer matched what you approved.' },
  ],
  other: 'Something went wrong while it was uploading.',
  kept: 'What the platform said is kept with the episode’s record, for whoever looks into it.',
} as const;

/** The failure in plain words, then where its text is kept: what Gate 2's Details fold shows for a failed upload. */
export function uploadFailureDetails(error: string | null | undefined): string {
  const W = UPLOAD_FAILURE_WORDS;
  const said = (error ? W.rules.find((r) => r.match.test(error))?.words : null) ?? W.other;
  return error ? `${said} ${W.kept}` : said;
}
