import {
  EPISODE_FINAL_WORDS,
  EPISODE_PRESENTER_PLACES,
  EPISODE_PUBLICATION_STATUSES,
  EpisodeChapter,
  UPLOAD_FAILURE_WORDS,
  aboutIn,
  fileSizeWords,
  thumbnailFailureDetails,
  uploadFailureDetails,
  uploadWaitWords,
  type EpisodeAccountCheckView,
  type EpisodeFinalPackageView,
  type EpisodeFinalPrivacyView,
  type EpisodeFinalPublicationView,
  type EpisodeFinalView,
  type EpisodeOutView,
  type EpisodePrivacy,
  type EpisodePublicationStatus,
  type EpisodeRemakeFigures,
  type EpisodeSendBackPlace,
  type EpisodesOutView,
  type UnitDurations,
} from '@docengine/core';
import type { Database, Prisma } from '@docengine/database';
import { burnKeyOf } from '@docengine/episode-media';
import {
  CONNECTION_CHECK_MIN_MS,
  PUBLICATION_UPLOAD_STEP,
  UNKNOWN_REMAKE,
  UPLOAD_STALE_MS,
  creditsNoteOf,
  isPilot,
  loadStepRuns,
  packageRemake,
  presenterRemake,
  storyRemake,
  type ConnectionCheck,
  type ConnectionView,
  type EpisodePackageView,
} from '@docengine/judge';
import { NotFoundError } from '@docengine/pipeline';
import { z } from 'zod';
import { judgeLine, qaLine } from './episode-words.ts';
import { loadEpisodeCosts, playedOf, UNTITLED_EPISODE } from './episode-views.ts';
import { mediaUrl } from './media.ts';

/**
 * Watch and approve's read model (V5): GET /api/episodes/:id/final (everything the page shows and sends at Gate 2) and
 * GET /api/episodes/out (Making's Out tab). Each is a fixed number of statements, whatever the episode holds.
 *
 * `canApprove` mirrors the Publisher's own checks of an approval (Publisher.approveEpisode, which decideFinal calls), in
 * the owner's words, so the page says why before the tap; the Publisher still decides, and its refusal is shown as it
 * comes.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const Chapters = z.array(EpisodeChapter);
/** The Publisher's open publications (OPEN_PUBLICATION): one of them stands in the way of another approval. */
const OPEN = ['SCHEDULED', 'UPLOADING', 'WAITING', 'PUBLISHED'];
/** An upload over 15 minutes needs an account allowed long uploads (the Publisher's LONG_UPLOAD_MS). */
const LONG_UPLOAD_MS = 15 * 60_000;
/** One whose length is not known counts as over it, as the Publisher counts it. */
const isLong = (durationMs: number | null) => durationMs === null || durationMs > LONG_UPLOAD_MS;

const statusOf = (s: string): EpisodePublicationStatus => (EPISODE_PUBLICATION_STATUSES as readonly string[]).includes(s) ? (s as EpisodePublicationStatus) : 'FAILED';
const privacyOf = (s: string): EpisodePrivacy => (s === 'public' || s === 'unlisted' ? s : 'private');
const fill = (s: string, vars: Record<string, string>) => s.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');

export interface FinalDeps {
  db: Database;
  /** The cut's package with the publish date proposed as of now (Packager.forEpisodeCut). */
  packageOf: (cutId: string) => Promise<EpisodePackageView | null>;
  /** The channel's publishing connection (Publisher.connection). */
  connection: (channelId: string) => Promise<ConnectionView>;
  /** The usual run times of a channel's steps (ProgressDurations.unitsFor), for what making a part again takes. */
  durations: (channelId: string) => Promise<UnitDurations>;
  /** Told when those figures could not be read: the page opens all the same, and says that they are not known. */
  warn?: (message: string, err: unknown) => void;
  now?: () => Date;
}

/**
 * KI-989: how long an upload may give no sign of life before the page says that it was interrupted. The Publisher
 * writes one every 60 seconds, so three in a row are missing. It takes the upload up again after UPLOAD_STALE_MS.
 */
