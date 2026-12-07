import type { CastQaRecord } from '@docengine/core';
import type { Database } from '@docengine/database';
import { RUNWARE_MODELS, type ProviderSet } from '@docengine/providers';
import sharp from 'sharp';
import { getEffectiveGuide } from '../channel/service.ts';
import { CastBudgetError, CastLibrary, type TrialItem } from '../cast/service.ts';
import { benchCap, type BenchCap } from './cap.ts';

/**
 * The drawing model comparison (MODEL-1): the same people, poses and places
 * of a story drawn by each candidate image model, as the library would draw
 * them now (CastLibrary.trial: the same words, style anchor, references,
 * key-out and drawing check, once each, no retry), so the owner can see side
 * by side which model draws the channel's pictures best before any switch.
 * Nothing is stored in the library: the pictures are the run's files, and
 * the library's rows, files and guide are left as they are.
 *
 * A pose is drawn from the same model's drawing of the person (as the library
 * would after a switch). Each model's drawings run in their own lane, the
 * lanes side by side, all under one cap: before a paid call its estimate must
 * fit what every lane has spent (a call without a price is never made).
 */

/** The image models compared: the one in use first, then the candidates (each must have a price row). */
export const MODEL_TRIAL_MODELS = ['runware:400@4', 'bfl:flux@3-image-klein', 'bfl:flux@3.1-image', 'bytedance:seedream@5.5'] as const;

/** What is drawn: a channel's people (each with poses) and places, as its library names them, in a story's period. */
export interface ModelTrialFixture {
  channel: string;
  /** The period the anchors and the check are chosen by (a modern story: the modern anchors). */
  period: string;
  people: readonly { key: string; label: string; poses: readonly { key: string; label: string }[] }[];
  sets: readonly { key: string; label: string }[];
}

/**
 * Story 1 (the Västberga helicopter robbery, Stockholm, 2009): the crew member who came out with helicopters round
 * him, three more people with a pose each that asks for hands, and two places of the story.
 */
export const SAY_WHAT_MODEL_TRIAL: ModelTrialFixture = {
  channel: 'say-what',
  period: 'Stockholm, Sweden, 2009',
  people: [
    { key: 'the-police-helicopter-crews-at-myttinge-1', label: 'Crew member 1', poses: [{ key: 'holding-scale-boxes', label: 'holding boxes' }] },
    { key: 'the-police-helicopter-crews-at-myttinge-2', label: 'Crew member 2', poses: [{ key: 'arms-folded', label: 'arms folded' }] },
    { key: 'the-pilot', label: 'The pilot', poses: [{ key: 'at-controls', label: 'at the controls' }] },
    { key: 'stockholm-police-officer-1', label: 'Police officer', poses: [{ key: 'phone-to-ear', label: 'phone to ear' }] },
  ],
  sets: [
    { key: 'set-myttinge-hangar-stage-with-one-big', label: 'The Myttinge hangar' },
    { key: 'set-depot-cutaway-counting-centre-in-the', label: 'The cash depot, cut away' },
  ],
};

/** The number of pictures (and drawing checks) a run makes per model. */
export const trialPicturesPerModel = (f: ModelTrialFixture): number => f.people.reduce((n, p) => n + 1 + p.poses.length, 0) + f.sets.length;

export interface ModelTrialOptions {
  db: Database;
  providers: ProviderSet;
  runId: string;
  /** Stores one of the run's files (a path inside the run: <model>/<item>.png) as soon as it is drawn. */
  save: (path: string, bytes: Uint8Array, contentType: 'image/png' | 'image/jpeg') => Promise<void>;
  maxCostUsd: number;
  models?: readonly string[];
  fixture?: ModelTrialFixture;
  /** The drawing check's model (ANIMATION_QA_MODEL). */
  qaModel?: string;
  signal?: AbortSignal;
  onProgress?: (p: ModelTrialProgress) => void;
}

