import { CHANNEL_GUIDE_EVENTS, DEFAULT_TARGET_MINUTES, HISTORY_ECONOMICS_PROFILE, SCRIPT_STYLE_PROFILES, formatOf, productionMinutes, type AutonomyLevel, type ChannelFormat, type ChannelGuideRef, type ChannelProfile, type ChannelStyleGuideContent, type MinuteRange, type ProjectChannelGuideView, type ScriptStyleProfile } from '@docengine/core';
import type { ChannelStyleGuide, Database, Prisma, Tx } from '@docengine/database';
import { ChannelConfigError, notFound } from './errors.ts';
import { guideContent } from './guide.ts';

/**
 * The one place a production's channel configuration is resolved. A project
 * bound to a channel is pinned to the guide version that was the channel's
 * newest when it was bound, with that version's default format, and every
 * stage reads that version (its script style, rules, visual style and
 * profile) until someone adopts a newer one: a guide edit never changes work
 * in progress, and a finished video names the version it was made with. A
 * project bound before pinning existed is not pinned and reads the channel's
 * newest version, as it always did; a project in no channel reads the
 * defaults (History & Economics as made before profiles). Nothing here falls
 * back silently: a version that cannot be read, a pin to another channel's
 * guide or an unknown format is an error naming the project.
 */

type Db = Database | Tx;
const isClient = (db: Db): db is Database => '$transaction' in db;
const inTx = <T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> => (isClient(db) ? db.$transaction(fn) : fn(db));
const json = (v: unknown) => v as Prisma.InputJsonValue;

export { CHANNEL_GUIDE_EVENTS };

/**
 * The channel's row: LIVE studio settings, not versioned and not pinned. A
 * person changes them at any time and the change acts on what happens next
 * (the autonomy level on the next gate, the voice on the next narration, the
 * target minutes on the next pitch, and the target of the next idea's project
 * in a channel without a guide). The pinned guide version (`guide`,
 * `profile`, `format`) is everything else.
 */
export interface ResolvedChannel {
  id: string;
  slug: string;
  name: string;
  niche: string | null;
  autonomyLevel: AutonomyLevel;
  /** The voice the channel narrates with (live; the narration records the voice version it used). */
  voiceProfileFamilyId: string | null;
  /** The length the Ideas agent pitches (live). An approved idea's project follows its format's minutes; in a channel without a guide it takes this length as its own target. */
  targetMinutesMin: number;
  targetMinutesMax: number;
}

export interface ResolvedGuide {
  id: string;
  version: number;
  content: ChannelStyleGuideContent;
}

/** Everything a stage needs to know about the channel a production is made for. */
export interface ChannelConfig {
  /** Null: the project belongs to no channel. Its fields are live settings (ResolvedChannel). */
  channel: ResolvedChannel | null;
  /** The guide version read (pinned, else the channel's newest; null: no channel, or a channel without a guide). */
  guide: ResolvedGuide | null;
  /** The guide's profile; the defaults without a guide. */
  profile: ChannelProfile;
  /** The production's format: the project's (fixed when it was pinned), else the profile's default. */
  format: ChannelFormat;
  /** How long this production runs: a single film's total, or one story of an anthology (productionMinutes). */
  minutes: MinuteRange;
  /** True: `guide` is the version the project is pinned to; false: the channel's newest (not pinned), or none. */
  pinned: boolean;
}

/** The script style of a configuration: its guide's (validated when the guide was read); without a guide, DOCUMENTARY (the pipeline as it was). */
export function configScriptStyle(config: Pick<ChannelConfig, 'guide'>): ScriptStyleProfile {
  return SCRIPT_STYLE_PROFILES[config.guide?.content.scriptStyle ?? 'DOCUMENTARY'];
}

const channelSelect = { id: true, slug: true, name: true, niche: true, autonomyLevel: true, voiceProfileFamilyId: true, targetMinutesMin: true, targetMinutesMax: true } as const;
const newestGuide = (db: Db, channelId: string) => db.channelStyleGuide.findFirst({ where: { channelId }, orderBy: { version: 'desc' } });