export const UPLOAD_QUIET_MS = 3 * 60_000;
/** Where an upload stands, from the newest step the Publisher stored of this try (null: none yet), and its file's size. */
export interface UploadFacts {
  step: 'fetching' | 'sending' | null;
  sizeBytes: number | null;
}
const UploadStepData = z.object({ upload: z.object({ attempt: z.number(), step: z.enum(['fetching', 'sending']) }) });

/** The newest stored step of a running upload's present try. An older try's step says nothing of this one. */
async function uploadStep(db: Database, p: { id: string; projectId: string; attempts: number }): Promise<UploadFacts['step']> {
  const e = await db.projectEvent.findFirst({
    where: { projectId: p.projectId, type: PUBLICATION_UPLOAD_STEP, data: { path: ['upload', 'publication'], equals: p.id } },
    orderBy: { id: 'desc' },
    select: { data: true },
  });
  const said = UploadStepData.safeParse(e?.data).data?.upload;
  return said && said.attempt === p.attempts ? said.step : null;
}

/**
 * A publication in the owner's words. `now`: the time its next try is counted from ("in about 2 hours").
 *
 * Review: every sentence here is true of the row it is said of. A waiting publication says what it waits for, and
 * until when (it said "YouTube asked us to wait: the upload is tried again shortly" of a six-hour wait and of an upload
 * that a restart had interrupted, and showed the platform's own text under it). One that holds a video's id says that
 * the video is up: its thumbnail's next try only where the Publisher's note says so (KI-931: an upload interrupted
 * after the platform stored the video, or a package with no thumbnail, waits for no thumbnail), and, failed, never
 * that nothing was sent.
 *
 * KI-989: an upload in progress says which step it is at (`upload`, where the caller read it; without it, only that it
 * is uploading), and one that gave no sign of life for UPLOAD_QUIET_MS that it was interrupted and when it is looked at
 * again. Before, a dead upload read "Uploading to YouTube…" for half an hour.
 */
export function publicationView(p: Prisma.PublicationGetPayload<object>, now: Date = new Date(), upload: UploadFacts | null = null): EpisodeFinalPublicationView {
  const status = statusOf(p.status);
  const privacy = privacyOf(p.privacy);
  const videoOut = !!p.externalVideoId;
  const waits = status === 'WAITING' ? uploadWaitWords({ error: p.error, videoOut, when: aboutIn(p.notBefore, now) }) : null;
  const quiet = status === 'UPLOADING' && now.getTime() - p.updatedAt.getTime() > UPLOAD_QUIET_MS;
  const looksAgainAt = quiet ? new Date(p.updatedAt.getTime() + UPLOAD_STALE_MS) : null;
  const sentence =
    status === 'PUBLISHED'
      ? `${EPISODE_FINAL_WORDS.publication.PUBLISHED}, ${privacy}`
      : waits
        ? waits.sentence
        : status === 'FAILED' && videoOut
          ? UPLOAD_FAILURE_WORDS.videoOutSentence
          : status === 'UPLOADING'
            ? uploadingSentence({ videoOut, looksAgainAt, upload }, now)
            : EPISODE_FINAL_WORDS.publication[status];
  // A failed or waiting upload is said in plain words; its text stays in the publication's record and the Publisher's logs (KI-383).
  const error = status === 'FAILED' ? uploadFailureDetails(p.error, { videoOut }) : waits ? waits.details : null;
  // KI-931: out without its thumbnail. The Publisher leaves its note on a published publication only then (one whose
  // package drew no thumbnail has none), so the owner is told once, with what to do.
  const thumbnailMissing = status === 'PUBLISHED' && !p.thumbnailSet && !!p.error;
  return {
    id: p.id,
    status,
    sentence,
    title: p.title,
    privacy,
    publishAt: p.publishAt?.toISOString() ?? null,
    url: p.url,
    uploadedAt: p.uploadedAt?.toISOString() ?? null,
    error,
    thumbnailSet: p.thumbnailSet,
    thumbnailSentence: thumbnailMissing ? EPISODE_FINAL_WORDS.thumbnail.notSet : null,
    thumbnailNote: thumbnailMissing ? thumbnailFailureDetails(p.error) : null,
    looksAgainAt: looksAgainAt?.toISOString() ?? null,
  };
}

