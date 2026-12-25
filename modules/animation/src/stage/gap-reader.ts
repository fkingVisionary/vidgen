import { roundUsd } from '@docengine/core';
import type { Database } from '@docengine/database';
import type { StageContext } from '@docengine/pipeline';
import { stopsTheJob, type ReasoningEffort } from '@docengine/providers';
import { GAP_COLOURS, type GapColour, type GapQuestion, type GapVerdict } from '@docengine/providers/vision';
import { z } from 'zod';
import { qaCallTokens, qaUsd } from '../cast/service.ts';

/**
 * The gap reader (KI-725, SW-065): a vision model asked about the white a drawing still holds after the local depth
 * model's tests (providers' vision/gaps.ts). Those tests clear the paper they can tell from a white thing by its depth
 * and colour; what they leave is the paper the depth model reads as near as the drawing (a ladder's rungs, the far gaps
 * of a cage, the loop under a strap, an arm raised over the head). A person sees at a glance which white is paper; so
 * does a model that sees the picture. It is shown the drawing twice, side by side: as drawn, and with the regions asked
 * about filled with flat colours, and says of each whether it is paper seen through the drawing (GAP), a white part of
 * what is drawn (THING), or that it is not sure. Only a GAP is cleared.
 *
 * A paid call, so it is off unless the render is given a model for it (ANIMATION_GAP_READER_MODEL), asked once per
 * drawing (the note of the reading is kept with the drawing's cleared copy: paper-gaps.ts), about the largest regions
 * only, and kept under its own share of the render's ceiling (GapReaderBudget) and clear of what the render's estimate
 * says the rest of the render still needs (restOwedUsd): what it has no money left for stays as it is and is asked
 * about by a later render.
 */

export const GAP_READER_TASK = 'animation.gap-reader';
/** The version of the reader's question and picture: a drawing read under another is asked about again (paper-gaps.ts). */
export const GAP_READER_VERSION = 1;
export const GAP_READER_PROMPT_VERSION = 'animation-gap-reader-1.0-2026-12-12';
/** Telling paper from a white thing is the whole of the call: it thinks more than the render's other vision calls do. */
export const GAP_READER_EFFORT: ReasoningEffort = 'medium';
/** Room for its thinking and an answer of six lines: a call cut short at the limit is paid for and answers nothing. */
export const GAP_READER_MAX_TOKENS = 6000;
/** The most of a render's ceiling the reader may spend: the rest is for the staging, the look judge and the redraws that follow it. */
export const GAP_READER_SHARE = 0.15;
/** Drawings read at once while the reader is asked (each waits on its own call; the local depth model takes them one at a time). */
export const GAP_READER_POOL = 4;

export const GapReaderOutput = z
  .object({
    areas: z.array(
      z
        .object({
          colour: z.enum(GAP_COLOURS),
          /** What the white at that place is in the drawing as drawn, in a few words (said before the verdict). */
          what: z.string(),
          verdict: z.enum(['GAP', 'THING', 'UNSURE']),
        })
        .strict(),
    ),
  })
  .strict();
export type GapReaderOutput = z.infer<typeof GapReaderOutput>;

/** What the reader is told (the wording the models were measured with). */
export const gapReaderSystemPrompt = (): string =>
  [
    'You are shown one picture: the same cartoon cut-out drawing twice, side by side, on white paper.',
    '',
    '- LEFT: the drawing as it was drawn.',
    '- RIGHT: the same drawing with some of its white areas filled with a flat colour (RED, BLUE, GREEN, ORANGE, MAGENTA, CYAN). Only the colours the request names are used.',
    '',
    'For each coloured area, decide what the white at that place is in the drawing on the LEFT:',
    '',
    '- GAP: bare paper seen through an opening of the drawing. Empty space between an arm and the body, between the legs, inside a handle, a loop, a ring or a headphone band, between rungs, bars, spokes, struts, skids, or the legs of a chair or a table, under a desk. If the drawing were cut out with scissors and laid on a dark table, the dark table should show there.',
    "- THING: a white or pale part of what is drawn. Clothing (a shirt, a collar, a cuff, a sock, a glove, an apron, a coat), paper, a page, a card, a sign, a label, a cup, a box's side, a step, a wall, a screen, a window pane or glass, an eye, teeth, a light, smoke, steam, a highlight, a handle or a strap that is itself white.",
    '- UNSURE: you cannot tell for certain.',
    '',
    'Say GAP only when you are sure. A wrong GAP cuts a hole through the drawing, which is worse than leaving a gap white. Look at the LEFT drawing at the place of each coloured area and at what encloses it before you answer.',
    '',
    'Answer once for each colour the request names: first what the white there is, in a few words, then the verdict.',
  ].join('\n');

/** The request that goes with a picture. */
export const gapReaderPrompt = (colours: readonly GapColour[]): string => `The coloured areas of this picture: ${colours.join(', ')}. Say what the white at each is.`;

/**
 * An answer's verdicts by colour: only the colours asked about, and none answered twice with two verdicts (no answer:
 * the region is kept, and asked about again another time).
 */
export function gapVerdicts(areas: readonly { colour: GapColour; verdict: GapVerdict }[], colours: readonly GapColour[]): Partial<Record<GapColour, GapVerdict>> {
  const out: Partial<Record<GapColour, GapVerdict>> = {};
  const twice = new Set<GapColour>();
  for (const a of areas) {
    if (!colours.includes(a.colour)) continue;
    const before = out[a.colour];
    if (before !== undefined && before !== a.verdict) twice.add(a.colour);
    out[a.colour] = a.verdict;
  }
  for (const c of twice) delete out[c];
  return out;
}