/** A format key that the profile does not have is an error naming who asked for it, never the default format. */
function formatFor(profile: ChannelProfile, key: string | null, who: string): ChannelFormat {
  if (key !== null && !profile.editorial.formats.some((f) => f.key === key)) throw new ChannelConfigError(`${who}: its format "${key}" is not one of the guide's formats (${profile.editorial.formats.map((f) => f.key).join(', ')})`);
  return formatOf(profile, key);
}

function configOf(channel: ResolvedChannel | null, row: ChannelStyleGuide | null, formatKey: string | null, pinned: boolean, who: string): ChannelConfig {
  const guide = row ? { id: row.id, version: row.version, content: guideContent(row) } : null;
  const profile = guide?.content.profile ?? HISTORY_ECONOMICS_PROFILE;
  const format = formatFor(profile, formatKey, who);
  return { channel, guide, profile, format, minutes: productionMinutes(format), pinned };
}

/**
 * A project's channel configuration: its channel, the guide version it is
 * pinned to (else the channel's newest), that version's profile and the
 * project's format. Every stage that reads a channel guide for a project
 * reads it here.
 */
export async function resolveChannelConfig(db: Db, projectId: string): Promise<ChannelConfig> {
  const project = await db.project.findUnique({ where: { id: projectId }, select: { slug: true, channelGuideId: true, format: true, channel: { select: channelSelect } } });
  if (!project) throw notFound('Project', projectId);
  const who = `Project ${project.slug}`;
  if (!project.channel) {
    if (project.channelGuideId) throw new ChannelConfigError(`${who} is pinned to a channel guide version but belongs to no channel`);
    return configOf(null, null, project.format, false, who);
  }
  if (project.channelGuideId) {
    const row = await db.channelStyleGuide.findUnique({ where: { id: project.channelGuideId } });
    if (!row || row.channelId !== project.channel.id) throw new ChannelConfigError(`${who} is pinned to a guide version that is not one of ${project.channel.name}'s`);
    return configOf(project.channel, row, project.format, true, who);
  }
  return configOf(project.channel, await newestGuide(db, project.channel.id), project.format, false, who);
}

/**
 * A channel's configuration outside any production: its newest guide version.
 * The Ideas agent pitches for the channel as it is now; an idea's project is
 * pinned when it starts.
 */
export async function channelConfigById(db: Db, channelId: string): Promise<ChannelConfig> {
  const channel = await db.channel.findUnique({ where: { id: channelId }, select: channelSelect });
  if (!channel) throw notFound('Channel', channelId);
  return configOf(channel, await newestGuide(db, channelId), null, false, `Channel ${channel.slug}`);
}

/**
 * The target length of a project created without one of its own: its format's minutes while it is pinned (a single
 * film's total, one story of an anthology), else the defaults. Nothing for a project with a target of its own.
 */
function followedTarget(project: { targetMinutesExplicit: boolean }, format: ChannelFormat | null): { targetMinutesMin: number; targetMinutesMax: number } | Record<string, never> {
  if (project.targetMinutesExplicit) return {};
  if (!format) return { targetMinutesMin: DEFAULT_TARGET_MINUTES.min, targetMinutesMax: DEFAULT_TARGET_MINUTES.max };
  const m = productionMinutes(format);
  return { targetMinutesMin: Math.max(1, Math.floor(m.min)), targetMinutesMax: Math.max(1, Math.ceil(m.max)) };
}

/**
 * The minutes a production's research and story mining are sized for: its format's (productionMinutes), or the
 * project's own target when it set a longer one (a longer film needs more sources and story units). Never fewer than
 * its format's, so a production of a 15-minute format (History & Economics, every project in no channel) is sized in
 * full, as it always was, whatever its own target.
 */
