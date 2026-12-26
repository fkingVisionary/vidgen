import type { DeliveryEmotion } from '@docengine/core';
import type { Database, Tx } from '@docengine/database';
import { ConflictError, NotFoundError } from '@docengine/pipeline';
import { createVisualCatalog } from '@docengine/providers';
import { InputError, loadStoryboard, versionFacts, type LoadedStoryboard } from '@docengine/storyboard';
import { spineCharacters } from '@docengine/voice';
import { projectGuide, type EffectiveGuide } from '../channel/service.ts';
import { onScreenTextOf, stagesCharts, stagesMaps, visualPolicy } from '../visual-policy.ts';
import { storyCast } from './plan.ts';
import { tileShots } from './spec.ts';
import { askedOf } from '../cast/asked.ts';
import type { NarrationCharacters } from './narrator.ts';
import { guardOfReport, type StoryRecord } from './story-keys.ts';
import type { CastIndex, ShotInput, StageWord, SubjectInput } from './types.ts';
import { sameWord, writtenOf } from './written.ts';

/**
 * What a render of one storyboard version is planned from, read from the
 * database: the version (its shots on the narration clock, its subjects,
 * the beats' functions), the narration's words of its pinned assembly with
 * their ids (the storyboard's own spine), the project's channel guide and
 * the channel's cast library index (without the channel's presenter: it is
 * never cast in a story scene). Shared by the job and the estimate.
 */

type Db = Database | Tx;

export interface RenderInputs {
  storyboard: LoadedStoryboard;
  guide: EffectiveGuide;
  shots: ShotInput[];
  subjects: SubjectInput[];
  words: StageWord[];
  cast: CastIndex;
  /** Sourced images attached to shots: public-dir path → media asset. */
  sourced: Map<string, { assetId: string; storageKey: string }>;
  /** The delivery emotion of each spine block of the narration, in order (the narrator's rest face: a somber story's is not a grin). */
  emotions: DeliveryEmotion[];
  notes: string[];
  /**
   * The narration's characters on its clock, where its voice timed them (a sample's takes; a storyboard's, its pinned
   * assembly's takes through its spine, spineCharacters): the lively narrator's mouth closes on their bilabials
   * (SW-031; read only with narrator.mouth 'lively'). Absent or null: words only.
   */
  characters?: NarrationCharacters | null;
  /**
   * KEYGUARD-1 (KI-895): what the story's keys are decided from, as the database has it: the project, and what each of
   * its last finished renders recorded of its keys (decideStoryKeys). `cast` is the channel's whole library here; the
   * render and the estimate scope it to the story's own rows. Absent on a sample's inputs (a sample keeps plain keys).
   */
  story?: { projectId: string; records: StoryRecord[] };
}

/**
 * What a render renders (the job's RenderRun reads only this): its inputs, its narration as one audio file, and how
 * its progress lines and its video name it. A storyboard version's (job.ts) or a channel's sample's (sample/render.ts).
 */
export interface RenderSource {
  inputs: Omit<RenderInputs, 'storyboard'>;
  /** What is rendered, in its progress lines and its summary: "storyboard v3", "the sample". */
  what: string;
  /** The narration the inputs are timed on, as one audio file. */
  narration: () => Promise<{ bytes: Uint8Array; mimeType: string; mock: boolean }>;
  /** The finished MP4's metadata (beside the render's id and the music's attributions). */
  metadata: Record<string, unknown>;
  /** The voice assembly a story's inputs are timed on (KI-982: its kept sound names it); absent for a sample. */
  voiceAssemblyId?: string;
}

/** The delivery emotion of the spine block heard over a time (the narration clock): the block under it, else the nearest one before it; null with no block. */
export function emotionAt(blocks: readonly { startMs: number; endMs: number; emotion: DeliveryEmotion }[], ms: number): DeliveryEmotion | null {
  const under = blocks.find((b) => ms >= b.startMs && ms < b.endMs);
  if (under) return under.emotion;
  const before = blocks.filter((b) => b.endMs <= ms).at(-1);
  return before?.emotion ?? blocks[0]?.emotion ?? null;
}

/**
 * The channel's cast library as an index: APPROVED items only (Revision 2 —
 * an item is reused only once it passed the asset QA; drafts, rejected and
 * retired items are regenerated or avoided).
 */
