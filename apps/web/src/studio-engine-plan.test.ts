import { parseStudioEnginePlan, type StudioEngineDestination, type StudioEnginePreview } from '@docengine/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StudioSessionView } from './studio-account.tsx';
import { PlanSummary } from './studio-engine-import.tsx';
import {
  canImportPlan, checkDestination, checkPreview, compatibleChannels, PlanConflict, planRequest,
  readEnginePlan, sendPlan, type PlanChannel,
} from './studio-engine-plan.ts';
import { ScriptFiles } from './studio-episode-script.tsx';

const plan = readEnginePlan(JSON.stringify({
  schema: 'studio.plan.v1', structure: 'anthology', minutes: 30,
  parts: Array.from({ length: 5 }, (_, i) => ({ title: 'Harbour ' + (i + 1), seconds: 360 })),
}));
const film = readEnginePlan(JSON.stringify({
  ...plan, structure: 'single', parts: [{ title: 'Harbour lights', seconds: 1800 }],
}));
const channel = { id: 'b8027eb8-f127-4a5d-ac04-ef6f77995071', name: 'Field notes', guideVersion: 2 };
const request = planRequest(plan, channel.id, '50.00')!;
const preview: StudioEnginePreview = { plan, digest: 'd'.repeat(64), channel, existing: null, capCents: 4000 };
const id = 'ed64ac09-37fd-4e62-aa12-d3282edfca57';
const draft: StudioEngineDestination = { kind: 'anthology', id, href: '/episodes/' + id };

afterEach(() => { vi.unstubAllGlobals(); });