/** One cell of the grid: a model's drawing of one item. */
export interface ModelTrialCell {
  model: string;
  /** Its row: the item's id in the run (crew-1, crew-1/arms-folded, set:hangar). */
  item: string;
  label: string;
  kind: TrialItem['kind'];
  /** PASSED / FAILED its drawing check; UNCHECKED: no check could be made; ERROR: no picture (the error says why); SKIPPED: the cap or a stop left it undrawn. */
  status: 'PASSED' | 'FAILED' | 'UNCHECKED' | 'ERROR' | 'SKIPPED';
  /** Why the check failed it. */
  reasons: string[];
  /** What the check noted, passed or not. */
  issues: string[];
  costUsd: number | null;
  /** What the model could not take (its seed, a negative prompt), a resize. */
  notes: string[];
  /** The run's files: a small JPEG to look at, the picture as painted, and a person keyed out of its white. */
  files: { preview: string; original: string; sprite: string | null } | null;
  error: string | null;
  /** A pose drawn from its person's drawing by the same model, which failed its check. */
  fromFailedBase?: boolean;
}

export interface ModelTrialProgress {
  spentUsd: number;
  cells: ModelTrialCell[];
  notes: string[];
}

export interface ModelTrialResult extends ModelTrialProgress {
  channel: string;
  guideVersion: number;
  period: string;
  models: { model: string; label: string; pictures: number; passed: number; failed: number; unchecked: number; errors: number; costUsd: number }[];
}

const PREVIEW_SIDE = 512;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
/** A model's folder name (bfl:flux@3.1-image → bfl-flux-3.1-image). */
export const modelSlug = (model: string) => model.replace(/[^A-Za-z0-9.-]+/g, '-').replace(/^-+|-+$/g, '');

/** What the check said of a drawing: why it failed, and what it noted. */
function verdictOf(qa: CastQaRecord): { reasons: string[]; issues: string[] } {
  const last = qa.attempts.at(-1);
  return { reasons: last?.reasons ?? [], issues: last?.vision?.issues ?? [] };
}

/**
 * The comparison, run: each model's lane draws the fixture's people, their poses (from that model's drawing of the
 * person) and places, under one cap over every lane. A drawing that fails (an error, a refusal) is a cell with its
 * error; a stop (the signal) ends the run with what is drawn so far.
 */