export async function castIndex(db: Db, channelId: string): Promise<CastIndex> {
  const [characters, props, sets] = await Promise.all([
    db.castCharacter.findMany({ where: { channelId, status: 'APPROVED' }, include: { poses: { where: { status: 'APPROVED' }, select: { poseKey: true, qa: true }, orderBy: { createdAt: 'asc' } } }, orderBy: { key: 'asc' } }),
    db.castProp.findMany({ where: { channelId, status: 'APPROVED' }, orderBy: { key: 'asc' } }),
    db.castSet.findMany({ where: { channelId, status: 'APPROVED' }, orderBy: { key: 'asc' } }),
  ]);
  // KI-966: a person asked for again brings every pose of theirs with them.
  const asked = [
    ...characters.flatMap((c) => {
      const all = !!askedOf(c.qa);
      const poses = c.poses.filter((p) => all || askedOf(p.qa)).map((p) => ({ kind: 'pose' as const, key: `${c.key}/${p.poseKey}` }));
      return all ? [{ kind: 'character' as const, key: c.key }, ...poses] : poses;
    }),
    ...props.filter((p) => askedOf(p.qa)).map((p) => ({ kind: 'prop' as const, key: p.key })),
    ...sets.filter((s) => askedOf(s.qa)).map((s) => ({ kind: 'set' as const, key: s.key })),
  ];
  return {
    ...(asked.length ? { asked } : {}),
    characters: characters.map((c) => ({ key: c.key, name: c.name, description: [c.genericFigure ?? c.description, c.costume ? `costume: ${c.costume}` : null, c.features ? `features: ${c.features}` : null].filter(Boolean).join('; '), basis: c.basis, nameLabel: c.nameLabel, poses: c.poses.map((p) => p.poseKey) })),
    props: props.map((p) => ({ key: p.key, name: p.name, description: p.description })),
    sets: sets.map((s) => ({ key: s.key, name: s.name, description: s.description })),
  };
}

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg' };

/**
 * How many of a story's last finished renders are read for what they recorded of its keys (KI-895): they agree, but
 * for a render made with the switch off.
 */
const STORY_RECORDS = 3;

