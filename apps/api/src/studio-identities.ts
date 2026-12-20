import { createHash } from 'node:crypto';
import { boardIdentitySchema } from '@docengine/core';
import { ConflictError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { lockMember } from './billing-ledger.ts';
import type { AppContainer } from './container.ts';
import { checkProfile, isBoardSandbox } from './order-create.ts';
import { Kit } from './order-creative.ts';

const path = '/api/billing/orders/identities';
const limit = 8;
const id = z.uuid().toLowerCase();
const version = z.int().nonnegative();
const Entry = z.strictObject({
  id, name: z.string().trim().min(1).max(60).refine(s => !/[\u0000-\u001f]/.test(s)),
  kit: Kit, identity: boardIdentitySchema.refine(value => !value.host || !!value.host.name.trim(), 'Give your host a name.'),
});
const Command = z.discriminatedUnion('action', [
  Entry.extend({ action: z.literal('create'), version }),
  Entry.extend({ action: z.literal('update'), version }),
  z.strictObject({ action: z.literal('delete'), version, id }),
]);
const Library = z.strictObject({ version, items: z.array(Entry).max(limit), last: z.string().length(64) });
const nameKey = (value: string) => value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();

function read(value: unknown) {
  if (value === null) return { version: 0, items: [], last: null };
  return Library.parse(value);
}

// Keep request bookkeeping out of account downloads and API replies.
export function identityView(value: unknown) {
  const { version, items } = read(value);
  return { version, items };
}

export function changeIdentities(value: unknown, command: z.infer<typeof Command>) {
  const current = read(value);
  // A retry after a lost reply can safely repeat only the exact most recent write.
  const last = createHash('sha256').update(JSON.stringify(command)).digest('hex');
  if (last === current.last) return null;
  if (command.version !== current.version) throw new ConflictError('Your library changed. Refresh and select the identity again.');
  const items = current.items.slice();
  const index = items.findIndex(item => item.id === command.id);
  if (command.action === 'create') {
    if (index !== -1) throw new ConflictError('This identity already exists. Select it to update it.');
    if (items.length >= limit) throw new ConflictError('Your library is full. Delete an identity or update an existing one.');
  } else if (index === -1) throw new ConflictError('Identity unavailable. Refresh and choose a saved identity.');

  if (command.action === 'delete') items.splice(index, 1);
  else {
    const { id, name, kit, identity } = command;
    if (items.some(item => item.id !== id && nameKey(item.name) === nameKey(name))) {
      throw new ConflictError('That name is already saved. Pick a different name or update the existing identity.');
    }
    items[index < 0 ? items.length : index] = { id, name, kit, identity };
  }
  return { version: current.version + 1, items, last };
}

type Buyer = (req: FastifyRequest, role: 'CLIENT') => { id: string };
export function registerIdentities(app: FastifyInstance, c: AppContainer, actor: Buyer) {
  if (!isBoardSandbox(c.env)) return;
  app.get(path, async req => {
    const { id } = actor(req, 'CLIENT');
    const member = await c.db.studioMember.findUniqueOrThrow({ where: { id }, select: { identityLibrary: true } });
    return identityView(member.identityLibrary);
  });
  app.post(path, { bodyLimit: 16_384 }, async req => {
    const { id } = actor(req, 'CLIENT');
    const command = Command.parse(req.body);
    return c.db.$transaction(async tx => {
      await lockMember(tx, id);
      await checkProfile(tx, id);
      const member = await tx.studioMember.findUniqueOrThrow({ where: { id }, select: { identityLibrary: true } });
      const next = changeIdentities(member.identityLibrary, command);
      if (next) await tx.studioMember.update({ where: { id }, data: { identityLibrary: next }, select: { id: true } });
      return identityView(next ?? member.identityLibrary);
    });
  });
}
