import { createHash, randomUUID } from 'node:crypto';
import { DEFAULT_DELIVERY, estimateCost, roundUsd, type EffectiveVoiceConfig, type NarrationAlignment, type ScriptVisual } from '@docengine/core';
import type { Database, Prisma, Tx } from '@docengine/database';
import { ConflictError, NonRetryableError, type StageContext } from '@docengine/pipeline';
import { ProviderError, buildAssetKey, joinClips, type NarrationResult, type VoiceProvider } from '@docengine/providers';
import {
  alignTake,
  assemble,
  effectiveConfig,
  headSentences,
  isEmptyOverride,
  planChunks,
  prepareTake,
  profileLabel,
  profileRef,
  resolveProduction,
  rulesFor,
  seedFor,
  tailSentences,
  toSpoken,
  type PlannedChunk,
  type PreparedTake,
  type TakeBlock,
} from '@docengine/voice';
import { z } from 'zod';
import type { FixtureLine } from '../bench/fixtures.ts';
import type { NarrationCharacters } from '../stage/narrator.ts';

/**
 * A sample's narration: the fixture's lines narrated with the channel's
 * voice exactly as a voice run narrates a script, with the voice stage's own
 * functions: the profile's chunking (planChunks), one take per chunk prepared
 * by prepareTake (spoken forms, the performance, the provider's markup and
 * its checks), sent through the ledger with its neighbours as context (and
 * stitched where the profile and the model do), timed by alignTake; then the
 * takes placed by the assembly (assemble: the breath between takes) and
 * joined into one file (joinClips), as a voice assembly's audio is. Each line
 * is one script block. Every take is paid for, so each is stored as soon as
 * it comes back and an attempt again reuses it; the joined narration is
 * stored too (the sample project's NARRATION_AUDIO).
 */

type Db = Database | Tx;

/** The voice a sample is narrated with: the channel's, as a new voice run of the sample project would use it. */
export interface SampleVoice {
  effective: EffectiveVoiceConfig;
  /** "Say What? narrator v1". */
  label: string;
  /** The voice provider is MOCK: placeholder audio, never the channel's voice. */
  mock: boolean;
  notes: string[];
}

/** One line of the narration on the narration's clock (ms from its start), with its words. */
export interface SampleLine {
  shotKey: string;
  startMs: number;
  endMs: number;
  words: { word: string; startMs: number; endMs: number }[];
}

export interface SampleNarration {
  assetId: string;
  storageKey: string;
  mimeType: string;
  mock: boolean;
  durationMs: number;
  lines: SampleLine[];
  /** Characters sent to the voice (what it is priced by). */
  characters: number;
  takes: number;
  voice: string;
  /** Found stored by an earlier attempt of the same sample (nothing paid again). */
  reused: boolean;
  /** The takes' characters on the narration's clock, as the voice timed them (narrationCharacters); null where they cannot be placed. */
  timedCharacters: NarrationCharacters | null;
}

/**
 * The takes' character timings on the narration's clock (SW-031: the lively narrator's mouth closes on their
 * bilabials): each take's characters moved as its words were by the assembly (the offset that puts the take's first
 * word where the narration hears it). Null when a take has no characters, or its words are not the narration's next
 * words at one offset (words only, then).
 */
export function narrationCharacters(alignments: readonly (NarrationAlignment | null)[], lines: readonly SampleLine[]): NarrationCharacters | null {
  const heard = lines.flatMap((l) => l.words);
  const out = { chars: [] as string[], startMs: [] as number[], endMs: [] as number[] };
  let at = 0;
  for (const a of alignments) {
    const c = a?.characters;
    if (!a || !c || !a.words.length || at + a.words.length > heard.length) return null;
    const offset = heard[at]!.startMs - a.words[0]!.startMs;
    if (!a.words.every((w, k) => Math.abs(heard[at + k]!.startMs - (w.startMs + offset)) < 1)) return null;
    at += a.words.length;
    c.chars.forEach((ch, k) => {
      out.chars.push(ch);
      out.startMs.push(c.startMs[k]! + offset);
      out.endMs.push(c.endMs[k]! + offset);
    });
  }
  return at === heard.length ? out : null;
}

