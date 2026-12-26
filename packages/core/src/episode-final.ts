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
 * How the refusal of a second upload ends when an earlier one may have left a video on the platform: what the owner is
 * asked to confirm (EpisodeApproveInput.checkedNoCopy). One text for the server that asks it and the page that offers
 * the confirmation, so the two cannot drift apart.
 */
export const CONFIRM_NO_COPY = 'approve the episode again and confirm that the channel holds no copy of it';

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
  /** The public description exactly as it goes out: the text, the chapters, the sources, the music credits (KI-989: shown). */
  description: string;
  /** The tags that go out with it. */
  tags: string[];
  /** What the package's notes say its description leaves out of the music credits: the owner's to check before it goes out. */
  creditsNote: string | null;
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
  /** Its custom thumbnail is on the video (KI-931). False too when none was drawn (`thumbnailSentence` is null). */
  thumbnailSet: boolean;
  /**
   * It is out and its thumbnail could not be set (KI-931): "Out on YouTube, but its thumbnail was not set. Set it in
   * YouTube Studio." Null when the thumbnail is on, when none was drawn, and while it is not out.
   */
  thumbnailSentence: string | null;
  /** With `thumbnailSentence`, for "Details": why it was not set, in plain words (thumbnailFailureDetails), or null. */
  thumbnailNote: string | null;
  /**
   * An upload that gave no sign of life for some minutes (KI-989): about when the studio looks at it again by itself, for
   * the page to say in the phone's own time. Null for one that is going on, and for every other status.
   */
  looksAgainAt: string | null;
}

/** POST /api/episodes/:id/final/account: YouTube asked again whether the account can take the video (KI-989). */
export interface EpisodeAccountCheckView {
  /** YouTube said now whether it can, or within the last minute (it is asked at most once a minute). */
  answered: boolean;
  /** The channel's sign-in has ended: it has to be connected again. */
  signInEnded: boolean;
  /** Connecting the channel again is what helps, though the page still counts it as connected: the link stands beside. */
  connectAgain?: true;
  /** What came of it, in the owner's words. */
  sentence: string;
}

/**
 * What making one place of the video again costs and takes (KI-989). RECORDED: what the same work cost this story (or
 * the presenter's parts) before, its failed tries included. USUAL: the studio's typical figures. A figure that is not
 * known is null, never a guess; UNKNOWN: neither is.
 */
export interface EpisodeRemakeFigure {
  basis: 'RECORDED' | 'USUAL' | 'UNKNOWN';
  usd: number | null;
  minutes: number | null;
  /** The money is on record and the time is not (the work was interrupted): the minutes are the typical ones. */
  usualMinutes?: true;
}
/** By what is wrong there. The title and thumbnail have no such question: both say the same. */
export type EpisodeRemakeFigures = Record<'words' | 'visual', EpisodeRemakeFigure>;

/**
 * The places of the presenter's parts (KI-989): they are made from one project and share its figures. New words make all
 * of them again; what is shown only those that are named.
 */