/** An upload in progress, in one sentence: interrupted, its last steps, the step stored of it, or only that it is uploading. */
function uploadingSentence(o: { videoOut: boolean; looksAgainAt: Date | null; upload: UploadFacts | null }, now: Date): string {
  const w = EPISODE_FINAL_WORDS.uploading;
  if (o.looksAgainAt) return fill(o.videoOut ? w.interruptedOut : w.interrupted, { when: aboutIn(o.looksAgainAt, now) });
  if (o.videoOut) return w.out;
  const size = fileSizeWords(o.upload?.sizeBytes);
  if (o.upload?.step === 'sending') return fill(w.sending, { size: size ? ` (${size})` : '' });
  return o.upload?.step === 'fetching' ? w.fetching : EPISODE_FINAL_WORDS.publication.UPLOADING;
}

/** Why a look left what is stored, in the owner's words: only for some of them has YouTube not been reached. */
const UNREAD_WORDS = { STUDIO_KEY: 'studioKey', KEY_CHANGED: 'keyChanged', NOT_STATED: 'notStated', NO_ANSWER: 'notAsked' } as const satisfies Record<
  NonNullable<ConnectionCheck['unread']>,
  keyof typeof EPISODE_FINAL_WORDS.account
>;

/**
 * What came of asking YouTube about the account again (KI-989). `check` is null when it did not answer in time or there
 * was nothing to ask of; a look that failed says why, and keeps the time of the last answer, so an old one was not
 * answered now. `askedAt`: when it was asked. `v` is the page as read after the look: a sign-in that ended is only seen
 * there.
 */
export function accountCheckView(
  check: ConnectionCheck | null,
  v: Pick<EpisodeFinalView, 'account'> & { cut: Pick<NonNullable<EpisodeFinalView['cut']>, 'durationMs'> | null },
  askedAt: Date,
): EpisodeAccountCheckView {
  const w = EPISODE_FINAL_WORDS.account;
  // Only a connected account is looked at, so one that is not connected after the look has just been refused.
  if (check && !v.account.connected) return { answered: true, signInEnded: true, sentence: w.signInEnded };
  // It is asked at most once a minute, so an answer from the minute before counts as one now.
  const answered = check !== null && !check.unread && askedAt.getTime() - check.checkedAt.getTime() < CONNECTION_CHECK_MIN_MS;
  if (!answered) {
    const again = check?.unread === 'KEY_CHANGED' ? { connectAgain: true as const } : {};
    return { answered, signInEnded: false, ...again, sentence: check?.unread ? w[UNREAD_WORDS[check.unread]] : w.notAsked };
  }
  // Connected a moment ago, and it did not state this: that is no "still not".
  if (check.longUploads === null) return { answered: false, signInEnded: false, sentence: w.notStated };
  return { answered, signInEnded: false, sentence: isLong(v.cut?.durationMs ?? null) && !v.account.longUploads ? w.notYet : w.ready };
}

/** What a look found, or null when it failed or had not answered after `ms` (it then ends by itself, and the next one finds what it wrote). */
export async function answerWithin<T>(look: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((done) => {
    timer = setTimeout(() => done(null), ms);
  });
  return Promise.race([look.catch(() => null), late]).finally(() => clearTimeout(timer));
}

/**
 * Why an approved episode whose upload has not failed has nothing more to approve, by where its publication is.
 *
 * Review: "it is being uploaded to YouTube" was said of every one of them: also while the upload waited (for a sign-in
 * that could not be read, for the platform's quota), while the channel was paused (an upload not started yet does not
 * start then), with the video already on YouTube and only its thumbnail left, and once it was out. Each sentence is
 * said only of the publications it is true of; with no publication to go by, the one that is true of them all.
 */
export function approvedWords(p: Pick<Prisma.PublicationGetPayload<object>, 'status' | 'externalVideoId'> | null, channel: { name: string; status: string }): string {
  const w = EPISODE_FINAL_WORDS.cannot;
  if (!p) return w.approvedUnderWay;
  if (p.status === 'PUBLISHED') return w.published;
  if (p.externalVideoId) return w.approvedVideoOut;
  // An upload in progress finishes whatever its channel is now.
  if (p.status === 'UPLOADING') return w.approved;
  if (channel.status !== 'ACTIVE') return fill(channel.status === 'PAUSED' ? w.approvedPaused : w.archived, { channel: channel.name });
  return p.status === 'WAITING' ? w.approvedWaiting : p.status === 'SCHEDULED' ? w.approved : w.approvedUnderWay;
}

