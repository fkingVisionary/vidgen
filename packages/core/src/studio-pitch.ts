import { z } from 'zod';
import { CreateProjectInput } from './contracts/api.ts';
import { EpisodePitchInput, PILOT_MIN_STORIES } from './contracts/episode.ts';
import { boardEpisodeSchema, type BoardEpisode } from './studio-board.ts';

// A native pitch records its named stories in the channel history. Only the
// intended titles cross this boundary. Never pass scripts, source notes, kit
// or synopses as a free-form brief, or echo the engine's private errors.
function check(plan: BoardEpisode): string | EpisodePitchInput {
  const parsed = boardEpisodeSchema.safeParse(plan);
  if (!parsed.success) return 'Check the running order, length and titles. Each title can have up to 80 characters.';
  const { structure, parts, minutes } = parsed.data;
  if (structure === 'single') return 'One story uses the single-film production path.';
  if (structure !== 'anthology') return 'Only independent stories use the anthology pitch. Keep this format in the planner or switch to Anthology.';
  if (parts.length < PILOT_MIN_STORIES) return 'Add at least ' + PILOT_MIN_STORIES + ' stories for an anthology pitch.';
  const pitch = EpisodePitchInput.safeParse({
    stories: parts.length, named: parts.map(p => p.title),
    runtimeMinutes: { min: minutes, max: minutes },
  });
  if (!pitch.success) return 'Give every story a different, visible title of 3–80 characters on one line.';
  return pitch.data;
}

/** Input compatibility only. The service still checks the pinned guide, count, runtime window and channel cap. */
export function studioPitchIssue(plan: BoardEpisode): string | null {
  const result = check(plan);
  return typeof result === 'string' ? result : null;
}

/** The caller supplies a trusted spending ceiling in cents, never a buyer's price or balance. No fallback cap. */
export function studioPitch(plan: BoardEpisode, capCents: number): EpisodePitchInput {
  const request = check(plan);
  if (typeof request !== 'string' && Number.isSafeInteger(capCents)) {
    const pitch = EpisodePitchInput.safeParse({ ...request, capUsd: capCents / 100 });
    if (pitch.success) return pitch.data;
  }
  throw new Error('Check the anthology plan and studio spending limit before pitching.');
}

// Keep the standalone film on ProjectService's creation contract. Project
// history includes the title, so never substitute a synopsis, script or brief.
export function studioFilm(plan: BoardEpisode): CreateProjectInput {
  const parsed = boardEpisodeSchema.safeParse(plan);
  if (parsed.success && parsed.data.structure === 'single') {
    const { minutes, parts } = parsed.data;
    const title = parts[0]!.title.trim();
    const film = CreateProjectInput.safeParse({ title, topic: title, targetMinutesMin: minutes, targetMinutesMax: minutes });
    if (film.success && /[^\p{Z}\p{C}]/u.test(title) && !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(title)) {
      const { topic, targetMinutesMin, targetMinutesMax } = film.data;
      return { title, topic, targetMinutesMin, targetMinutesMax };
    }
  }
  throw new Error('Check the single story, title and duration before creating a film.');
}

// No customer IDs, notes, scripts, price or budget cross into a local planning run.
export function studioEngineIssue(plan: BoardEpisode): string | null {
  if (plan.structure !== 'single') return studioPitchIssue(plan);
  try { studioFilm(plan); return null; } catch { return 'Check your story title and duration before planning a film.'; }
}

export function studioEnginePlan(plan: BoardEpisode) {
  if (studioEngineIssue(plan)) throw new Error('Unsupported engine input.');
  return {
    schema: 'studio.plan.v1' as const, structure: plan.structure, minutes: plan.minutes,
    parts: plan.parts.map(({ title, seconds }) => ({ title: title.trim(), seconds })),
  };
}

export function parseStudioEnginePlan(payload: unknown): BoardEpisode {
  const input = z.strictObject({
    schema: z.literal('studio.plan.v1'), structure: z.enum(['single', 'anthology']), minutes: z.int(),
    parts: z.array(z.strictObject({ title: z.string().max(80), seconds: z.int() })).min(1).max(10),
  }).parse(payload);
  const plan = boardEpisodeSchema.parse({
    minutes: input.minutes, structure: input.structure, parts: input.parts.map(part => ({ ...part, synopsis: '' })),
  });
  if (studioEngineIssue(plan)) throw new Error('Unsupported engine input.');
  return plan;
}

export type StudioEnginePlan = ReturnType<typeof studioEnginePlan>;
export interface StudioEngineRequest {
  plan: StudioEnginePlan;
  channelId: string;
  /** Owner limit only. Single films remain ideas and carry no episode budget. */
  capCents?: number;
}
export interface StudioEngineDestination {
  kind: 'film' | 'anthology';
  id: string;
  href: string;
}
export interface StudioEnginePreview {
  digest: string;
  plan: StudioEnginePlan;
  channel: { id: string; name: string; guideVersion: number };
  capCents: number | null;
  existing: StudioEngineDestination | null;
}