describe('moving a storyboard to production', () => {
  it('requires a production owner account without customer billing', () => {
    const user = { id: 'one', name: 'A', email: 'a@example.test', role: 'OWNER' } as const;
    const owner: StudioSessionView = { mode: 'accounts', workspace: { id: 'studio', name: 'Studio', kind: 'owner', billing: 'off' }, user };
    expect(canImportPlan(owner)).toBe(true);
    for (const role of ['PRODUCER', 'REVIEWER', 'CLIENT'] as const) {
      expect(canImportPlan({ ...owner, user: { ...user, role } })).toBe(false);
    }
    expect(canImportPlan({ ...owner, mode: 'legacy' })).toBe(false);
    expect(canImportPlan({ ...owner, user: null })).toBe(false);
    expect(canImportPlan({ ...owner, workspace: { ...owner.workspace, kind: 'customer' } })).toBe(false);
    expect(canImportPlan({ ...owner, workspace: { ...owner.workspace, billing: 'sandbox' } })).toBe(false);
  });

  it('shows the export instructions only for a permitted handoff and previews every story and time', () => {
    const files = (handoff: boolean) => renderToStaticMarkup(createElement(ScriptFiles, {
      plan: parseStudioEnginePlan(plan), speed: 'natural', handoff,
    }));
    expect(files(false)).not.toContain('Import engine plan');
    expect(files(true)).toContain('Import engine plan');
    const html = renderToStaticMarkup(createElement(PlanSummary, { plan }));
    for (const part of plan.parts) expect(html).toContain(part.title);
    expect(html).toContain('0:00 – 6:00');
    expect(html).toContain('24:00 – 30:00');
    expect(renderToStaticMarkup(createElement(PlanSummary, { plan: film }))).toContain('Single film');
  });

  it('rejects invalid exports and hidden fields before upload', () => {
    for (const value of [
      { ...plan, priceCents: 200 }, { ...plan, userId: 'client' }, { ...plan, schema: 'unknown' },
      { ...plan, parts: plan.parts.map(part => ({ ...part, narration: 'private' })) },
      { ...plan, parts: plan.parts.map(part => ({ ...part, title: 'Repeated' })) },
      { ...film, parts: [{ title: 'Harbour lights', seconds: 20 }] },
    ]) expect(() => readEnginePlan(JSON.stringify(value))).toThrow();
    expect(() => readEnginePlan('{')).toThrow();
  });

  it('limits destinations to matching active channels with a guide', () => {
    const stories: PlanChannel = { ...channel, internal: false, status: 'ACTIVE', format: 'EPISODE' };
    const films: PlanChannel = { ...stories, format: 'FILM' };
    const choices: PlanChannel[] = [
      films, stories, { ...stories, internal: true }, { ...stories, status: 'ARCHIVED' },
      { ...stories, format: null }, { ...stories, guideVersion: null },
    ];
    expect(compatibleChannels(choices, plan, true)).toEqual([stories]);
    expect(compatibleChannels(choices, plan, false)).toEqual([]);
    expect(compatibleChannels(choices, film, false)).toEqual([films]);
  });

  it('requires an explicit episode limit in cents and omits that field entirely for film ideas', () => {
    for (const amount of ['', '0.99', '-4', '0x10', '1e1', '1.234', '1000.01']) {
      expect(planRequest(plan, channel.id, amount)).toBeNull();
    }
    expect(planRequest(plan, '', '1')).toBeNull();
    expect(planRequest(plan, channel.id, '1')?.capCents).toBe(100);
    expect(planRequest(plan, channel.id, '1.05')?.capCents).toBe(105);
    expect(planRequest(plan, channel.id, '1000')?.capCents).toBe(100000);
    expect(planRequest(film, channel.id, '20')).toEqual({ channelId: channel.id, plan: film });
  });

  it('checks the reviewed plan, channel, limit, digest and safe destination', () => {
    expect(checkPreview(preview, request)).toEqual(preview);
    for (const changed of [
      { plan: film }, { digest: '' }, { capCents: 5001 }, { capCents: null },
      { channel: { ...channel, id } }, { channel: { ...channel, guideVersion: 0 } },
      { existing: { ...draft, href: 'https://example.test' } },
    ]) expect(() => checkPreview({ ...preview, ...changed }, request)).toThrow();
    expect(() => checkDestination(draft, film)).toThrow();
    expect(() => checkDestination({ ...draft, href: '/episodes/' + channel.id }, plan)).toThrow();
    expect(checkDestination({ id, kind: 'film', href: '/projects/' + id }, film).id).toBe(id);
  });

  it('previews without creation, then confirms the exact requested amount even when the guide reduces the limit', async () => {
    const post = vi.fn().mockResolvedValueOnce(Response.json(preview)).mockResolvedValueOnce(Response.json(draft));
    vi.stubGlobal('fetch', post);
    expect(await sendPlan('one', request)).toEqual(preview);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('/api/studio/engine-plan/preview', expect.objectContaining({
      method: 'POST', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      headers: expect.objectContaining({ 'x-studio-action': '1', 'x-studio-member': 'one' }),
      body: JSON.stringify({ channelId: channel.id, plan, capCents: 5000 }),
    }));
    expect(await sendPlan('one', request, preview)).toEqual(draft);
    expect(post).toHaveBeenCalledWith('/api/studio/engine-plan/import', expect.objectContaining({
      body: JSON.stringify({ ...request, digest: preview.digest, confirm: true }),
    }));
  });

  it('only relays known guide conflicts to the owner', async () => {
    const conflict = 'Choose a runtime of 15 to 20 minutes for this story count.';
    const post = vi.fn()
      .mockResolvedValueOnce(Response.json({ message: conflict }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ message: conflict + ' Private details.' }, { status: 409 }));
    vi.stubGlobal('fetch', post);
    await expect(sendPlan('one', request)).rejects.toThrow(new PlanConflict(conflict));
    await expect(sendPlan('one', request)).rejects.toThrow('Studio could not complete the request.');
  });

  it('never submits a changed preview or a duplicate, and keeps server error details private', async () => {
    const post = vi.fn().mockResolvedValueOnce(new Response('private internal error', { status: 409 }));
    vi.stubGlobal('fetch', post);
    await expect(sendPlan('one', request, { ...preview, existing: draft })).rejects.toThrow();
    await expect(sendPlan('one', { ...request, channelId: id }, preview)).rejects.toThrow();
    expect(post).not.toHaveBeenCalled();
    await expect(sendPlan('one', request, preview)).rejects.toThrow('Studio could not complete the request.');
  });
});