/**
 * The captions the player lays over the cut: none when they are burned into its picture (WORDS-2, KI-989). Two sets,
 * cut by different rules, lay on top of each other at the last look before publishing. A cut from before the captions
 * were burned in keeps its own.
 */
export const captionsUrlOf = (cut: { vttAssetId: string | null; manifest: unknown }): string | null => (cut.vttAssetId && burnKeyOf(cut.manifest) === null ? mediaUrl(cut.vttAssetId) : null);

/** The titles and thumbnails Gate 2 offers: the ones that passed the pays-off check, up to three, the proposed one first. */
export function packageView(pkg: EpisodePackageView): EpisodeFinalPackageView {
  const proposedTitle = pkg.chosenTitle ?? pkg.defaultTitle ?? pkg.titles[0] ?? null;
  const titles = [...new Set([...(proposedTitle ? [proposedTitle] : []), ...pkg.titles])].slice(0, 3);
  const passed = pkg.thumbnails.filter((t) => t.paysOff === true);
  const proposed = passed.find((t) => t.layout === pkg.chosenThumbnail) ?? passed.find((t) => t.url === pkg.thumbnailUrl) ?? passed[0] ?? null;
  const thumbnails = [...(proposed ? [proposed] : []), ...passed.filter((t) => t !== proposed)].slice(0, 3).map((t) => ({ layout: t.layout, url: t.url, text: t.text }));
  return { id: pkg.id, titles, proposedTitle, thumbnails, proposedThumbnail: proposed?.layout ?? null, description: pkg.description, tags: pkg.tags, creditsNote: creditsNoteOf(pkg.notes) };
}

/** What the approval will really send (SW-028): the pilot private at once with no date; from episode 2 public on the proposed date. */
export function privacyView(pilot: boolean, proposedPublishAt: string | null): EpisodeFinalPrivacyView {
  const w = EPISODE_FINAL_WORDS.privacy;
  if (pilot) return { privacy: 'private', publishAt: null, fixed: true, note: w.pilotNote, sentence: w.private };
  return { privacy: 'public', publishAt: proposedPublishAt, fixed: false, note: null, sentence: proposedPublishAt ? w.public : w.publicNow };
}

/** "Not this one": the places decideFinal's REJECT targets, from the cut's running order, in the owner's words. */
export function sendBackPlaces(segments: readonly { segmentKey: string; role: string; position: number }[], storyTitle: (key: string) => string | null): EpisodeSendBackPlace[] {
  const w = EPISODE_FINAL_WORDS.places;
  const sorted = [...segments].sort((a, b) => a.position - b.position);
  const keys = (role: string) => sorted.filter((s) => s.role === role).map((s) => s.segmentKey);
  const opening = [...keys('COLD_OPEN'), ...keys('INTRO')];
  const links = keys('TRANSITION');
  const ending = keys('CONCLUSION');
  const stories = sorted.filter((s) => s.role === 'STORY');
  return [
    { key: 'PACKAGE', label: w.PACKAGE, target: ['PACKAGE'], segment: false },
    ...(opening.length ? [{ key: 'OPENING', label: w.OPENING, target: opening, segment: true }] : []),
    ...stories.map((s, i) => ({ key: s.segmentKey, label: storyTitle(s.segmentKey) ?? `Story ${i + 1}`, target: [s.segmentKey], segment: true })),
    ...(links.length ? [{ key: 'LINKS', label: w.LINKS, target: links, segment: true }] : []),
    ...(ending.length ? [{ key: 'ENDING', label: w.ENDING, target: ending, segment: true }] : []),
    { key: 'EPISODE', label: w.EPISODE, target: ['EPISODE'], segment: false },
  ];
}