/** The sample's narration file as the job stores it (its metadata). */
const NarrationMeta = z.object({
  sampleId: z.string(),
  role: z.literal('narration'),
  lines: z.array(z.object({ shotKey: z.string(), startMs: z.number(), endMs: z.number(), words: z.array(z.object({ word: z.string(), startMs: z.number(), endMs: z.number() })) })),
  characters: z.number(),
  takes: z.number(),
  voice: z.string(),
});
/** One take of it, kept as soon as it came back. */
const TakeMeta = z.object({ sampleId: z.string(), role: z.literal('take'), chunk: z.number(), textHash: z.string(), alignment: z.unknown() });

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const NO_VISUAL: ScriptVisual = { intent: 'NONE', mustShow: [], mustAvoid: [], priority: 'NORMAL', fictional: false, note: '' };

/**
 * The channel's voice for the sample project, resolved as a voice run of it resolves its production profile
 * (resolveProduction, read only): the project's choice (it makes none), else the channel's voice, else the library
 * default, never that where the channel requires a voice of its own. A MOCK voice provider narrates with its own
 * placeholder voice and the profile's other settings. Refused in plain words (409) where it cannot narrate.
 */
export async function sampleVoice(db: Db, voice: VoiceProvider, projectId: string): Promise<SampleVoice> {
  const project = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { masterLanguage: true } });
  const lv = await db.languageVersion.findUnique({ where: { projectId_language: { projectId, language: project.masterLanguage } } });
  if (!lv) throw new ConflictError("The sample's project has no language version to narrate in");
  const production = await resolveProduction(db, voice, { id: lv.id, language: lv.language, projectId });
  if (production.blocked) throw new ConflictError(production.blocked);
  if (!production.version) throw new ConflictError(production.problem ?? "The channel has no voice to narrate with yet: set the channel's voice first");
  const label = profileLabel(profileRef(production.version));
  const layers = isEmptyOverride(production.overrides) ? [] : [{ source: 'PROJECT' as const, overrides: production.overrides }];
  const effective = effectiveConfig(production.version, layers, voice).effective;
  if (production.problem) {
    if (!voice.info.mock) throw new ConflictError(production.problem);
    // A MOCK provider cannot speak with the channel's voice: its own voice and model, the profile's other settings.
    const placeholder = { ...effective, provider: voice.info.name, voiceId: voice.defaults.voiceId ?? effective.voiceId, model: voice.defaults.model, outputFormat: voice.defaults.outputFormat, providerSettings: voice.normalizeSettings({}).settings };
    return { effective: placeholder, label, mock: true, notes: [`MOCK voice: placeholder audio in place of ${label}`] };
  }
  return { effective, label, mock: voice.info.mock, notes: voice.info.mock ? [`MOCK voice: placeholder audio in place of ${label}`] : [] };
}

/** The fixture's lines as one section of script blocks (a line is a block, keyed by its shot), and the blocks as the voice reads them. */
export function sampleScript(lines: readonly FixtureLine[]): { section: Parameters<typeof planChunks>[0][number]; blocks: Map<string, TakeBlock & { id: string; key: string; visual: ScriptVisual }> } {
  const blocks = lines.map((l, i) => ({ id: l.shotKey, key: l.shotKey, text: l.text, delivery: { ...DEFAULT_DELIVERY, emotion: l.emotion, energy: l.energy }, speakerId: null, infoClass: l.infoClass, order: i }));
  return {
    section: { id: 'sample', key: 'SAMPLE', blocks },
    blocks: new Map(blocks.map((b) => [b.key, { id: b.id, key: b.key, delivery: b.delivery, infoClass: b.infoClass, visual: NO_VISUAL }])),
  };
}

/** One take to make: its chunk, what is sent (prepareTake's result) and its neighbours as context. */
export interface SampleTake {
  chunk: PlannedChunk;
  prepared: PreparedTake;
  previousText: string | null;
  nextText: string | null;
  seed: number;
}

/**
 * The takes of the narration, prepared as the voice stage prepares a take (pure: nothing is sent): the profile's
 * chunks, each chunk's text in spoken forms with the profile's pronunciation rules, its performance in the provider's
 * markup, its neighbours (in spoken forms) as context.
 */
