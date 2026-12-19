import type { OrderExperience, OrderFeedback, RevisionHistoryItem, StudioDirection, StudioMemoryView, StudioSuggestion } from '@docengine/core';
import { Prisma, type Tx } from '@docengine/database';
import { ConflictError, NotFoundError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { lockMember } from './billing-ledger.ts';
import type { AppContainer } from './container.ts';
import { Creative, Direction, Dislikes, Edits } from './order-creative.ts';

const root = '/api/billing/orders';
const Id = z.object({ id: z.uuid().toLowerCase() });
const version = z.int().nonnegative();
const ProfileChange = z.strictObject({ version, profile: Direction.nullable() });
const Feedback = z.strictObject({
  score: z.int().min(1).max(5),
  note: z.string().trim().max(1000).refine(value => !value.includes('\0')),
  dislikes: Dislikes(6),
});
const FeedbackChange = z.strictObject({ version, feedback: Feedback.nullable(), remember: z.boolean() })
  .refine(value => !value.remember || !!value.feedback, 'Choose a rating before remembering preferences.');
const StoredFeedback = Feedback.strip();
const Revision = z.object({ version: z.int().positive(), notes: z.string().max(2500).optional(), sceneEdits: Edits.optional() });
const recent = {
  creative: true, satisfaction: true, revisionsUsed: true, revisionNotes: true, sceneEdits: true,
  events: {
    where: { action: 'REVISION_REQUESTED' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { createdAt: true, details: true }, take: 50,
  },
} satisfies Prisma.BillingOrderSelect;
type History = Prisma.BillingOrderGetPayload<{ select: typeof recent }>;
type Memory = { version: number; profile: StudioDirection | null };
type Buyer = (req: FastifyRequest, role: 'CLIENT') => { id: string };

function remembered(profile: StudioDirection | null, feedback: OrderFeedback): StudioDirection | null {
  if (!feedback.dislikes.length) return profile;
  const tags = new Map<string, string>();
  for (const entry of [...profile?.avoid ?? [], ...feedback.dislikes]) {
    const key = entry.toLowerCase().replace(/\s+/gu, ' ');
    if (!tags.has(key)) tags.set(key, entry);
  }
  if (tags.size > 12) throw new ConflictError('Your profile can hold 12 exclusions. Remove some or submit this rating without saving the exclusions.');
  return {
    ...(profile ?? { structure: 'auto', pace: 'auto', characters: '', visuals: '', narration: '' }),
    avoid: [...tags.values()],
  };
}

// Legacy events can lack the general note. Only the latest note remains on the
// order. Never attach it to earlier cuts or expose other order event payloads.
function revisions(order: History): RevisionHistoryItem[] {
  const history: RevisionHistoryItem[] = [];
  for (const event of order.events) {
    const { data } = Revision.safeParse(event.details);
    if (!data || data.version > order.revisionsUsed) continue;
    const latest = data.version === order.revisionsUsed;
    history.push({
      version: data.version,
      notes: data.notes ?? (latest ? order.revisionNotes : null),
      sceneEdits: data.sceneEdits ?? (latest ? Edits.safeParse(order.sceneEdits).data : undefined) ?? [],
      createdAt: event.createdAt.toISOString(),
    });
  }
  return history;
}

/** Suggestions are optional one-brief changes. Use approved order evidence only.
 * Never forward raw feedback or old revision text into future creative instructions. */
function suggestions(rows: History[], profile: StudioDirection | null): StudioSuggestion[] {
  const result: StudioSuggestion[] = [];
  const films = rows.map(row => ({
    row, creative: Creative.safeParse(row.creative).data, score: StoredFeedback.safeParse(row.satisfaction).data?.score,
  }));
  // Ties prefer the most recently delivered video. A low rating always disqualifies a kit.
  const best = films.filter(f => f.creative && (f.score ? f.score >= 4 : f.row.revisionsUsed === 0))
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0];
  if (best?.creative) {
    result.push({
      label: 'Reuse a successful brand kit',
      reason: best.score ? 'You rated a video with this look and voice ' + best.score + ' out of 5.' : 'You approved a video with this kit on the first cut.',
      kit: best.creative.kit,
    });
  }
  if (!profile || profile.pace === 'auto') {
    const pace = { brisk: 0, measured: 0 };
    for (const film of films) {
      // Count at most one vote per approved order. A request to slow down
      // one scene alone is too narrow to infer a preference for the video.
      const text = revisions(film.row).map(item => item.notes).filter(Boolean).join(' ');
      if (/\b(?:not|never|no|don['’]t|avoid)\b/i.test(text)) continue;
      const slow = /\b(?:too fast|slow(?: it| things)? down|slower (?:pace|pacing|narration)|more measured)\b/i.test(text);
      const quick = /\b(?:too slow|speed(?: it| things)? up|(?:faster|quicker|brisker) (?:pace|pacing|narration))\b/i.test(text);
      if (slow && !quick) pace.measured++;
      if (quick && !slow) pace.brisk++;
    }
    const choice = pace.measured ? 'measured' : 'brisk';
    const count = pace[choice];
    if (count && !(pace.measured && pace.brisk)) {
      result.push({
        label: choice === 'measured' ? 'Try a more measured pace' : 'Try a brisker pace',
        reason: count === 1 ? 'A previous revision requested this change in pacing.' : 'You requested this pacing change on ' + count + ' delivered videos.',
        direction: { pace: choice },
      });
    }
  }
  if (!profile || profile.structure === 'auto') {
    const favourite = films.find(f => f.score && f.score >= 4 && f.creative?.direction && f.creative.direction.structure !== 'auto');
    const structure = favourite?.creative?.direction?.structure;
    if (structure && structure !== 'auto') {
      result.push({
        label: { chronological: 'Tell the story in time order', mystery: 'Open with a mystery', explainer: 'Build around an explanation' }[structure],
        reason: 'You rated a video with this structure ' + favourite.score + ' out of 5.',
        direction: { structure },
      });
    }
  }
  return result;
}

async function memory(tx: Tx, memberId: string, expected?: number): Promise<Memory> {
  if (expected !== undefined) await lockMember(tx, memberId);
  const member = await tx.studioMember.findFirst({
    where: { id: memberId, role: 'CLIENT', active: true },
    select: {
      memoryVersion: true, creativeMemory: true,
      billingProfile: { select: { deletionRequestedAt: true, closingAt: true, closedAt: true } },
    },
  });
  const profile = member?.billingProfile;
  if (!member || profile?.closedAt) throw new NotFoundError('Account', memberId);
  if (expected !== undefined) {
    if (profile?.deletionRequestedAt || profile?.closingAt) throw new ConflictError('This account is closing. Creative preferences and ratings cannot be changed.');
    if (member.memoryVersion !== expected) throw new ConflictError('Your preferences or ratings have changed. Refresh before saving.');
  }
  return { version: member.memoryVersion, profile: member.creativeMemory ? Direction.parse(member.creativeMemory) : null };
}

async function overview(tx: Tx, memberId: string, current: Memory): Promise<StudioMemoryView> {
  const rows = await tx.billingOrder.findMany({
    where: { memberId, status: 'DELIVERED', deliveredAt: { not: null }, approvedVersion: { not: null } },
    select: recent, orderBy: [{ deliveredAt: 'desc' }, { id: 'desc' }], take: 20,
  });
  const [ratings] = await tx.$queryRaw<[StudioMemoryView['ratings']]>`
    SELECT COUNT(*)::int AS count, ROUND(AVG((satisfaction->>'score')::int), 1)::float8 AS average
    FROM billing_orders WHERE member_id = ${memberId}::uuid AND status = 'DELIVERED' AND delivered_at IS NOT NULL
      AND approved_version IS NOT NULL AND satisfaction->>'score' IN ('1','2','3','4','5')`;
  return { ...current, suggestions: suggestions(rows, current.profile), ratings };
}

/** One version across ratings and profile changes prevents a stale tab from
 * resurrecting a cleared preference or overwriting a newer rating. */
async function save(tx: Tx, memberId: string, expected: number, profile: StudioDirection | null) {
  const changed = await tx.studioMember.updateMany({
    where: { id: memberId, active: true, role: 'CLIENT', memoryVersion: expected },
    data: { creativeMemory: profile ?? Prisma.DbNull, memoryVersion: { increment: 1 } },
  });
  if (changed.count !== 1) throw new ConflictError('Account or preferences changed. Refresh before saving.');
  return overview(tx, memberId, { version: expected + 1, profile });
}

export function registerMemory(app: FastifyInstance, c: AppContainer, actor: Buyer) {
  const { db } = c;
  app.get(root + '/memory', async req => {
    const { id } = actor(req, 'CLIENT');
    return db.$transaction(async tx => overview(tx, id, await memory(tx, id)), { isolationLevel: 'RepeatableRead' });
  });
  app.post(root + '/memory', async req => {
    const { id } = actor(req, 'CLIENT');
    const { version, profile } = ProfileChange.parse(req.body);
    return db.$transaction(async tx => {
      await memory(tx, id, version);
      return save(tx, id, version, profile);
    });
  });
  app.get(root + '/:id/experience', async (req): Promise<OrderExperience> => {
    const { id: memberId } = actor(req, 'CLIENT');
    const { id } = Id.parse(req.params);
    return db.$transaction(async tx => {
      const { version } = await memory(tx, memberId);
      const order = await tx.billingOrder.findFirst({ where: { id, memberId }, select: recent });
      if (!order) throw new NotFoundError('Order', id);
      return {
        id, version, feedback: order.satisfaction ? StoredFeedback.parse(order.satisfaction) : null,
        revisions: revisions(order),
      };
    }, { isolationLevel: 'RepeatableRead' });
  });
  app.post(root + '/:id/experience', async req => {
    const { id: memberId } = actor(req, 'CLIENT');
    const { id } = Id.parse(req.params);
    const { version, feedback, remember } = FeedbackChange.parse(req.body);
    return db.$transaction(async tx => {
      // Follow the same row then member lock order as approval and account closure.
      const [order] = await tx.$queryRaw<{ delivered: boolean; updatedAt: Date }[]>`
        SELECT status = 'DELIVERED' AND approved_version IS NOT NULL AND delivered_at IS NOT NULL AS delivered,
          updated_at AS "updatedAt"
        FROM billing_orders WHERE member_id = ${memberId}::uuid AND id = ${id}::uuid FOR UPDATE`;
      if (!order) throw new NotFoundError('Order', id);
      if (!order.delivered) throw new ConflictError('Only an approved delivery can be rated.');
      const { profile } = await memory(tx, memberId, version);
      const next = feedback && remember ? remembered(profile, feedback) : profile;
      await tx.billingOrder.update({
        where: { id }, data: {
          satisfaction: feedback ? { ...feedback, ratedAt: new Date().toISOString() } : Prisma.DbNull,
          updatedAt: order.updatedAt,
        },
      });
      return save(tx, memberId, version, next);
    });
  });
}