/**
 * What one task's calls of a render have cost so far: every job of the render, the vendor's own figure where it gave
 * one, else the estimate from the usage (the ledger, as the render's ceiling reads it).
 */
export async function renderSpendOnTask(db: Database, renderId: string, task: string): Promise<number> {
  const rows = await db.$queryRaw<{ spent: string | null }[]>`
    SELECT SUM(COALESCE(pc.actual_cost_usd, pc.estimated_cost_usd))::text AS spent
    FROM provider_calls pc JOIN jobs j ON j.id = pc.job_id
    WHERE j.type = 'ANIMATION_RENDER' AND j.input->>'renderId' = ${renderId} AND pc.request->>'task' = ${task}`;
  return roundUsd(Number(rows[0]?.spent ?? 0));
}

/**
 * What a render's estimate says the rest of the render (everything but the reader) still needs: the estimate less
 * what the rest has spent. The reader's calls leave it alone, so a render's reading of its drawings never takes what
 * its staging, its look review and its redraws were counted on to need. Nothing where the rest has already spent its
 * estimate (or there is none): the ceiling and the reader's share are then the only limits.
 */
export const restOwedUsd = (estimateUsd: number | null, totalSpentUsd: number, readerSpentUsd: number): number => roundUsd(Math.max(0, (estimateUsd ?? 0) - Math.max(0, totalSpentUsd - readerSpentUsd)));

/**
 * The reader's calls of one render kept under what they may spend. A call is made only where its estimate, with the
 * estimates of the reader's calls still in flight and what its finished calls cost, stays within the reader's share,
 * and where the render's ceiling has room for all that is in flight. The estimate is held from before anything is
 * awaited until the call's cost is on record, so calls made side by side cannot each count on the same room.
 */
export class GapReaderBudget {
  private held = 0;
  /** Calls not made: over the reader's share, or over the render's ceiling. */
  readonly refused = { share: 0, ceiling: 0, unpriced: 0 };

  constructor(
    private readonly o: {
      /** The most the reader may spend in this render (USD). */
      shareUsd: number;
      /** What the reader's finished calls of this render cost (the ledger). */
      spent: () => Promise<number>;
      /** Whether a paid call of this estimate still fits under the render's ceiling. */
      fits: (usd: number) => Promise<boolean>;
    },
  ) {}

  /** `call`, where its estimate (`usd`; null: no price) fits; null where it does not (not made). */
  async run<T>(usd: number | null, call: () => Promise<T>): Promise<T | null> {
    if (usd === null) {
      this.refused.unpriced++;
      return null;
    }
    this.held += usd;
    // This call and every one in flight before it (a later one counts this one in turn).
    const inFlight = this.held;
    try {
      if ((await this.o.spent()) + inFlight > this.o.shareUsd + 1e-9) {
        this.refused.share++;
        return null;
      }
      if (!(await this.o.fits(inFlight))) {
        this.refused.ceiling++;
        return null;
      }
      return await call();
    } finally {
      this.held -= usd;
    }
  }
}

/**
 * One question to the gap reader: its verdicts by colour; null where it was not asked (no room under its share of the
 * render's ceiling, or beside the rest of the render) or did not answer. Polish, never a reason to fail a render: what
 * it gives no answer for is left as the local tests left it, and asked about by a later render. Only the job's being
 * stopped is passed on.
 */
export async function askGapReader(
  ctx: Pick<StageContext, 'providers' | 'callProvider' | 'logger' | 'signal'>,
  o: { model: string; budget: GapReaderBudget },
  path: string,
  question: GapQuestion,
): Promise<Partial<Record<GapColour, GapVerdict>> | null> {
  const system = gapReaderSystemPrompt();
  const content = gapReaderPrompt(question.colours);
  try {
    const r = await o.budget.run(qaUsd(ctx.providers.ai.info, o.model, qaCallTokens(1, system.length + content.length)), () =>
      ctx.callProvider(
        'ai',
        'generateObject',
        () =>
          ctx.providers.ai.generateObject({
            task: GAP_READER_TASK,
            schema: GapReaderOutput,
            schemaName: 'GapReader',
            system,
            messages: [{ role: 'user', content, images: [{ mimeType: 'image/jpeg' as const, data: question.picture, label: 'THE DRAWING, TWICE' }] }],
            effort: GAP_READER_EFFORT,
            maxTokens: GAP_READER_MAX_TOKENS,
            model: o.model,
            signal: ctx.signal,
          }),
        { request: { task: GAP_READER_TASK, path, colours: question.colours, promptVersion: GAP_READER_PROMPT_VERSION }, summarize: (x) => ({ areas: x.object.areas }) },
      ),
    );
    if (!r) return null;
    ctx.logger.info({ path, areas: r.object.areas }, 'the gap reader answered');
    return gapVerdicts(r.object.areas, question.colours);
  } catch (err) {
    ctx.signal.throwIfAborted();
    // An AI account with no credit left, or whose key or model is refused, stops the render (job.ts), as at every other
    // model call.
    if (stopsTheJob(err, ctx.providers)) throw err;
    ctx.logger.warn({ path, err: err instanceof Error ? err.message : String(err) }, 'the gap reader could not be asked about a drawing: its white is left as the local tests left it');
    return null;
  }
}
