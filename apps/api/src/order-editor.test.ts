import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { matchEditorManifest, type EditorManifest, type EditorTicket } from './order-editor-contract.ts';

const ticket: EditorTicket = {
  schema: 'studio.editor.v1', workspaceId: 'test-studio', channelSlug: 'season-2',
  orderId: randomUUID(), orderVersion: 3, productionId: randomUUID(), projectId: randomUUID(),
  storyboardId: randomUUID(), storyboardVersion: 2, renderId: randomUUID(), assetId: randomUUID(), targetSeconds: 1200,
};
const manifest: EditorManifest = {
  ticket, checksPassed: true, contentType: 'video/mp4', sizeBytes: 1213312,
  checksumSha256: 'a'.repeat(64), durationMs: 1_200_000,
};

describe('offline editor handoff', () => {
  it('accepts an independently parsed matching ticket and tolerates JSON key order', () => {
    const reply = { ...manifest, ticket: Object.fromEntries(Object.entries(ticket).reverse()) };
    expect(matchEditorManifest(ticket, reply)).toEqual(manifest);
  });

  it('requires the exact customer studio, order, version and render assignment', () => {
    for (const change of [
      { workspaceId: 'other' }, { channelSlug: 'second' }, { orderId: randomUUID() }, { orderVersion: 2 },
      { productionId: randomUUID() }, { projectId: randomUUID() }, { storyboardId: randomUUID() },
      { storyboardVersion: 1 }, { renderId: randomUUID() }, { assetId: randomUUID() }, { targetSeconds: 1140 },
    ]) expect(() => matchEditorManifest(ticket, { ...manifest, ticket: { ...ticket, ...change } })).toThrow(/different production/);
  });

  it('rejects opaque paths, failed checks, malformed evidence and unknown schema versions', () => {
    for (const change of [
      { storageKey: 'other/film.mp4' }, { checksPassed: false }, { checksumSha256: 'a'.repeat(63) },
      { sizeBytes: Number.MAX_SAFE_INTEGER + 1 }, { sizeBytes: 0 }, { durationMs: -1 }, { contentType: 'video/webm' },
    ]) expect(() => matchEditorManifest(ticket, { ...manifest, ...change })).toThrow(/Invalid/);
    for (const patch of [{ workspaceId: 'owner' }, { schema: 'studio.editor.v2' }, { targetSeconds: 0 }, { path: 'unused' }]) {
      const invalid = { ...ticket, ...patch };
      expect(() => matchEditorManifest(invalid, { ...manifest, ticket: invalid })).toThrow(/Invalid/);
    }
  });
});