export function sizingMinutes(format: MinuteRange, project: { targetMinutesExplicit: boolean; targetMinutesMin: number; targetMinutesMax: number }): MinuteRange {
  return project.targetMinutesExplicit && project.targetMinutesMax > format.max ? { min: project.targetMinutesMin, max: project.targetMinutesMax } : format;
}

/** How a binding pins (pinProjectGuide, and the channel service's setProjectChannel, which passes them on). */
export interface PinOptions {
  /**
   * Channel isolation for anthology episodes (docs/design/ANTHOLOGY_EPISODES.md §3.1; EPISODES_ENABLED): a single film
   * (kind FILM) is never pinned to a guide version that would make it in the ANTHOLOGY format. Only the episode's
   * Director makes anthology productions, with their kind and format set at insert. Off (the default): pinned as
   * before episodes.
   */
  refuseAnthologyFilm?: boolean;
}

/** Why a single film is not made with a channel's guide version (PinOptions.refuseAnthologyFilm). */
export function anthologyFilmRefusal(channelName: string, projectSlug: string, version: number): string {
  return `${channelName} makes anthology episodes: project ${projectSlug}, a single film, is not made with its guide v${version} (an anthology's stories are made only by the channel's episodes)`;
}

/**
 * Pins a project that is in a channel but not pinned to the channel's newest
 * guide version, and fixes its format (the project's own, else that version's
 * default format); a project in no channel is unpinned. Called when a project
 * is bound to a channel: a project already pinned to one of its channel's
 * versions keeps it (moving it on is adoptLatestGuide's job). The version must
 * be readable and have the format, so a bind that could only fail later fails
 * here. Run it in the binding's transaction (pass the transaction as `db`).
 * With `refuseAnthologyFilm`, a single film whose format there would be the
 * anthology is refused (409). Returns the version pinned (null: no channel,
 * or a channel without a guide).
 */
export async function pinProjectGuide(db: Db, projectId: string, opts: PinOptions = {}): Promise<ChannelGuideRef | null> {
  const project = await db.project.findUnique({ where: { id: projectId }, select: { slug: true, kind: true, format: true, targetMinutesExplicit: true, channelGuide: { select: { id: true, version: true, channelId: true } }, channel: { select: { id: true, slug: true, name: true } } } });
  if (!project) throw notFound('Project', projectId);
  if (project.channel && project.channelGuide?.channelId === project.channel.id) return { id: project.channelGuide.id, version: project.channelGuide.version };
  const newest = project.channel ? await newestGuide(db, project.channel.id) : null;
  if (!project.channel || !newest) {
    const target = followedTarget(project, null);
    if (project.channelGuide || Object.keys(target).length) await db.project.update({ where: { id: projectId }, data: { channelGuideId: null, ...target } });
    return null;
  }
  const format = formatFor(guideContent(newest).profile, project.format, `Project ${project.slug} cannot be pinned to ${project.channel.name}'s guide v${newest.version}`);
  if (opts.refuseAnthologyFilm && project.kind === 'FILM' && format.key === 'ANTHOLOGY') throw new ChannelConfigError(anthologyFilmRefusal(project.channel.name, project.slug, newest.version));
  await db.project.update({ where: { id: projectId }, data: { channelGuideId: newest.id, format: format.key, ...followedTarget(project, format) } });
  await db.projectEvent.create({
    data: {
      projectId,
      type: CHANNEL_GUIDE_EVENTS.PINNED,
      message: `Made with ${project.channel.name}'s guide v${newest.version} as a ${format.label.toLowerCase()} (pinned when the channel was set)`,
      data: json({ channel: project.channel.slug, guideId: newest.id, version: newest.version, format: format.key }),
    },
  });
  return { id: newest.id, version: newest.version };
}

export interface AdoptedGuide {
  /** The version the project was pinned to before (null: it was not pinned). */
  previous: ChannelGuideRef | null;
  guide: ChannelGuideRef;
  /** False: the project was already pinned to the newest version (nothing changed, nothing recorded). */
  changed: boolean;
}

