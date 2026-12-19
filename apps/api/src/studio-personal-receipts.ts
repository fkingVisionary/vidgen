import { parseEconomicLedger, type EconomicCharge, type EconomicLedger, type EconomicOrder } from '@docengine/core';
import { z } from 'zod';

// Never load a database, raw request or provider SDK. Inputs are deliberately
// narrower than ProviderCall. Ids are local join keys and never appear in output.
const key = z.string().regex(/^[a-zA-Z0-9_.-]{1,80}$/).toLowerCase();
const cents = z.int().min(0).max(1_000_000_000);
const usd = z.string().regex(/^(0|[1-9][0-9]{0,5})(?:\.[0-9]{1,6})?$/).transform(s => {
  const [whole, fraction = ''] = s.split('.');
  return Number(whole) * 1_000_000 + Number(fraction.padEnd(6, '0'));
}).pipe(z.int().max(100_000_000_000)).nullable();

const episode = z.strictObject({
  id: key, frameProjectId: key.nullable(), storyProjectIds: z.array(key).max(500),
  status: z.enum(['APPROVED', 'PUBLISHED', 'OPEN', 'CANCELLED']),
  targetSeconds: z.int().min(1).max(86400), approvedCutId: key.nullable(), approvedDurationMs: z.int().min(1000).max(86_400_000).nullable(),
  productionMinutes: z.int().min(1).max(525600).nullable(), revisions: z.int().min(0).max(100),
  operatorCents: cents, overheadCents: cents, expectedCalls: z.int().min(0).max(50_000),
});

const call = z.strictObject({
  id: key, episodeId: key.nullable(), projectId: key.nullable(), version: z.int().min(1).max(101),
  kind: z.enum(['AI', 'RESEARCH', 'VOICE', 'VIDEO', 'STORAGE', 'RENDER', 'PUBLISHING', 'IMAGE', 'MUSIC']),
  stage: z.enum(['research', 'writing', 'voice', 'artwork', 'review', 'other']).optional(),
  provider: z.enum(['anthropic', 'elevenlabs', 'runware', 'tavily', 's3', 'local', 'mock', 'other']),
  status: z.enum(['PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED']),
  isMock: z.boolean(), costBasis: z.enum(['VENDOR_REPORTED', 'ESTIMATED', 'UNPRICED', 'MOCK']).nullable(),
  actualCostUsd: usd, estimatedCostUsd: usd, maximumCostUsd: usd, repeated: z.boolean().nullable(),
});
const payload = z.strictObject({
  schema: z.literal('studio.personal.v1'), source: z.enum(['demo', 'measured']),
  complete: z.boolean(), currency: z.literal('USD'),
  episodes: z.array(episode).min(1).max(2000), calls: z.array(call).max(50_000),
});

function charge(row: z.output<typeof call>, index: number, demo: boolean): EconomicCharge {
  const id = 'personal-call-' + (index + 1);
  // A model can write, plan images or review a result. Prefer an explicit
  // stage over inferring the purpose of an AI call from its provider.
  const stage = row.stage ?? (row.kind === 'IMAGE' ? 'artwork' : row.kind.toLowerCase());
  const info = { id, version: row.version, provider: row.provider, stage, repeated: row.repeated };
  const { actualCostUsd: actual, estimatedCostUsd: estimate, maximumCostUsd: cap } = row;
  const mock = row.costBasis === 'MOCK' || row.isMock || row.provider === 'mock';
  if (mock && (!demo || !row.isMock || row.costBasis !== 'MOCK')) {
    throw new Error('Mock charges require a demo export and explicit mock markers.');
  }
  // Incomplete pricing can include a partial estimate. Never substitute it
  // for a final amount or an independently authorised maximum.
  if (row.status === 'PENDING' || row.status === 'RUNNING' || !row.costBasis || row.costBasis === 'UNPRICED') {
    if (!cap || actual !== null || (estimate !== null && estimate > cap)) {
      throw new Error('An unresolved charge needs a positive maximum and no conflicting cost.');
    }
    return { ...info, basis: 'pending', spentMicros: null, maximumMicros: cap };
  }
  const vendor = row.costBasis === 'VENDOR_REPORTED';
  const spent = mock ? actual ?? estimate : vendor ? actual : estimate;
  if (spent === null || (!mock && !vendor && actual !== null)) {
    throw new Error('Cost basis and recorded amount disagree.');
  }
  // Failed calls can still be billed. Only the vendor amount takes precedence
  // over an existing estimate. A lower supplied ceiling remains visible.
  return { ...info, basis: mock ? 'rehearsal' : vendor ? 'vendor' : 'estimate', spentMicros: spent, maximumMicros: cap ?? spent };
}