export const EPISODE_PRESENTER_PLACES: readonly string[] = ['OPENING', 'LINKS', 'ENDING'];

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
  /** `again`: by place key, what making it again costs and takes (none for EPISODE: nothing is made). */
  sendBack: { places: EpisodeSendBackPlace[]; kinds: { kind: 'words' | 'visual'; label: string }[]; again: Record<string, EpisodeRemakeFigures> };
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
    /**
     * An approved episode whose upload has not failed. Review: "it is being uploaded" was said of every one of them,
     * also while the upload waited (for a sign-in, a quota, a paused channel) and with the video already on YouTube.
     * Each sentence is said only of the publications it is true of: the view chooses by the publication's row, and
     * `approvedUnderWay`, true of them all, is for an episode with no row to go by.
     */
    approved: 'You approved it: it is being uploaded to YouTube',
    approvedWaiting: 'You approved it: the upload to YouTube is waiting, and is tried again by itself',
    approvedVideoOut: 'You approved it: the video is on YouTube, and only the last steps of its upload are left',
    approvedPaused: 'You approved it, but {channel} is paused: the upload to YouTube waits until it is resumed',
    approvedUnderWay: 'You approved it: publishing to YouTube is under way, and is tried again by itself if it has to wait',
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
    // KI-989: it said to verify the account, and nothing read the account again afterwards.
    longUploads: 'Your YouTube account cannot take videos over 15 minutes yet. Confirm it by phone at youtube.com/verify, then press “Check again” here.',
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
    /**
     * True of every wait (review: it said "YouTube asked us to wait: the upload is tried again shortly" of waits of two
     * and six hours, of an interrupted fetch and of a video already out). What a publication waits for, and until when,
     * is its own sentence: uploadWaitWords.
     */
    WAITING: 'Publishing to YouTube is not finished yet: it is tried again by itself',
    PUBLISHED: 'Out on YouTube',
    FAILED: 'The upload did not go through',
  } satisfies Record<EpisodePublicationStatus, string>,
  /**
   * An upload in progress, by the steps the Publisher stores (KI-989): "Uploading to YouTube…" was said while the file
   * was still being fetched, and for half an hour after the server had stopped. `{size}`: " (1.8 GB)", or nothing.
   */
  uploading: {
    fetching: 'Getting the finished video ready to send',
    sending: 'Sending it to YouTube{size}',
    /** YouTube has the video, and its thumbnail is on its way: nothing is being sent any more. */
    out: 'The video is on YouTube: the last steps of its upload are being finished',
    /** `{when}`: aboutIn of the next look, or nothing. The episode's page says the time itself (looksAgainAt). */
    interrupted: 'The upload was interrupted. The studio looks at it again by itself{when}',
    interruptedOut: 'The video is on YouTube, but the last steps of its upload were interrupted. The studio looks at it again by itself{when}',
  },
  /** What came of asking YouTube about the account again (KI-989). */
  account: {
    ready: 'YouTube says that your account can take this video.',
    notYet: 'YouTube still says that your account cannot take videos over 15 minutes. If you have just confirmed it, wait a minute and press “Check again”.',
    signInEnded: 'YouTube no longer accepts the channel’s sign-in. Connect it again.',
    /** No answer, or one that is a refusal: true of both. */
    notAsked: 'YouTube did not say anything new about your account just now. What you see here is from the last time it did.',
    notStated: 'YouTube answered, but did not say whether your account can take long videos. What you see here is what was known before.',
    studioKey: 'Google did not accept the studio’s own key, so YouTube could not be asked, and an upload would not go through now. This is a setting of the studio, not of your channel, and connecting the channel again does not help.',
    keyChanged: 'The studio’s key was changed since this channel was connected, so YouTube could not be asked, and an upload would not go through now. Connect the channel again on its page.',
  },
  /** The thumbnail of a video that is out (KI-931). */
  thumbnail: {
    notSet: 'Out on YouTube, but its thumbnail was not set. Set it in YouTube Studio.',
    /** The video is up and the publication waits only to try its thumbnail again. */
    pending: 'The video is on YouTube: its thumbnail is still being set',
    /**
     * Under `pending`, in place of what the platform said (that stays in the publication's record). `{when}`: when the
     * next try is due (" in about 2 hours"), or nothing where that is not known (review: "shortly" was said of a wait
     * of six hours).
     */
    pendingDetails: 'The video is on YouTube, but its thumbnail could not be set yet. That is tried again by itself{when}, and the video is not sent again.',
  },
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
    // KI-989: Google refused the studio (its client secret was changed), not the channel: connecting again mends nothing.
    { key: 'studioKey', match: /\b(?:invalid|deleted|disabled)_client\b/i, words: 'Google did not accept the studio’s own key, so nothing was sent. This is a setting of the studio, not of your channel, and connecting the channel again does not help. Once the setting is put right, approve it again.' },
    // Review: here the key is accepted, and the channel's sign-in was given to another one. Only a new connection mends
    // that, and the owner was told that it does not help.
    { key: 'keyChanged', match: /\bunauthorized_client\b/i, words: 'The studio’s key was changed since this channel was connected, so nothing was sent. Connect the channel again on its page, then approve it again.' },
    // Review: "not connected" alone also read a socket's error ("write ENOTCONN: socket is not connected") as the
    // sign-in's. The rule names what the Publisher and the platform client say of a sign-in, old wordings included.
    { key: 'signIn', match: /sign-in no longer works|the channel is not connected|refresh token|reconnect the channel|saved YouTube sign-in can no longer be read/i, words: 'The channel’s sign-in to the platform stopped working. Connect it again on the channel’s page.' },
    { key: 'notSetUp', match: /publishing is not set up/i, words: 'Publishing is not set up on this server yet, so nothing was sent.' },
    // KI-930 (review): text the platform would refuse is refused before anything is sent, never cut.
    { key: 'description', match: /description is longer than YouTube allows/i, words: 'The description is longer than YouTube allows, so nothing was sent. Send the title and thumbnail back with “Not this one”: they are made again, with a description that fits.' },
    { key: 'title', match: /title has nothing in it that YouTube can show/i, words: 'The title has nothing in it that YouTube can show, so nothing was sent. Write another title, then approve it again.' },
    // Review: a title over the platform's limit is refused before anything is sent (it was cut, without a word).
    { key: 'titleLong', match: /title is longer than the hundred characters YouTube allows/i, words: 'The title is longer than the hundred characters YouTube allows, so nothing was sent. Send the title and thumbnail back with “Not this one”: they are made again.' },
    // KI-110. Said of the last try only (review: "several times in a row" was said after one interrupted fetch that
    // followed three waits for the platform).
    { key: 'interrupted', match: /nothing was sent to YouTube/i, words: 'The upload was tried several times without getting through. At the last try the server restarted while it was getting the video ready, and nothing was sent to YouTube. Approve it again to try once more.' },
    { key: 'limit', match: /upload limit|API quota/i, words: 'The channel reached the platform’s upload limit for now.' },
    { key: 'refused', match: /the platform refused it/i, words: 'The platform refused the video.' },
    { key: 'busy', match: /the platform answered \d|YouTube could not be reached|came back without a location|finished without a video id/i, words: 'The platform kept failing to take the video, even after trying again.' },
    { key: 'withdrawn', match: /withdrawn/i, words: 'It was withdrawn before it was uploaded.' },
    { key: 'mismatch', match: /nothing is sent|has no master|uploaded only as its cut approved|no Gate 2 approval|another publication of cut|another channel than|not a render of its project|configuration cannot be read/i, words: 'Nothing was sent: what was to go up no longer matched what you approved.' },
  ],
  other: 'Something went wrong while it was uploading.',
  /**
   * A failed publication that holds a video (review): its upload went through and only its last steps did not (the
   * thumbnail, the record), so nothing above that says "nothing was sent" is true of it.
   */
  videoOut: 'The video went up to YouTube, but the last steps of its upload were not finished, so its thumbnail may not be set. Look at the channel: keep that video and set its thumbnail in YouTube Studio, or remove it before you approve the episode again.',
  /** The headline of such a publication, in place of "The upload did not go through". */
  videoOutSentence: 'The video went up to YouTube, but its upload did not finish here',
  kept: 'What the platform said is kept with the episode’s record, for whoever looks into it.',
} as const;