export async function runModelTrial(o: ModelTrialOptions): Promise<ModelTrialResult> {
  const fixture = o.fixture ?? SAY_WHAT_MODEL_TRIAL;
  const models = [...(o.models ?? MODEL_TRIAL_MODELS)];
  const guide = await getEffectiveGuide(o.db, fixture.channel);
  const notes: string[] = [];
  const cells: ModelTrialCell[] = [];
  const lanes = new Map<string, BenchCap>();
  const spent = () => [...lanes.values()].reduce((n, l) => n + l.spent(), 0);
  const progress = () => o.onProgress?.({ spentUsd: spent(), cells: cells.slice(), notes: notes.slice() });
  for (const model of models) {
    const price = o.providers.image.estimateCostUsd({ width: 1024, height: 1024, model });
    if (price.usd === null && !o.providers.image.info.mock) throw new Error(`No price is known for the image model ${model} (${price.source}): it is never bought`);
    lanes.set(model, benchCap(o.db, o.providers, o.maxCostUsd, o.runId, 'modelTrial'));
  }

  const lane = async (model: string) => {
    const cap = lanes.get(model)!;
    // One cap over every lane: a call's estimate must fit what all of them have spent (checked and counted in one tick).
    const budget = (slot: 'image' | 'ai', usd: number | null) => (usd !== null && spent() + usd > o.maxCostUsd + 1e-9 ? Promise.resolve(false) : cap.budget(slot, usd));
    const library = await CastLibrary.forChannel({ db: o.db, providers: o.providers, callProvider: cap.call, budget, period: fixture.period, guide, ...(o.qaModel ? { qaModel: o.qaModel } : {}), ...(o.signal ? { signal: o.signal } : {}) }, fixture.channel);
    const draw = async (id: string, label: string, item: TrialItem, base?: { bytes: Uint8Array; failed: boolean }): Promise<Uint8Array | null> => {
      const cell: ModelTrialCell = { model, item: id, label, kind: item.kind, status: 'SKIPPED', reasons: [], issues: [], costUsd: null, notes: [], files: null, error: null, ...(base?.failed ? { fromFailedBase: true } : {}) };
      cells.push(cell);
      if (o.signal?.aborted) {
        cell.error = 'the run was stopped';
        return null;
      }
      try {
        const d = await library.trial(item, model, base ? { base: base.bytes } : {});
        const name = id.replace(/[^A-Za-z0-9.-]+/g, '-');
        const original = `${modelSlug(model)}/${name}.png`;
        const preview = `${modelSlug(model)}/${name}.jpg`;
        const sprite = d.sprite ? `${modelSlug(model)}/${name}-sprite.png` : null;
        await o.save(original, d.original, 'image/png');
        await o.save(preview, new Uint8Array(await sharp(d.original).resize({ width: PREVIEW_SIDE, height: PREVIEW_SIDE, fit: 'inside' }).flatten({ background: '#ffffff' }).jpeg({ quality: 82 }).toBuffer()), 'image/jpeg');
        if (sprite && d.sprite) await o.save(sprite, d.sprite, 'image/png');
        Object.assign(cell, { status: d.status === 'APPROVED' ? 'PASSED' : d.status === 'REJECTED' ? 'FAILED' : 'UNCHECKED', ...verdictOf(d.qa), costUsd: d.costUsd, notes: d.notes, files: { preview, original, sprite } });
        return d.original;
      } catch (err) {
        if (o.signal?.aborted) cell.error = 'the run was stopped';
        else if (err instanceof CastBudgetError) cell.error = `the cap of US$${o.maxCostUsd} was reached: not drawn`;
        else {
          cell.status = 'ERROR';
          cell.error = message(err);
        }
        return null;
      } finally {
        progress();
      }
    };
    for (const person of fixture.people) {
      const base = await draw(person.key, person.label, { kind: 'character', key: person.key });
      const failed = cells.find((c) => c.model === model && c.item === person.key)?.status !== 'PASSED';
      for (const pose of person.poses) {
        // Without its person's drawing (an error), the pose is drawn from the library's own, and says so.
        if (!base) notes.push(`${model}: ${person.label}'s pose "${pose.label}" is drawn from the library's drawing of them (this model's drawing of them failed)`);
        await draw(`${person.key}/${pose.key}`, `${person.label}, ${pose.label}`, { kind: 'pose', characterKey: person.key, poseKey: pose.key }, base ? { bytes: base, failed } : undefined);
      }
    }
    for (const set of fixture.sets) await draw(`set:${set.key}`, set.label, { kind: 'set', key: set.key });
  };

  await Promise.all(models.map((m) => lane(m)));
  const summary = models.map((model) => {
    const own = cells.filter((c) => c.model === model);
    const count = (s: ModelTrialCell['status']) => own.filter((c) => c.status === s).length;
    const cost = Math.round(own.reduce((n, c) => n + (c.costUsd ?? 0), 0) * 1e4) / 1e4;
    return { model, label: RUNWARE_MODELS[model]?.label ?? model, pictures: own.filter((c) => c.files).length, passed: count('PASSED'), failed: count('FAILED'), unchecked: count('UNCHECKED'), errors: count('ERROR'), costUsd: cost };
  });
  // The grid's order: by item as the fixture lists them, then by model as the model list gives them.
  const items = [...fixture.people.flatMap((p) => [p.key, ...p.poses.map((x) => `${p.key}/${x.key}`)]), ...fixture.sets.map((x) => `set:${x.key}`)];
  cells.sort((a, b) => items.indexOf(a.item) - items.indexOf(b.item) || models.indexOf(a.model) - models.indexOf(b.model));
  return { channel: fixture.channel, guideVersion: guide.version, period: fixture.period, spentUsd: Math.round(spent() * 1e4) / 1e4, cells, notes, models: summary };
}