/**
 * Moves a project to its channel's newest guide version: the only way a
 * pinned project's guide changes. The project keeps its format (an unpinned
 * project's is fixed now, from the version it reads): the newest version
 * must be readable and have it, so a newer version with another default
 * format never changes what the project is. The move is a project event
 * naming who made it. The work already made keeps the version it records;
 * what is made from now on reads the new one. With `refuseAnthologyFilm`, as
 * pinProjectGuide: a single film the move would pin in the anthology format
 * is refused (409), and nothing changes; a film already pinned to the newest
 * version is left as it is.
 */
export async function adoptLatestGuide(db: Db, projectId: string, actor: string, opts: PinOptions = {}): Promise<AdoptedGuide> {
  return inTx(db, async (tx) => {
    // The project's row lock: a binding or another adoption of the same project waits for this one.
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM projects WHERE id = ${projectId}::uuid FOR UPDATE`;
    if (!locked.length) throw notFound('Project', projectId);
    const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true, kind: true, format: true, targetMinutesExplicit: true, channelGuideId: true, channel: { select: { id: true, slug: true, name: true } } } });
    if (!project.channel) throw new ChannelConfigError(`Project ${project.slug} is in no channel: it has no guide to adopt`);
    const newest = await newestGuide(tx, project.channel.id);
    if (!newest) throw new ChannelConfigError(`Channel ${project.channel.slug} has no style guide`);
    const current = project.channelGuideId ? await tx.channelStyleGuide.findUnique({ where: { id: project.channelGuideId } }) : newest;
    if (!current || current.channelId !== project.channel.id) throw new ChannelConfigError(`Project ${project.slug} is pinned to a guide version that is not one of ${project.channel.name}'s`);
    const previous = project.channelGuideId ? { id: current.id, version: current.version } : null;
    const guide = { id: newest.id, version: newest.version };
    if (previous?.id === newest.id) return { previous, guide, changed: false };
    // The format the project is made in now: its own, else the default of the version it reads.
    const format = project.format ?? formatOf(guideContent(current).profile, null).key;
    const adopted = formatFor(guideContent(newest).profile, format, `Project ${project.slug} cannot adopt ${project.channel.name}'s guide v${newest.version}`);
    if (opts.refuseAnthologyFilm && project.kind === 'FILM' && adopted.key === 'ANTHOLOGY') throw new ChannelConfigError(anthologyFilmRefusal(project.channel.name, project.slug, newest.version));
    await tx.project.update({ where: { id: projectId }, data: { channelGuideId: newest.id, format, ...followedTarget(project, adopted) } });
    await tx.projectEvent.create({
      data: {
        projectId,
        type: CHANNEL_GUIDE_EVENTS.ADOPTED,
        message: previous ? `Moved from ${project.channel.name}'s guide v${previous.version} to v${newest.version}` : `Pinned to ${project.channel.name}'s guide v${newest.version} (it read the newest version until now)`,
        data: json({ actor, channel: project.channel.slug, from: previous, to: guide }),
      },
    });
    return { previous, guide, changed: true };
  });
}

/** Where a project stands with its channel's guide versions: pinned, read, newest, and whether adopting would change anything. */
export async function projectGuideStatus(db: Db, projectId: string): Promise<ProjectChannelGuideView> {
  const project = await db.project.findUnique({ where: { id: projectId }, select: { channelGuide: { select: { id: true, version: true } }, channel: { select: { id: true, slug: true, name: true } } } });
  if (!project) throw notFound('Project', projectId);
  const latest = project.channel ? await db.channelStyleGuide.findFirst({ where: { channelId: project.channel.id }, orderBy: { version: 'desc' }, select: { id: true, version: true } }) : null;
  const pinned = project.channelGuide;
  return { projectId, channel: project.channel, pinned, effective: pinned ?? latest, latest, adoptable: latest !== null && pinned?.id !== latest.id };
}