/**
 * The failure in plain words, then where its text is kept: what Gate 2's Details fold shows for a failed upload.
 * `videoOut`: the publication holds a video's id, so the video went up whatever its error says.
 */
export function uploadFailureDetails(error: string | null | undefined, o: { videoOut?: boolean } = {}): string {
  const W = UPLOAD_FAILURE_WORDS;
  const rule = error ? W.rules.find((r) => r.match.test(error)) : undefined;
  const said = o.videoOut ? (rule?.key === 'unsaved' ? rule.words : W.videoOut) : (rule?.words ?? W.other);
  return error ? `${said} ${W.kept}` : said;
}

/** A file's size in the owner's words: "1.8 GB", "640 MB". Null for one that is not known. */
export function fileSizeWords(bytes: number | null | undefined): string | null {
  if (bytes == null || !(bytes > 0)) return null;
  const mb = bytes / 1e6;
  return mb >= 999.5 ? `${(mb / 1000).toFixed(1)} GB` : `${Math.max(1, Math.round(mb))} MB`;
}

/**
 * How long until `at`, in the owner's words (review): " in about 15 minutes", " in about 2 hours" (with the space
 * before it, to go straight into a sentence's `{when}`). Nothing for a time that is not known or has come: the try is
 * then due at the Publisher's next look.
 *
 * Review: from an hour and a half on it is said to the half hour. Rounded to the hour, 90 to 104 minutes read "in
 * about 2 hours", up to half an hour more than it was.
 */