export function sampleTakes(lines: readonly FixtureLine[], v: SampleVoice, provider: VoiceProvider): SampleTake[] {
  const { effective } = v;
  const script = sampleScript(lines);
  const chunks = planChunks([script.section], effective.chunking);
  const spoken = (text: string) => toSpoken(text.replace(/\n/g, ' '), { style: effective.numberStyle, aliases: rulesFor(text, [], effective.pronunciation.rules).aliases }).text;
  return chunks.map((chunk, i) => {
    const prev = chunks[i - 1];
    const next = chunks[i + 1];
    const previousText = prev ? tailSentences(spoken(prev.text), effective.context.previousChars) : null;
    const nextText = next ? headSentences(spoken(next.text), effective.context.nextChars) : null;
    const rules = rulesFor(chunk.text, [], effective.pronunciation.rules);
    const seed = seedFor(sha256(chunk.text), 1);
    const prepared = prepareTake({
      chunk: { text: chunk.text, sentences: chunk.sentences, performance: chunk.performance },
      blocks: script.blocks,
      strategy: effective.strategy,
      numberStyle: effective.numberStyle,
      aliases: rules.aliases,
      phonemes: rules.phonemes,
      provider,
      model: effective.model,
      settings: effective.providerSettings,
      rules: effective.performanceRules,
      context: { previousText, nextText },
      seed,
    });
    return { chunk, prepared, previousText, nextText, seed };
  });
}

/** What `characters` sent to the voice cost at its price for the model (USD; 0 on a MOCK provider; null: no price). */
export function voiceUsd(provider: Pick<VoiceProvider, 'info'>, model: string, characters: number): number | null {
  if (provider.info.mock) return 0;
  const e = estimateCost(provider.info.name, model, [{ unit: 'CHARACTERS', quantity: characters }], provider.info.rates);
  return e.unpriced.length ? null : roundUsd(e.costUsd);
}

/** The characters a narration sends, and their price: what the sample's estimate counts for its voice. */
export function narrationEstimate(lines: readonly FixtureLine[], v: SampleVoice, provider: VoiceProvider): { characters: number; takes: number; usd: number | null } {
  const takes = sampleTakes(lines, v, provider);
  const characters = takes.reduce((n, t) => n + t.prepared.rendered.text.length, 0);
  return { characters, takes: takes.length, usd: voiceUsd(provider, v.effective.model, characters) };
}

const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The stored file of one sample's asset by its role (and take), newest first. */
const storedOf = (ctx: StageContext, sampleId: string, role: 'narration' | 'take') =>
  ctx.db.mediaAsset.findMany({ where: { projectId: ctx.project.id, kind: 'NARRATION_AUDIO', AND: [{ metadata: { path: ['sampleId'], equals: sampleId } }, { metadata: { path: ['role'], equals: role } }] }, orderBy: { createdAt: 'desc' } });

/**
 * The sample's narration, made in its job (or found stored by an earlier attempt of it): each take checked against
 * the sample's cap before it is paid for (`fits`, the render's own check), then the assembly and the joined file.
 */