/**
 * What making each place again costs and takes (KI-989), by the place's key; nothing for EPISODE, which stops it. The
 * presenter's places share one figure, as they are parts of one project (EPISODE_PRESENTER_PLACES). When the figures
 * cannot be read every one is unknown, and the page says so: they never keep it from opening.
 */
async function remakeFigures(
  deps: FinalDeps,
  e: { channelId: string; frameProjectId: string },
  segments: readonly { segmentKey: string; storyProjectId: string | null }[],
  places: readonly EpisodeSendBackPlace[],
): Promise<Record<string, EpisodeRemakeFigures>> {
  const made = places.filter((p) => p.key !== 'EPISODE');
  try {
    const story = new Map(segments.flatMap((s) => (s.storyProjectId ? [[s.segmentKey, s.storyProjectId] as const] : [])));
    const [runs, durations] = await Promise.all([loadStepRuns(deps.db, [...new Set([e.frameProjectId, ...story.values()])]), deps.durations(e.channelId)]);
    const of = (projectId: string | undefined) => runs.filter((r) => r.projectId === projectId);
    return Object.fromEntries(
      made.map((p) => [p.key, !p.segment ? packageRemake(durations) : EPISODE_PRESENTER_PLACES.includes(p.key) ? presenterRemake(of(e.frameProjectId)) : storyRemake(of(story.get(p.key)), durations)]),
    );
  } catch (err) {
    deps.warn?.('What making a part of the episode again costs could not be read: the page says that it is not known', err);
    return Object.fromEntries(made.map((p) => [p.key, { words: UNKNOWN_REMAKE, visual: UNKNOWN_REMAKE }]));
  }
}