export function personalReceipts(input: unknown): EconomicLedger {
  // Avoid building millions of Zod issues from small but malformed arrays.
  if (input && typeof input === 'object') {
    if ('calls' in input && Array.isArray(input.calls) && input.calls.length > 50_000) {
      throw new Error('Limit the export to 50,000 calls.');
    }
    if ('episodes' in input && Array.isArray(input.episodes) && (input.episodes.length > 2000 ||
      input.episodes.some(e => Array.isArray(e?.storyProjectIds) && e.storyProjectIds.length > 500))) {
      throw new Error('Limit the export to 2,000 episodes and 500 story projects per episode.');
    }
  }
  const parsed = payload.safeParse(input);
  if (!parsed.success) {
    const [group, i, field] = parsed.error.issues[0]!.path;
    const location = typeof i === 'number' ? ' in ' + String(group) + ' row ' + (i + 1) + (field ? ' (' + String(field) + ')' : '') : '';
    throw new Error('Check the personal receipts format' + location + '. Use only the fields in personal-example.');
  }
  const { source, episodes, calls, complete } = parsed.data;
  const byEpisode = new Map<string, EconomicOrder>();
  const byProject = new Map<string, EconomicOrder>();
  const masters = new Set<string>();
  const orders = episodes.map((e, i): EconomicOrder => {
    if (byEpisode.has(e.id)) throw new Error('Duplicate episode.');
    const approved = e.status === 'APPROVED' || e.status === 'PUBLISHED';
    if (approved !== (e.approvedCutId !== null) || approved !== (e.approvedDurationMs !== null) || (approved && !e.expectedCalls)) {
      throw new Error('Supply one timed master and its receipts for every approved episode. Leave all other durations null.');
    }
    if (e.approvedCutId !== null) {
      if (masters.has(e.approvedCutId)) throw new Error('An approved master was counted more than once.');
      masters.add(e.approvedCutId);
    }
    const order: EconomicOrder = {
      id: 'personal-' + (i + 1), account: null, kind: 'episode',
      status: approved ? 'delivered' : e.status === 'CANCELLED' ? 'cancelled' : 'open',
      finishedSeconds: e.approvedDurationMs === null ? null : Math.floor(e.approvedDurationMs / 1000),
      targetSeconds: e.targetSeconds, productionMinutes: e.productionMinutes, revisions: e.revisions,
      operatorCents: e.operatorCents, overheadCents: e.overheadCents, charges: [],
      priceCents: null, creditCents: 0, refundCents: 0, feeCents: 0, verified: false,
    };
    byEpisode.set(e.id, order);
    for (const id of [e.frameProjectId, ...e.storyProjectIds]) {
      if (id === null) continue;
      if (byProject.has(id)) throw new Error('A frame or story project was assigned more than once.');
      byProject.set(id, order);
    }
    return order;
  });

  const seen = new Set<string>();
  for (const [i, row] of calls.entries()) {
    if (seen.has(row.id)) throw new Error('Duplicate provider call.');
    seen.add(row.id);
    // Attribution is exclusive. Resolve job-only records to their project
    // before exporting. Unrelated studio costs never become episode costs.
    const order = row.projectId !== null && row.episodeId === null ? byProject.get(row.projectId)
      : row.episodeId !== null && row.projectId === null ? byEpisode.get(row.episodeId) : undefined;
    if (!order) throw new Error('Each call must reference one known project or episode.');
    order.charges.push(charge(row, i, source === 'demo'));
  }
  if (orders.some((o, i) => o.charges.length !== episodes[i]!.expectedCalls)) {
    throw new Error('Episode call count differs from the export inventory.');
  }
  return parseEconomicLedger({ schema: 'studio.economics.v1', source, currency: 'USD', complete, orders });
}

export function personalExample(): z.input<typeof payload> {
  const storyProjectIds = ['part1', 'part2', 'part3', 'part4', 'part5'];
  const base: z.input<typeof call> = {
    id: 'call1', projectId: 'frame', episodeId: null, version: 1, kind: 'VOICE', provider: 'mock',
    status: 'SUCCEEDED', isMock: true, costBasis: 'MOCK', actualCostUsd: null,
    estimatedCostUsd: '3.50', maximumCostUsd: '5', repeated: false,
  };
  return {
    schema: 'studio.personal.v1', source: 'demo', currency: 'USD', complete: true,
    episodes: [{
      id: 'episode', frameProjectId: 'frame', storyProjectIds, status: 'APPROVED', expectedCalls: 8,
      targetSeconds: 1800, approvedCutId: 'final-cut', approvedDurationMs: 1_800_000, productionMinutes: 240, revisions: 1,
      operatorCents: 1000, overheadCents: 500,
    }],
    calls: [
      base,
      ...storyProjectIds.map((projectId, i) => ({
        ...base, projectId, id: 'art' + i, kind: 'IMAGE' as const, estimatedCostUsd: '27', maximumCostUsd: '30',
      })),
      { ...base, id: 'review', episodeId: 'episode', projectId: null, kind: 'AI', stage: 'review', estimatedCostUsd: '1.25' },
      { ...base, id: 'pickup', projectId: 'part3', kind: 'IMAGE', version: 2, repeated: true, estimatedCostUsd: '4.125' },
    ],
  };
}