export async function narrateSample(ctx: StageContext, a: { sampleId: string; lines: readonly FixtureLine[]; voice: SampleVoice; fits: (usd: number | null) => Promise<boolean> }): Promise<SampleNarration> {
  const { voice, storage } = ctx.providers;
  for (const row of await storedOf(ctx, a.sampleId, 'narration')) {
    const meta = NarrationMeta.safeParse(row.metadata);
    if (!meta.success) continue;
    // Its takes' characters, from the takes kept with it (the newest of each chunk).
    const takes = new Map<number, NarrationAlignment>();
    for (const t of await storedOf(ctx, a.sampleId, 'take')) {
      const m = TakeMeta.safeParse(t.metadata);
      if (m.success && !takes.has(m.data.chunk)) takes.set(m.data.chunk, m.data.alignment as NarrationAlignment);
    }
    const alignments = Array.from({ length: meta.data.takes }, (_, i) => takes.get(i) ?? null);
    return { assetId: row.id, storageKey: row.storageKey, mimeType: row.mimeType, mock: row.isMock, durationMs: row.durationMs ?? 0, lines: meta.data.lines, characters: meta.data.characters, takes: meta.data.takes, voice: meta.data.voice, reused: true, timedCharacters: narrationCharacters(alignments, meta.data.lines) };
  }
  if (!voice.info.mock && storage.info.mock) {
    throw new NonRetryableError('Real narration needs durable storage: the configured storage is in memory (STORAGE_PROVIDER=mock) and would lose paid audio on restart');
  }
  const { effective } = a.voice;
  const takes = sampleTakes(a.lines, a.voice, voice);
  const failed = takes.flatMap((t) => t.prepared.prepared.checks.filter((c) => c.status === 'FAIL').map((c) => `${c.label}: ${c.detail}`));
  if (failed.length) throw new NonRetryableError(`The narration did not pass the voice's checks before it was sent: ${failed.join('; ')}`);
  const stitching = effective.context.stitch && voice.capabilities(effective.model).stitching;
  const kept = await storedOf(ctx, a.sampleId, 'take');
  const made: { audio: Uint8Array; mimeType: string; durationMs: number; alignment: NarrationAlignment; assetId: string; requestId: string | null }[] = [];
  let characters = 0;
  for (const [i, t] of takes.entries()) {
    const text = t.prepared.rendered.text;
    characters += text.length;
    const textHash = sha256(text);
    // A take an earlier attempt of this sample paid for is reused, never bought again.
    const stored = kept.find((r) => {
      const m = TakeMeta.safeParse(r.metadata);
      return m.success && m.data.chunk === i && m.data.textHash === textHash;
    });
    if (stored) {
      const meta = TakeMeta.parse(stored.metadata);
      made.push({ audio: await storage.get(stored.storageKey), mimeType: stored.mimeType, durationMs: stored.durationMs ?? 0, alignment: meta.alignment as NarrationAlignment, assetId: stored.id, requestId: null });
      continue;
    }
    const usd = voiceUsd(voice, effective.model, text.length);
    if (!(await a.fits(usd))) {
      throw new NonRetryableError(usd === null ? `The voice has no price for its model (${effective.model}), so the narration could not be kept under the sample's cap: nothing was narrated` : `The narration (about $${usd.toFixed(2)} for take ${i + 1}) would pass the sample's cap: it was not made`);
    }
    await ctx.progress(`Narrating the sample with ${a.voice.label}: take ${i + 1} of ${takes.length} (${text.length} characters)`, { step: 'voice', take: i + 1, takes: takes.length, characters: text.length });
    const previousRequestIds = stitching && made.at(-1)?.requestId ? [made.at(-1)!.requestId!] : undefined;
    let result: NarrationResult;
    try {
      result = await ctx.callProvider(
        'voice',
        'generateNarration',
        () =>
          voice.generateNarration({
            text,
            language: effective.language,
            settings: { voiceId: effective.voiceId, model: effective.model, provider: t.prepared.prepared.settings },
            withTimestamps: true,
            ...(t.previousText ? { previousText: t.previousText } : {}),
            ...(t.nextText ? { nextText: t.nextText } : {}),
            ...(previousRequestIds ? { previousRequestIds } : {}),
            outputFormat: effective.outputFormat,
            ...(t.prepared.prepared.seed !== null ? { seed: t.prepared.prepared.seed } : {}),
            ...(t.prepared.phonemes.length ? { pronunciations: t.prepared.phonemes } : {}),
            signal: ctx.signal,
          }),
        {
          request: { sampleId: a.sampleId, take: i + 1, takes: takes.length, blockKeys: t.chunk.spans.map((s) => s.blockKey), model: effective.model, voiceId: effective.voiceId, characters: text.length, strategy: effective.strategy, profile: a.voice.label, textHash, context: { previous: t.previousText?.length ?? 0, next: t.nextText?.length ?? 0, stitched: !!previousRequestIds } },
          summarize: (r) => ({ durationMs: r.durationMs, mimeType: r.mimeType, bytes: r.audio.byteLength, timestamps: !!r.characters, requestId: r.requestId ?? null }),
        },
      );
    } catch (err) {
      if (err instanceof ProviderError && !err.retryable) throw new NonRetryableError(`The voice refused take ${i + 1} of the narration${err.status ? ` (HTTP ${err.status})` : ''}: ${err.message}`);
      throw err;
    }
    const alignment = alignTake({ canonical: t.chunk.text, forms: t.prepared.prepared.spokenForms, canonicalSentences: t.chunk.sentences, spokenSentences: t.prepared.spokenSentences, rendered: t.prepared.rendered, characters: result.characters, mock: voice.info.mock });
    if (!alignment?.words.length) throw new NonRetryableError(`Take ${i + 1} of the narration came back without word timings: the sample cannot be timed on it`);
    const assetId = randomUUID();
    const ext = result.mimeType === 'audio/mpeg' ? 'mp3' : 'wav';
    const key = buildAssetKey({ projectId: ctx.project.id, language: effective.language, kind: 'NARRATION_AUDIO', assetId, ext });
    try {
      await storage.put(key, result.audio, { contentType: result.mimeType, metadata: { sample: a.sampleId, take: String(i + 1) } });
      await ctx.db.mediaAsset.create({
        data: { id: assetId, projectId: ctx.project.id, languageVersionId: ctx.job.languageVersionId, kind: 'NARRATION_AUDIO', storageKey: key, mimeType: result.mimeType, sizeBytes: BigInt(result.audio.byteLength), durationMs: result.durationMs, checksumSha256: createHash('sha256').update(result.audio).digest('hex'), provider: voice.info.name, isMock: voice.info.mock, metadata: json({ sampleId: a.sampleId, role: 'take', chunk: i, textHash, alignment }) },
      });
    } catch (err) {
      // Paid for but not kept: an attempt again would buy it again, so the sample stops here.
      throw new NonRetryableError(`Take ${i + 1} of the narration came back but could not be stored (it was paid for): ${reason(err)}`);
    }
    made.push({ audio: result.audio, mimeType: result.mimeType, durationMs: result.durationMs, alignment, assetId, requestId: result.requestId ?? null });
  }

  // The takes on one clock, with the breath between them the assembly gives, joined into one file.
  const script = sampleScript(a.lines);
  const assembled = assemble(
    takes.map((t, i) => ({ id: `sample-${i}`, index: i, sectionKey: t.chunk.sectionKey, blockKeys: t.chunk.spans.map((s) => s.blockKey), spans: t.chunk.spans, text: t.chunk.text, boundary: t.chunk.boundary, pauses: t.chunk.performance.pauses, take: { id: made[i]!.assetId, generation: 1, durationMs: made[i]!.durationMs, alignment: made[i]!.alignment, audioAssetId: made[i]!.assetId } })),
    script.blocks,
  );
  const joined = joinClips(assembled.entries.map((e, i) => ({ audio: made[i]!.audio, mimeType: made[i]!.mimeType, gapAfterMs: e.gapAfterMs })));
  const lines: SampleLine[] = a.lines.map((l) => {
    const parts = assembled.timeline.filter((p) => p.scriptBlock.key === l.shotKey);
    const words = parts.flatMap((p) => p.words);
    return { shotKey: l.shotKey, startMs: Math.min(...parts.map((p) => p.startMs)), endMs: Math.max(...parts.map((p) => p.endMs)), words };
  });
  const missing = lines.filter((l) => !l.words.length).map((l) => l.shotKey);
  if (missing.length) throw new NonRetryableError(`The narration's word timings left ${missing.join(', ')} without a word: the sample cannot be timed on it`);
  const assetId = randomUUID();
  const key = buildAssetKey({ projectId: ctx.project.id, language: effective.language, kind: 'NARRATION_AUDIO', assetId, ext: joined.mimeType === 'audio/mpeg' ? 'mp3' : 'wav' });
  const meta = { sampleId: a.sampleId, role: 'narration' as const, lines, characters, takes: takes.length, voice: a.voice.label };
  await storage.put(key, joined.audio, { contentType: joined.mimeType, metadata: { sample: a.sampleId } });
  await ctx.db.mediaAsset.create({
    data: { id: assetId, projectId: ctx.project.id, languageVersionId: ctx.job.languageVersionId, kind: 'NARRATION_AUDIO', storageKey: key, mimeType: joined.mimeType, sizeBytes: BigInt(joined.audio.byteLength), durationMs: joined.durationMs, checksumSha256: createHash('sha256').update(joined.audio).digest('hex'), provider: voice.info.name, isMock: voice.info.mock, metadata: json(meta) },
  });
  return { assetId, storageKey: key, mimeType: joined.mimeType, mock: voice.info.mock, durationMs: joined.durationMs, lines, characters, takes: takes.length, voice: a.voice.label, reused: false, timedCharacters: narrationCharacters(made.map((m) => m.alignment), lines) };
}
