import { randomUUID } from 'node:crypto';
import {
  boardScript, proofInput, type StudioBoard, type StudioProductionReport, type StudioProof,
} from '@docengine/core';
import { afterEach, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { studioFixture, type StudioFixture } from './order-studio-estimate-fixture.ts';

const db = useTestDatabase();
const base = '/api/billing/orders';
const color = '#fab134';
const scene = { visual: 'Private sketch', narration: 'Private trailer', caption: '', shot: 'auto', motion: 'auto', host: false } as const;
const board: StudioBoard = {
  version: 1, mode: 'auto', approved: 0, research: 'Private sources', title: 'Private project', outro: '', lettering: 'serif',
  style: 'coast', host: { name: 'Private host', face: 'amber', hair: 'curls', hairColor: 'ink', outfit: 'shirt', glasses: true, color },
  speed: 'natural', accent: 'auto', format: 'shorts', captions: 'plain', transition: 'cut', score: 'quiet', mix: 0, sfx: 'off',
  scenes: [scene, scene, scene],
  episode: {
    structure: 'anthology', minutes: 30, deliveryCaptions: true,
    parts: ['Hidden pier', 'The storm', 'Old ferry', 'Green light', 'Winter lake'].map((title, index) => ({
      title, seconds: 360, synopsis: 'Private notes', narration: 'Private words remain here.',
      ...(index === 1 && { style: 'noir' as const, host: true, shot: 'detail' as const, motion: 'push' as const }),
    })),
  },
};
const proof = proofInput(board, color, 1);
const privateText = /Private|Hidden pier|Old ferry|Green light|Winter lake|prompt|synopsis|example\.test/i;
let f: StudioFixture;
afterEach(async () => { await f.app.close(); });
const post = (payload: object, cookie = f.client.cookie, path = '/proof') =>
  f.app.inject({ method: 'POST', url: base + path, headers: { cookie, 'x-studio-action': '1' }, payload });
const report = (id: string, cookie = f.client.cookie) =>
  f.app.inject({ method: 'GET', url: base + '/' + id + '/production-check', headers: { cookie } });

async function noWork() {
  expect(await db.job.count()).toBe(0);
  expect(await db.orderProduction.count()).toBe(0);
  expect(await db.orderSpend.count()).toBe(0);
  expect(await db.providerCall.count()).toBe(0);
  expect(await db.billingReservation.count()).toBe(0);
  expect(await db.billingReceipt.count()).toBe(0);
}

it('renders a private PNG from one visual projection and refuses untrusted fields or unauthorised sessions', async () => {
  f = await studioFixture(db);
  expect(JSON.stringify(proof)).not.toMatch(privateText);
  expect(proof).toMatchObject({ title: 'The storm', index: 1, seconds: [360, 360, 360, 360, 360], shot: 'detail', motion: 'push' });
  const response = await post(proof);
  expect(response.statusCode).toBe(200);
  expect(response.headers['cache-control']).toContain('no-store');
  const { image, ...summary } = response.json<StudioProof>();
  expect(summary).toEqual({ index: 1, width: 720, height: 1280, startMs: 360000, durationMs: 360000 });
  const bytes = Buffer.from(image, 'base64');
  expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  expect(bytes.readUInt32BE(16)).toBe(summary.width);
  expect(bytes.readUInt32BE(20)).toBe(summary.height);
  expect(bytes.toString('latin1')).not.toMatch(privateText);
  for (const patch of [{ index: 5 }, { title: '' }, { seconds: [300, 301] }, { memberId: f.client.id },
    { notes: 'Private' }, { narration: 'Private' }, { host: board.host }, { orderId: randomUUID() }]) {
    const invalid = await post({ ...proof, ...patch });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.body).not.toMatch(privateText);
  }
  expect((await post(proof, '')).statusCode).toBe(401);
  for (const role of ['OWNER', 'PRODUCER', 'REVIEWER']) {
    expect((await post(proof, (await f.account(role)).cookie)).statusCode).toBe(403);
  }
  expect((await f.app.inject({ method: 'POST', url: base + '/proof', headers: { cookie: f.client.cookie }, payload: proof })).statusCode).toBe(403);
  expect(await db.billingOrder.count()).toBe(0);
  await noWork();
});

it('checks a real unpriced episode privately for the placing buyer and owner without revealing scripts or opening work', async () => {
  f = await studioFixture(db);
  const kit = { name: 'Private kit', audience: '', tone: '', voice: 'warm', look: 'paper', color };
  const request = await post({
    requestId: randomUUID(), kind: 'EPISODE', style: 'Storyboard episode', targetSeconds: 1800,
    brief: 'Private brief', creative: { kit, script: boardScript(board), board },
  }, f.client.cookie, '');
  expect(request.statusCode).toBe(201);
  const { id, status } = request.json();
  expect(status).toBe('REQUESTED');
  const initial = await db.billingOrder.findUniqueOrThrow({ where: { id } });
  for (const cookie of [f.client.cookie, (await f.account('OWNER')).cookie]) {
    const response = await report(id, cookie);
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.body).not.toMatch(privateText);
    expect(response.body).not.toContain('The storm');
    const result = response.json<StudioProductionReport>();
    expect(result).toMatchObject({ mode: 'rehearsal', plan: 'anthology', issue: null, transitions: 4, estimatedCaptions: true });
    expect(result.openings).toHaveLength(5);
    expect(result.openings[1]).toEqual({
      index: 1, startMs: 360000, durationMs: 360000, readSeconds: 2, words: 4,
      shot: 'CLOSE_UP', motion: 'PUSH_IN', style: 'noir', presenter: true, explicitCamera: true,
    });
  }
  expect((await report(id, '')).statusCode).toBe(401);
  expect((await report(id, (await f.account('CLIENT')).cookie)).statusCode).toBe(404);
  expect((await report(id, (await f.account('REVIEWER')).cookie)).statusCode).toBe(403);
  expect((await report(randomUUID())).statusCode).toBe(404);
  expect(await db.billingOrder.findUniqueOrThrow({ where: { id } })).toEqual(initial);
  expect(await db.billingOrderEvent.count()).toBe(1);
  await db.billingOrder.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
  expect((await report(id)).statusCode).toBe(404);
  await noWork();
});

it('does not register proof, estimate or production checks outside the rehearsal sandbox', async () => {
  f = await studioFixture(db, 'off');
  expect((await post(proof)).statusCode).toBe(404);
  expect((await post({ minutes: 1, structure: 'single', parts: [60] }, f.client.cookie, '/estimate')).statusCode).toBe(404);
  expect(f.app.hasRoute({ method: 'GET', url: base + '/:id/production-check' })).toBe(false);
  await noWork();
});