export function aboutIn(at: Date | string | null | undefined, now: Date): string {
  const ms = at ? new Date(at).getTime() - now.getTime() : Number.NaN;
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const minutes = ms / 60_000;
  if (minutes < 1.5) return ' in about a minute';
  if (minutes < 90) return ` in about ${Math.round(minutes)} minutes`;
  const halves = Math.round(minutes / 30);
  const hours = Math.floor(halves / 2);
  if (halves % 2 === 0) return ` in about ${hours} hours`;
  return hours === 1 ? ' in about an hour and a half' : ` in about ${hours} and a half hours`;
}

/**
 * Why an episode's upload is waiting, in the owner's words (review): the headline and the Details fold of a WAITING
 * publication, never the platform's or the Publisher's text. Each sentence is true of every publication its rule
 * matches; `{when}` is when the next try is due (aboutIn), or nothing.
 *
 * `out`: the publication holds a video's id, so the video is up and only its last steps wait (KI-931). Its thumbnail's
 * next try is told from any other last step by the Publisher's own note (an upload interrupted after the platform
 * stored the video has no thumbnail to wait for when its package drew none).
 */
export const UPLOAD_WAIT_WORDS = {
  out: {
    thumbnail: { match: /thumbnail could not be set yet/i, sentence: EPISODE_FINAL_WORDS.thumbnail.pending, details: EPISODE_FINAL_WORDS.thumbnail.pendingDetails },
    other: {
      sentence: 'The video is on YouTube: the last steps of its upload are being finished',
      details: 'The video is on YouTube, but the last steps of its upload are not finished. They are tried again by themselves{when}, and the video is not sent again.',
    },
  },
  rules: [
    // KI-919: the stored sign-in could not be decrypted with this server's key. Nothing is claimed, fetched or sent.
    // Review: the wait has an end (about an hour, then the upload fails for the owner), and the details say so.
    {
      key: 'signIn',
      match: /saved YouTube sign-in could not be read/i,
      sentence: 'The saved YouTube sign-in could not be read: the upload waits',
      details: 'The saved YouTube sign-in could not be read, so nothing was sent. The upload waits, and goes on by itself as soon as the sign-in can be read again. Connecting YouTube again on the channel’s page puts it right too. If the sign-in still cannot be read after about an hour, the upload stops and has to be approved again.',
    },
    // KI-989: stopped with part of the video sent (STOPPED_WHILE_SENDING). Before the next rule, whose words say that
    // nothing had been sent.
    {
      key: 'stoppedSending',
      match: /while the video was being sent/i,
      sentence: 'The upload was interrupted: the video is sent again by itself',
      details: 'The server restarted while the video was on its way. YouTube did not have all of it, so it holds no copy. The upload is tried again by itself.',
    },
    // KI-110: released after a restart while the video was only being fetched.
    {
      key: 'interrupted',
      match: /starts again by itself/i,
      sentence: 'The upload was interrupted and starts again by itself',
      details: 'The server restarted while the video was still being fetched, before anything was sent to YouTube. The upload starts again by itself.',
    },
    {
      key: 'limit',
      match: /^the account's upload limit for now|^the API quota for today/i,
      sentence: 'YouTube asked us to wait: the upload is tried again by itself{when}',
      details: 'The channel reached YouTube’s limit for now, so YouTube did not take the video. The upload is tried again by itself{when}.',
    },
  ],
  other: { sentence: 'The upload did not go through yet: it is tried again by itself{when}', details: 'The upload did not go through at this try. It is tried again by itself{when}.' },
} as const;

/** A waiting upload in the owner's words. `when`: aboutIn of the publication's next try. */
export function uploadWaitWords(p: { error: string | null | undefined; videoOut: boolean; when: string }): { key: string; sentence: string; details: string } {
  const W = UPLOAD_WAIT_WORDS;
  const error = p.error ?? '';
  const said = p.videoOut
    ? W.out.thumbnail.match.test(error)
      ? { key: 'thumbnail', ...W.out.thumbnail }
      : { key: 'out', ...W.out.other }
    : (W.rules.find((r) => r.match.test(error)) ?? { key: 'other', ...W.other });
  const fill = (s: string) => s.replace('{when}', p.when);
  return { key: said.key, sentence: fill(said.sentence), details: fill(said.details) };
}