/** GET /api/episodes/:id/final. A 404 for none, or one of an internal channel. */
export async function loadEpisodeFinal(deps: FinalDeps, id: string): Promise<EpisodeFinalView> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const e = UUID.test(id) ? await db.episode.findUnique({ where: { id }, include: { channel: { select: { id: true, slug: true, name: true, status: true, internal: true } } } }) : null;
  if (!e || e.channel.internal) throw new NotFoundError('Episode', id);
  const [cuts, pilot, connection, costs, candidates] = await Promise.all([
    db.episodeCut.findMany({ where: { episodeId: id }, orderBy: { version: 'desc' }, include: { asset: { select: { durationMs: true, sizeBytes: true, checksumSha256: true } } } }),
    isPilot(db, e.channelId, id),
    deps.connection(e.channelId),
    loadEpisodeCosts(db, [e]),
    db.episodeCandidate.findMany({ where: { episodeId: id }, select: { id: true, title: true } }),
  ]);
  const newest = cuts[0] ?? null;
  // The cut on the page: the newest with a video (a newer one being assembled is not watchable yet).
  const cut = cuts.find((c) => c.assetId) ?? null;
  const [judgement, qa, pkg, publication, segments] = cut
    ? await Promise.all([
        cut.finalJudgementId
          ? db.judgement.findUnique({ where: { id: cut.finalJudgementId } })
          : db.judgement.findFirst({ where: { projectId: e.frameProjectId, gate: 'EPISODE_FINAL', artifactId: cut.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }),
        cut.qaReportId ? db.qaReport.findUnique({ where: { id: cut.qaReportId } }) : db.qaReport.findFirst({ where: { episodeCutId: cut.id }, orderBy: { createdAt: 'desc' } }),
        deps.packageOf(cut.id),
        db.publication.findFirst({ where: { episodeCutId: cut.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }),
        db.episodeSegment.findMany({ where: { episodeId: id, orderVersion: cut.orderVersion }, select: { segmentKey: true, role: true, position: true, candidateId: true, storyProjectId: true } }),
      ])
    : [null, null, null, null, []];

  const chapters = cut ? (Chapters.safeParse(cut.chapters).data ?? []) : [];
  // Not the cut at Gate 2 any more: a newer cut is being made, or it was sent back (or failed).
  const stale = !!cut && (cut.id !== newest?.id || !['READY', 'APPROVED'].includes(cut.status));
  const pack = pkg ? packageView(pkg) : null;
  const proposedPublishAt = pkg?.scheduleProposal?.publishAt ?? null;
  const sizeBytes = cut?.asset?.sizeBytes == null ? null : Number(cut.asset.sizeBytes);
  const pub = publication ? publicationView(publication, now, publication.status === 'UPLOADING' ? { step: await uploadStep(db, publication), sizeBytes } : null) : null;
  const status = e.status;
  const channel = { id: e.channel.id, slug: e.channel.slug, name: e.channel.name, status: e.channel.status };

  // Approving again: an approved cut whose upload failed goes back through Gate 2.
  const reapproval = status === 'APPROVED' && pub?.status === 'FAILED';
  const durationMs = cut?.durationMs ?? cut?.asset?.durationMs ?? null;
  const w = EPISODE_FINAL_WORDS.cannot;
  const cannotApprove: string | null =
    status === 'PUBLISHED'
      ? w.published
      : status === 'APPROVED' && !reapproval
        ? approvedWords(publication, channel)
        : status !== 'AWAITING_APPROVAL' && !reapproval
          ? ['DENIED', 'REJECTED', 'CANCELLED'].includes(status)
            ? w.closed
            : w.notYet
          : e.holdReason
            ? w.held
            : !cut
              ? w.noCut
              : stale
                ? cut.status === 'REJECTED' && cut.id === newest?.id
                  ? w.sentBack
                  : w.stale
                : !judgement
                  ? w.noJudge
                  : !pack
                    ? w.noPackage
                    : pack.titles.length === 0
                      ? w.noTitle
                      : pkg!.thumbnails.length > 0 && pack.thumbnails.length === 0
                        ? w.noThumbnail
                        : cut.asset?.sizeBytes == null || !cut.asset.checksumSha256
                          ? w.noFile
                          : channel.status !== 'ACTIVE'
                            ? fill(channel.status === 'PAUSED' ? w.paused : w.archived, { channel: channel.name })
                            : !connection.configured
                              ? w.notConfigured
                              : !connection.connected
                                ? w.notConnected
                                : isLong(durationMs) && connection.longUploads !== 'allowed'
                                  ? w.longUploads
                                  : pub && OPEN.includes(pub.status)
                                    ? w.open
                                    : null;

  const byCandidate = new Map(candidates.map((c) => [c.id, c.title]));
  const chapterTitle = new Map(chapters.map((c) => [c.segmentKey, c.title]));
  const storyTitle = (key: string) => chapterTitle.get(key) ?? byCandidate.get(segments.find((s) => s.segmentKey === key)?.candidateId ?? '') ?? null;
  const canSendBack = !!cut && !stale && (status === 'AWAITING_APPROVAL' || reapproval);
  const places = cut ? sendBackPlaces(segments, storyTitle) : [];
  return {
    episodeId: e.id,
    status,
    title: e.theme || (e.settings as { topic?: string } | null)?.topic || UNTITLED_EPISODE,
    channel,
    pilot,
    cut: cut
      ? { id: cut.id, version: cut.version, ...playedOf(cut), captionsUrl: captionsUrlOf(cut), durationMs, chapters, stale }
      : null,
    judge: judgement ? judgeLine(judgement) : null,
    qa: qa ? qaLine(qa) : null,
    package: pack,
    proposedPublishAt,
    privacy: privacyView(pilot, proposedPublishAt),
    account: {
      configured: connection.configured,
      connected: connection.connected,
      name: connection.externalTitle,
      longUploads: connection.longUploads === 'allowed',
      connectHref: `/api/channels/${encodeURIComponent(e.channel.slug)}/youtube/connect`,
    },
    canApprove: cannotApprove === null,
    cannotApprove,
    canSendBack,
    cost: costs.get(e.id)!,
    publication: pub,
    sendBack: {
      places,
      kinds: [{ kind: 'words', label: EPISODE_FINAL_WORDS.kinds.words }, { kind: 'visual', label: EPISODE_FINAL_WORDS.kinds.visual }],
      again: canSendBack ? await remakeFigures(deps, e, segments, places) : {},
    },
  };
}

/** "18 min · private on YouTube". One that is not out yet says its own sentence where it has one (what it waits for). */
export function outLine(durationMs: number | null, p: Pick<EpisodeFinalPublicationView, 'status' | 'privacy'> & { sentence?: string }): string {
  const length = durationMs ? `${Math.max(1, Math.round(durationMs / 60_000))} min · ` : '';
  return p.status === 'PUBLISHED' ? `${length}${p.privacy} on YouTube` : `${length}${(p.sentence ?? EPISODE_FINAL_WORDS.publication[p.status]).replace(/…$/, '')}`;
}

/**
 * GET /api/episodes/out: each episode's newest publication that went out or is going out (failed ones are not listed:
 * the episode's page says what to do). Next: approved and not yet out, or out with a public date still ahead, soonest
 * first. Out: the rest, newest first. Internal channels' episodes are never listed.
 */
export async function loadEpisodesOut(db: Database, now: Date = new Date()): Promise<EpisodesOutView> {
  const rows = await db.publication.findMany({
    where: { episodeCutId: { not: null }, status: { in: OPEN }, channel: { internal: false } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  if (rows.length === 0) return { next: [], out: [] };
  const cutIds = [...new Set(rows.map((r) => r.episodeCutId!))];
  const packageIds = [...new Set(rows.flatMap((r) => (r.packageId ? [r.packageId] : [])))];
  const [cuts, packages] = await Promise.all([
    db.episodeCut.findMany({ where: { id: { in: cutIds } }, select: { id: true, durationMs: true, episode: { select: { id: true, channelId: true, episodeCapUsd: true, channel: { select: { id: true, slug: true, name: true } } } } } }),
    db.videoPackage.findMany({ where: { id: { in: packageIds } }, select: { id: true, thumbnailAssetId: true } }),
  ]);
  const cutOf = new Map(cuts.map((c) => [c.id, c]));
  const thumbOf = new Map(packages.map((p) => [p.id, p.thumbnailAssetId ? mediaUrl(p.thumbnailAssetId) : null]));
  // Each episode once: its newest publication.
  const seen = new Set<string>();
  const newest = rows.filter((r) => {
    const ep = cutOf.get(r.episodeCutId!)?.episode.id;
    if (!ep || seen.has(ep)) return false;
    seen.add(ep);
    return true;
  });
  const costs = await loadEpisodeCosts(
    db,
    newest.map((r) => cutOf.get(r.episodeCutId!)!.episode),
  );
  // The pilot of each channel: its first episode published (or, with none yet, the one going out now).
  const firstOut = new Map<string, { episodeId: string; at: number }>();
  for (const r of rows) {
    if (r.status !== 'PUBLISHED') continue;
    const ep = cutOf.get(r.episodeCutId!)!.episode;
    const at = (r.uploadedAt ?? r.createdAt).getTime();
    const was = firstOut.get(ep.channelId);
    if (!was || at < was.at) firstOut.set(ep.channelId, { episodeId: ep.id, at });
  }
  const items = newest.map((r): EpisodeOutView => {
    const c = cutOf.get(r.episodeCutId!)!;
    const p = publicationView(r, now);
    const first = firstOut.get(c.episode.channelId);
    return {
      episodeId: c.episode.id,
      href: `/episodes/${c.episode.id}`,
      channel: c.episode.channel,
      pilot: first ? first.episodeId === c.episode.id : true,
      title: r.title,
      thumbnailUrl: r.packageId ? (thumbOf.get(r.packageId) ?? null) : null,
      durationMs: c.durationMs,
      status: p.status,
      privacy: p.privacy,
      publishAt: p.publishAt,
      uploadedAt: p.uploadedAt,
      url: p.url,
      line: outLine(c.durationMs, p),
      cost: costs.get(c.episode.id)!,
    };
  });
  const ahead = (i: EpisodeOutView) => i.status !== 'PUBLISHED' || (i.publishAt !== null && new Date(i.publishAt).getTime() > now.getTime());
  const when = (i: EpisodeOutView) => new Date(i.publishAt ?? i.uploadedAt ?? 0).getTime();
  return {
    next: items.filter(ahead).sort((a, b) => (a.publishAt ? when(a) : 0) - (b.publishAt ? when(b) : 0)),
    out: items.filter((i) => !ahead(i)).sort((a, b) => when(b) - when(a)),
  };
}