export async function loadRenderInputs(db: Db, a: { projectId: string; storyboardId: string; version: number }): Promise<RenderInputs> {
  const storyboard = await loadStoryboard(db, a.storyboardId);
  if (!storyboard || storyboard.row.projectId !== a.projectId) throw new NotFoundError('Storyboard', a.storyboardId);
  if (storyboard.row.version !== a.version) throw new ConflictError(`Storyboard ${a.storyboardId} is v${storyboard.row.version}, not v${a.version}`);
  const guide = await projectGuide(db, a.projectId);
  if (!guide) throw new ConflictError('The project belongs to no channel: set its channel (its style guide, cast and music profile) before rendering');
  let facts;
  try {
    facts = await versionFacts(db, storyboard.row, { catalog: createVisualCatalog(), profile: storyboard.content.inputs.profile });
  } catch (err) {
    throw err instanceof InputError ? new ConflictError(`Storyboard v${storyboard.row.version} cannot be rendered: ${err.message}`) : err;
  }
  // The captions show each word as the script writes it, with its punctuation (SW-031); everything else reads the bare word.
  const written = new Map<number, string>();
  for (const b of facts.spine.blocks) {
    const own = facts.spine.words.filter((w) => w.blockKey === b.key);
    writtenOf(b.block.text, own).forEach((t, i) => {
      const w = own[i]!;
      const x = sameWord(w.text, t);
      if (x && x !== w.text) written.set(w.index, x);
    });
  }
  const words: StageWord[] = facts.spine.words.map((w) => ({ id: `w${w.index}`, text: w.text, startMs: w.startMs, endMs: w.endMs, ...(written.has(w.index) ? { written: written.get(w.index)! } : {}) }));
  const blocks = facts.spine.blocks.map((b) => ({ startMs: b.startMs, endMs: b.endMs, emotion: b.block.delivery.emotion, emphasis: b.block.delivery.emphasis }));
  const beats = new Map(storyboard.planned.beats.map((b) => [b.key, b]));
  const rows = new Map(storyboard.row.shots.map((s) => [s.shotKey, s]));
  const selected = [...new Set(storyboard.row.shots.map((s) => s.selectedAssetId).filter((x): x is string => !!x))];
  const assets = selected.length ? await db.mediaAsset.findMany({ where: { id: { in: selected }, kind: { in: ['IMAGE', 'DOCUMENT'] }, mimeType: { in: Object.keys(EXT) } } }) : [];
  const sourced = new Map<string, { assetId: string; storageKey: string }>();
  const shots: ShotInput[] = [];
  for (const s of storyboard.planned.shots) {
    if (s.startMs === null || s.endMs === null) continue;
    const beat = beats.get(s.beatKey);
    const assetId = rows.get(s.key)?.selectedAssetId ?? null;
    const asset = assetId ? assets.find((x) => x.id === assetId) : undefined;
    const path = asset ? `sourced/${asset.id}.${EXT[asset.mimeType]}` : null;
    if (asset && path) sourced.set(path, { assetId: asset.id, storageKey: asset.storageKey });
    shots.push({
      key: s.key,
      sectionKey: s.sectionKey,
      startMs: s.startMs,
      endMs: s.endMs,
      treatment: s.treatment,
      infoClass: s.infoClass,
      spec: s.direction,
      subjects: s.subjects,
      beatFunctions: beat?.stored.functions ?? [],
      beatTitle: beat?.content.title ?? null,
      beatKey: s.beatKey,
      emotion: emotionAt(blocks, (s.startMs + s.endMs) / 2),
      // The stressed words of the blocks heard over the shot (the narrator's modes, SW-042).
      emphasis: blocks.filter((b) => b.startMs < s.endMs! && b.endMs > s.startMs!).flatMap((b) => b.emphasis.map((e) => ({ text: e.text, level: e.level }))),
      sourcedImage: path,
    });
  }
  if (!shots.length) throw new ConflictError(`Storyboard v${storyboard.row.version} has no shot timed on the narration`);
  const tiled = tileShots(shots);
  // A text/motion treatment may be a chapter card only when it opens its section (Revision 2), and never on a channel
  // that draws no words on the picture (PILOT-FIX-4).
  const cards = onScreenTextOf(guide.content) !== 'none';
  // A map is a scene in its painted map set where the channel stages its maps (PILOT-FIX-5a), never the schematic template.
  const maps = !stagesMaps(guide.content);
  // A chart, a diagram or a timeline is a scene with its people where the channel stages them (PILOT-FIX-6, KI-646),
  // never the chart or timeline template (words on the picture).
  const charts = !stagesCharts(guide.content);
  tiled.shots.forEach((s, i) => {
    s.opener = i === 0 || tiled.shots[i - 1]!.sectionKey !== s.sectionKey;
    if (!cards) s.cards = false;
    if (!maps) s.maps = false;
    if (!charts) s.charts = false;
  });
  return {
    storyboard,
    guide,
    shots: tiled.shots,
    subjects: storyboard.planned.subjects.map((x) => ({ key: x.key, spec: x.spec })),
    words,
    cast: storyCast(await castIndex(db, guide.channelId), visualPolicy(guide.content.profile)),
    sourced,
    emotions: blocks.map((b) => b.emotion),
    notes: tiled.notes,
    // The voice's character timings on the spine's clock, as the sample's are on its narration's (KI-356).
    characters: spineCharacters(facts.spine.narration),
    // What the story's last finished renders recorded of its keys (KI-895): a story with none is a new one.
    story: { projectId: a.projectId, records: (await db.animationRender.findMany({ where: { projectId: a.projectId, status: 'SUCCEEDED' }, orderBy: { finishedAt: 'desc' }, take: STORY_RECORDS, select: { report: true } })).map((r) => guardOfReport(r.report)) },
  };
}

/** Shots grouped by section, in order: one choreographer call each. */
export function sections(shots: readonly ShotInput[]): { key: string; shots: ShotInput[] }[] {
  const out: { key: string; shots: ShotInput[] }[] = [];
  for (const s of shots) {
    const last = out[out.length - 1];
    if (last && last.key === s.sectionKey) last.shots.push(s);
    else if (out.some((x) => x.key === s.sectionKey)) out.find((x) => x.key === s.sectionKey)!.shots.push(s);
    else out.push({ key: s.sectionKey, shots: [s] });
  }
  return out;
}

/**
 * Shots per choreographer call. A whole section in one call (18 shots in the
 * Tulip opening) ran past the output budget and was cut off; a call of at
 * most this many shots stays well inside it.
 */
export const CHOREOGRAPHY_SHOTS_PER_CALL = 5;

/** The choreographer's calls: each section split into runs of at most `max` shots ("A", or "A.1", "A.2", …). */
export function callGroups(shots: readonly ShotInput[], max = CHOREOGRAPHY_SHOTS_PER_CALL): { key: string; shots: ShotInput[] }[] {
  return sections(shots).flatMap((s) => {
    if (s.shots.length <= max) return [s];
    const n = Math.ceil(s.shots.length / max);
    const size = Math.ceil(s.shots.length / n);
    return Array.from({ length: n }, (_, i) => ({ key: `${s.key}.${i + 1}`, shots: s.shots.slice(i * size, (i + 1) * size) }));
  });
}