/** A thumbnail note's reason: the words the Publisher's note opens its parenthesis with (its own, or the platform client's). */
const noted = (why: string) => new RegExp(`^the thumbnail could not be set(?:, even after trying again)? \\((?:${why})`, 'i');

/**
 * Why a video went out without its thumbnail, in the owner's words (KI-931), for the Details fold: what the platform or
 * the Publisher said stays in the publication's record. The first rule whose pattern the stored note matches says it.
 *
 * Review: each rule reads only how the note's reason begins, which is the Publisher's or the platform client's own
 * wording. Words found anywhere in it ("forbidden", "permission", "403", "phone", "another account") also matched a
 * storage error and the platform's own text, and told the owner to verify the account by phone for a failure that had
 * nothing to do with it.
 *
 * Review: every 403 was said to be the unverified account. The owner is told to verify by phone only where the
 * platform's refusal says that the account may not set custom thumbnails; any other 403 says what is true of them all.
 */
export const THUMBNAIL_FAILURE_WORDS = {
  rules: [
    { key: 'limit', match: noted("the account's upload limit for now|the API quota for today"), words: 'The channel reached YouTube’s limit for now before the thumbnail was set. Set it in YouTube Studio.' },
    { key: 'notAllowed', match: noted('the platform refused it: 403\\b[\\s\\S]*?permissions? to upload and set custom (?:video )?thumbnails'), words: 'YouTube did not allow a custom thumbnail for this account. Verify the account by phone in YouTube Studio, then set the thumbnail there.' },
    { key: 'forbidden', match: noted('the platform refused it: 403\\b'), words: 'YouTube did not allow a custom thumbnail for this account. Try to set it in YouTube Studio. If YouTube Studio does not offer a custom thumbnail either, the account may have to be verified by phone first.' },
    // The second wording is the Publisher's note of today; the first is the one it left before (old records hold it).
    { key: 'unreadable', match: noted('The YouTube connection can no longer be read|the saved YouTube sign-in could not be read'), words: 'The saved YouTube sign-in could not be read when the thumbnail was to be set. Set the thumbnail in YouTube Studio.' },
    { key: 'otherAccount', match: noted('the channel is now connected to another account'), words: 'The channel was connected to a different YouTube account before the thumbnail was set. Set the thumbnail in YouTube Studio, in the account the video went up to.' },
    // KI-989 (review): before the sign-in's rule, whose words sent the owner to connect again for a key of the studio's.
    { key: 'studioKey', match: noted('the sign-in no longer works \\([\\s\\S]*?\\b(?:invalid|deleted|disabled)_client\\b'), words: 'Google did not accept this studio’s own key when the thumbnail was to be set, and connecting the channel again does not help. Set the thumbnail in YouTube Studio.' },
    { key: 'keyChanged', match: noted('the sign-in no longer works \\([\\s\\S]*?\\bunauthorized_client\\b'), words: 'This studio’s key was changed since the channel was connected, so the thumbnail was not set. Set it in YouTube Studio, and connect the channel again on its page.' },
    { key: 'signIn', match: noted('the sign-in no longer works|the channel is not connected to its publishing account any more'), words: 'The channel’s sign-in to YouTube stopped working before the thumbnail was set. Set the thumbnail in YouTube Studio, and connect the channel again on its page.' },
    { key: 'picture', match: noted('the platform refused it: (?:400|413|415)\\b'), words: 'YouTube did not accept the thumbnail picture. Set one in YouTube Studio.' },
  ],
  other: 'The thumbnail could not be sent to YouTube. Set it in YouTube Studio.',
  /** Only where the Publisher's note says that an earlier try had failed too (review: it was said of a first try as well). */
  otherAgain: 'The thumbnail could not be sent to YouTube, even after trying again. Set it in YouTube Studio.',
  again: /^the thumbnail could not be set, even after trying again \(/i,
} as const;

/** Why the thumbnail was not set, in plain words, then where the text is kept: Details, under `thumbnailSentence`. */
export function thumbnailFailureDetails(note: string | null | undefined): string {
  const W = THUMBNAIL_FAILURE_WORDS;
  const said = (note ? W.rules.find((r) => r.match.test(note))?.words : null) ?? (note && W.again.test(note) ? W.otherAgain : W.other);
  return note ? `${said} ${UPLOAD_FAILURE_WORDS.kept}` : said;
}
