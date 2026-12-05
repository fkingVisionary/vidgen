import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HISTORY_ECONOMICS_CHANNEL, type BrandFileView, type ChannelBrandView } from '@docengine/core';
import { brandRoot, seedAnimationLibrary, seedSayWhat } from '@docengine/animation';
import { BRAND_REGISTRY, SAY_WHAT_APPROVED_COSTUMES, SAY_WHAT_BRAND_FILES, SAY_WHAT_CHANNEL, SAY_WHAT_COSTUME_FILES, sayWhatBrandFile } from '@docengine/channel';
import type { Prisma } from '@docengine/database';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { buildApp } from '../app.ts';
import { createContainer } from '../container.ts';
import { parseEnv } from '../env.ts';

/**
 * The brand board (GET /api/channels/:ref/brand) and the brand files on the
 * media route, against a real database and MOCK storage: a seeded Say What?
 * lists its files by group with their approval; a channel without a brand
 * set gets the empty view and an unknown one a 404; a brand vector and a
 * brand font are served, the vector locked down (on every kind of answer, and
 * any SVG the route serves); every other vector or font, and every kind
 * refused before, stays refused; a newer version that waits is shown beside
 * the approved one; the board lists only what the media route serves; and
 * nothing here writes.
 */

const db = useTestDatabase();
const ROOT = brandRoot();
const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
const json = (v: unknown) => v as Prisma.InputJsonValue;

async function start() {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent' });
  const c = createContainer(env, pino({ level: 'silent' }), { db });
  return { c, app: await buildApp(c) };
}

/** Say What? as a deploy seeds it, its brand files in the app's own (MOCK) storage. */
async function seedBrand(c: Awaited<ReturnType<typeof start>>['c']) {
  const r = await seedSayWhat(db, c.providers.storage, { voice: { model: 'test-voice-model', outputFormat: 'mp3_44100_128' } });
  if (r.skipped) throw new Error(`The seed was skipped: ${r.reason}`);
  return r;
}

/** The thumbnails' costumes (SW-035), registered by the seed beside the brand set: THUMB-1's eight approved by the owner (2026-12-06), the rest awaiting. */
const COSTUMES = SAY_WHAT_COSTUME_FILES.length;
const APPROVED_COSTUMES = SAY_WHAT_APPROVED_COSTUMES.length;
const WAITING_COSTUMES = COSTUMES - APPROVED_COSTUMES;
const byGroupFiles = (view: ChannelBrandView, key: string) => view.groups.find((g) => g.key === key)?.files ?? [];
const approvalOf = (view: ChannelBrandView, key: string) => view.groups.find((g) => g.key === key)?.approval;

const fileOf = (view: ChannelBrandView, role: string): BrandFileView => {
  const f = view.groups.flatMap((g) => g.files).find((x) => x.role === role);
  if (!f) throw new Error(`The view has no file with the role ${role}`);
  return f;
};

describe('the brand board', () => {
  it('lists the seeded Say What? set by group, each file with its media URL, size and approval, and the palette, fonts and tagline of its profile', async () => {
    const { c, app } = await start();
    try {
      const seeded = await seedBrand(c);
      const res = await app.inject({ method: 'GET', url: `/api/channels/${SAY_WHAT_CHANNEL.slug}/brand` });
      expect(res.statusCode).toBe(200);
      const view = res.json<ChannelBrandView>();
      expect(view.channel).toEqual({ id: seeded.channelId, slug: 'say-what', name: 'Say What?' });
      // The seed publishes the cut-out cartoon look on top of the first guide (SW-021): version 2.
      expect(view.guideVersion).toBe(2);
      // The set approved; the thumbnails' costumes (SW-035) beside it: THUMB-1's approved by the owner, the rest awaiting.
      expect(view.set).toEqual({ name: 'say-what', version: 1, files: SAY_WHAT_BRAND_FILES.length + COSTUMES, approved: SAY_WHAT_BRAND_FILES.length + APPROVED_COSTUMES, awaitingOwner: WAITING_COSTUMES, dates: ['2026-12-03', '2026-12-06'], decisions: ['SW-013', 'SW-014', 'SW-035'], notes: [] });
      expect(view.tagline).toBe('That Actually Happened.');

      // Every registered file once, in its group, in the order the profile names them.
      expect(view.groups.map((g) => [g.key, g.label, g.files.length])).toEqual([
        ['logos', 'Logo', 9],
        ['mascot', 'Mascot', 1],
        ['expressions', 'Expressions', 6],
        ['poses', 'Poses', 5],
        ['views', 'Other views', 3],
        ['mouths', 'Talking mouths', 18],
        ['fonts', 'Fonts', 3],
        ['costumes', 'Thumbnail costumes', COSTUMES],
      ]);
      const all = view.groups.flatMap((g) => g.files);
      expect(all.map((f) => f.role).sort()).toEqual([...SAY_WHAT_BRAND_FILES, ...SAY_WHAT_COSTUME_FILES].map((f) => f.role).sort());
      expect(byGroupFiles(view, 'costumes').map((f) => [f.label, f.approval.status]).sort()).toEqual(SAY_WHAT_COSTUME_FILES.map((f) => [f.role.slice('costume.'.length).replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()), (SAY_WHAT_APPROVED_COSTUMES as readonly string[]).includes(f.role.slice('costume.'.length)) ? 'approved' : 'awaiting-owner']).sort());
      const rows = new Map((await db.mediaAsset.findMany({ where: { channelId: seeded.channelId } })).map((a) => [a.id, a]));
      for (const f of all) {
        const row = rows.get(f.assetId)!;
        expect(f).toMatchObject({ kind: row.kind, mimeType: row.mimeType, url: `/api/media/${f.assetId}`, version: 1, sizeBytes: Number(row.sizeBytes) });
        expect((row.metadata as { role: string }).role).toBe(f.role);
      }
      const byGroup = (key: string) => view.groups.find((g) => g.key === key)!;
      expect(byGroup('expressions').files.map((f) => f.label)).toEqual(['Neutral', 'Thinking', 'Shocked', 'Excited', 'Skeptical', 'Investigating']);
      expect(byGroup('poses').files.map((f) => f.label)).toEqual(['Presenting', 'Investigating', 'Reading question', 'Shocked', 'Shrug laugh']);
      expect(byGroup('views').files.map((f) => f.label)).toEqual(['Three quarter', 'Side', 'Back']);
      expect(byGroup('logos').files.map((f) => f.label)).toEqual(['Stacked', 'Horizontal', 'Wordmark tagline', 'App icon', 'Profile icon', 'Mono icon', 'Stacked, outlined', 'Horizontal, outlined', 'Wordmark tagline, outlined']);

      // The approval record: the set with SW-013, the mouths on their own with SW-014.
      expect(fileOf(view, 'mascot.master')).toMatchObject({ label: 'Front', kind: 'VECTOR', mimeType: 'image/svg+xml', size: { width: 1000, height: 1400, unit: 'viewBox' }, viewBox: '0 0 1000 1400', approval: { status: 'approved', by: 'owner', decision: 'SW-013', date: '2026-12-03' } });
      expect(fileOf(view, 'mascot.mouth.excited_half').approval).toEqual({ status: 'approved', by: 'owner', decision: 'SW-014', date: '2026-12-03' });
      expect(byGroup('mascot').approval).toEqual({ approved: 1, awaitingOwner: 0, dates: ['2026-12-03'], decisions: ['SW-013'], notes: [] });
      expect(byGroup('mouths').approval).toEqual({ approved: 18, awaitingOwner: 0, dates: ['2026-12-03'], decisions: ['SW-014'], notes: [] });
      // The costumes: THUMB-1's eight approved with the owner's words (SW-035, 2026-12-06), the rest awaiting.
      expect(byGroup('costumes').approval).toEqual({ approved: APPROVED_COSTUMES, awaitingOwner: WAITING_COSTUMES, dates: ['2026-12-06'], decisions: ['SW-035'], notes: [] });
      expect(fileOf(view, `costume.${SAY_WHAT_APPROVED_COSTUMES[0]}`)).toMatchObject({ approval: { status: 'approved', decision: 'SW-035', date: '2026-12-06' }, costume: { key: SAY_WHAT_APPROVED_COSTUMES[0], origin: 'hand-made', name: null } });
      // Every file is approved, so none carries a version that waits.
      expect(all.every((f) => f.waiting === null)).toBe(true);

      // The mouths by expression, each beside its face: the expression's head, or the master's screen for its own face.
      const mouths = byGroup('mouths');
      expect(mouths.sets.map((s) => [s.key, s.label, s.files.map((f) => f.label)])).toEqual(
        ['default', 'excited', 'shocked', 'thinking', 'investigating', 'skeptical'].map((e) => [e, e[0]!.toUpperCase() + e.slice(1), ['Closed', 'Half open', 'Open']]),
      );
      expect(mouths.sets[0]).toMatchObject({ face: { role: 'mascot.master' }, faceRegion: { x: 282, y: 317, width: 498, height: 393 } });
      expect(mouths.sets[1]).toMatchObject({ face: { role: 'mascot.head.excited' }, faceRegion: null });

      // A logo with live text is drawn from its outlined copy; an icon, which has none, from itself.
      const stacked = fileOf(view, 'logo.stacked');
      const outlined = fileOf(view, 'logo.outlined.stacked');
      expect(stacked).toMatchObject({ previewUrl: outlined.url, outlineOf: null });
      expect(outlined).toMatchObject({ previewUrl: outlined.url, outlineOf: 'logo.stacked' });
      expect(fileOf(view, 'logo.icon_app')).toMatchObject({ previewUrl: fileOf(view, 'logo.icon_app').url, outlineOf: null });

      // The palette and the fonts as the profile states them, each font with its registered file.
      expect(view.palette).toEqual([
        { token: 'primary-yellow', name: 'Primary yellow', hex: '#FFD700' },
        { token: 'white', name: 'White', hex: '#FFFFFF' },
        { token: 'near-black', name: 'Near black', hex: '#0B0B0E' },
        { token: 'accent-red', name: 'Accent red', hex: '#E53935' },
        { token: 'yellow-cel-shade', name: 'Yellow cel shade', hex: '#F2AE00' },
        { token: 'white-cel-shade', name: 'White cel shade', hex: '#D4DEE8' },
      ]);
      expect(view.fonts).toMatchObject([
        { family: 'Bebas Neue', weights: [400], uses: [{ key: 'titles', label: 'Titles', weights: [400] }], licence: 'SIL Open Font License 1.1', files: [{ role: 'font.bebas-neue-400', label: 'Bebas Neue 400', kind: 'FONT', mimeType: 'font/ttf', previewUrl: null, style: 'normal', weightRange: '400' }] },
        {
          family: 'Montserrat',
          weights: [400, 500, 800],
          uses: [{ key: 'headlines', label: 'Headlines', weights: [800] }, { key: 'support', label: 'Support', weights: [400, 500] }],
          files: [{ role: 'font.montserrat-100-900', label: 'Montserrat 100–900', style: 'normal', weightRange: '100 900' }, { role: 'font.montserrat-italic-100-900', label: 'Montserrat Italic 100–900', style: 'italic', weightRange: '100 900' }],
        },
      ]);
      expect(view.fonts).toHaveLength(2);

      // By id as by slug.
      expect((await app.inject({ method: 'GET', url: `/api/channels/${seeded.channelId}/brand` })).json()).toEqual(view);
    } finally {
      await app.close();
      await c.close();
    }
  });

  it('gives a channel with no brand set an empty, well-formed view, and an unknown channel a 404', async () => {
    const { c, app } = await start();
    try {
      await seedAnimationLibrary(db);
      const res = await app.inject({ method: 'GET', url: `/api/channels/${HISTORY_ECONOMICS_CHANNEL.slug}/brand` });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ channel: { id: expect.any(String), slug: HISTORY_ECONOMICS_CHANNEL.slug, name: 'History & Economics' }, guideVersion: expect.any(Number), set: null, tagline: null, palette: [], fonts: [], groups: [] });

      const unknown = await app.inject({ method: 'GET', url: '/api/channels/no-such-channel/brand' });
      expect(unknown.statusCode).toBe(404);
      expect(unknown.json()).toMatchObject({ error: 'NOT_FOUND' });
      expect((await app.inject({ method: 'GET', url: '/api/channels/01900000-0000-7000-8000-000000000000/brand' })).statusCode).toBe(404);
    } finally {
      await app.close();
      await c.close();
    }
  });

  it('is read-only: the brand path takes no write, and reading it changes nothing', async () => {
    const { c, app } = await start();
    try {
      await seedBrand(c);
      const before = { assets: await db.mediaAsset.count(), guides: await db.channelStyleGuide.count() };
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
        expect((await app.inject({ method, url: `/api/channels/${SAY_WHAT_CHANNEL.slug}/brand`, payload: {} })).statusCode).toBe(404);
      }
      const view = (await app.inject({ method: 'GET', url: `/api/channels/${SAY_WHAT_CHANNEL.slug}/brand` })).json<ChannelBrandView>();
      const master = fileOf(view, 'mascot.master');
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
        expect((await app.inject({ method, url: master.url, payload: {} })).statusCode).toBe(404);
      }
      expect({ assets: await db.mediaAsset.count(), guides: await db.channelStyleGuide.count() }).toEqual(before);
    } finally {
      await app.close();
      await c.close();
    }
  });
});

describe('the owner decides the costumes (COSTUME-2)', () => {
  const url = (path: string) => `/api/channels/${SAY_WHAT_CHANNEL.slug}/brand/costumes/${path}`;
  const waitingKeys = () => SAY_WHAT_COSTUME_FILES.map((f) => f.role.slice('costume.'.length)).filter((k) => !(SAY_WHAT_APPROVED_COSTUMES as readonly string[]).includes(k));

  it('approves one, removes one (never shown or approved again), refuses a second decision, then approves every one waiting; the Needs-you card follows', async () => {
    const { c, app } = await start();
    try {
      await seedBrand(c);
      const [first, second] = waitingKeys() as [string, string];
      const card = async () => (await app.inject({ method: 'GET', url: '/api/inbox' })).json<{ cards: { kind: string; label: string; subject: { href: string } }[] }>().cards.filter((x) => x.kind === 'COSTUMES_WAITING');
      expect(await card()).toEqual([expect.objectContaining({ label: `Costumes waiting for your OK (${WAITING_COSTUMES})`, subject: expect.objectContaining({ href: '/channels/say-what#costumes' }) })]);

      const approved = await app.inject({ method: 'POST', url: url(`${first}/approve`) });
      expect(approved.statusCode, approved.body).toBe(200);
      let view = approved.json<ChannelBrandView>();
      expect(fileOf(view, `costume.${first}`).approval.status).toBe('approved');
      expect(byGroupFiles(view, 'costumes').length).toBe(COSTUMES);
      expect(view.set?.awaitingOwner).toBe(WAITING_COSTUMES - 1);
      // Not approved twice.
      expect((await app.inject({ method: 'POST', url: url(`${first}/approve`) })).statusCode).toBe(409);

      const removed = await app.inject({ method: 'POST', url: url(`${second}/remove`) });
      expect(removed.statusCode, removed.body).toBe(200);
      view = removed.json<ChannelBrandView>();
      // A removed costume is not shown and never drawn again; it cannot be approved or removed again.
      expect(byGroupFiles(view, 'costumes').map((f) => f.role)).not.toContain(`costume.${second}`);
      expect(byGroupFiles(view, 'costumes').length).toBe(COSTUMES - 1);
      expect([404, 409]).toContain((await app.inject({ method: 'POST', url: url(`${second}/approve`) })).statusCode);
      const row = await db.mediaAsset.findFirstOrThrow({ where: { metadata: { path: ['role'], equals: `costume.${second}` } }, select: { metadata: true } });
      expect(row.metadata).toMatchObject({ approval: 'removed', decidedBy: expect.any(String), decidedAt: expect.any(String) });

      // Unknown costumes, and decisions that are not one, are refused.
      expect((await app.inject({ method: 'POST', url: url('no-such-costume/approve') })).statusCode).toBe(404);
      expect((await app.inject({ method: 'POST', url: url(`${first}/keep`) })).statusCode).toBe(400);
      expect((await app.inject({ method: 'POST', url: `/api/channels/no-such-channel/brand/costumes/approve-all` })).statusCode).toBe(404);

      const all = await app.inject({ method: 'POST', url: url('approve-all') });
      expect(all.statusCode, all.body).toBe(200);
      view = all.json<ChannelBrandView>();
      expect(view.set?.awaitingOwner).toBe(0);
      expect(approvalOf(view, 'costumes')).toMatchObject({ approved: COSTUMES - 1, awaitingOwner: 0 });
      expect(await card()).toEqual([]);
      // Nothing waits: approving all again approves nothing and changes nothing.
      expect((await app.inject({ method: 'POST', url: url('approve-all') })).json<ChannelBrandView>()).toEqual(view);
    } finally {
      await app.close();
      await c.close();
    }
  });
});

describe('a brand file that waits, and a row the media route refuses', () => {
  it('shows the approved version of a role with the waiting one beside it, and the same master as the cast library', async () => {
    const { c, app } = await start();
    try {
      const seeded = await seedBrand(c);
      const before = (await app.inject({ method: 'GET', url: `/api/channels/${SAY_WHAT_CHANNEL.slug}/brand` })).json<ChannelBrandView>();
      // A second version of two files, registered ahead of the owner's approval.
      const register = async (role: string, extra: Record<string, unknown> = {}) => {
        const storageKey = `test/v2/${role}.svg`;
        await c.providers.storage.put(storageKey, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>', { contentType: 'image/svg+xml' });
        return db.mediaAsset.create({ data: { kind: 'VECTOR', channelId: seeded.channelId, storageKey, mimeType: 'image/svg+xml', width: 10, height: 10, metadata: json({ registry: BRAND_REGISTRY, role, brandSet: 'say-what', version: 2, approval: 'awaiting-owner', viewBox: '0 0 10 10', ...extra }) } });
      };
      const shocked2 = await register('mascot.head.shocked');
      const master2 = await register('mascot.master');
      const view = (await app.inject({ method: 'GET', url: `/api/channels/${SAY_WHAT_CHANNEL.slug}/brand` })).json<ChannelBrandView>();

      expect(view.set).toMatchObject({ version: 1, files: 47 + COSTUMES, approved: 45 + APPROVED_COSTUMES, awaitingOwner: 2 + WAITING_COSTUMES });
      expect(view.groups.reduce((n, g) => n + g.approval.approved + g.approval.awaitingOwner, 0)).toBe(47 + COSTUMES);
      // The same roles in the same order as before: the waiting files took no approved file's place.
      expect(view.groups.map((g) => g.files.map((f) => f.assetId))).toEqual(before.groups.map((g) => g.files.map((f) => f.assetId)));
      const shocked = fileOf(view, 'mascot.head.shocked');
      expect(shocked).toMatchObject({ assetId: fileOf(before, 'mascot.head.shocked').assetId, version: 1, approval: { status: 'approved', decision: 'SW-013' } });
      expect(shocked.waiting).toMatchObject({ assetId: shocked2.id, role: 'mascot.head.shocked', label: 'Shocked', version: 2, url: `/api/media/${shocked2.id}`, approval: { status: 'awaiting-owner', by: null, decision: null, date: null } });
      expect(view.groups.find((g) => g.key === 'expressions')!.approval).toMatchObject({ approved: 6, awaitingOwner: 1 });
      expect(view.groups.flatMap((g) => g.files).filter((f) => f.waiting).map((f) => f.role).sort()).toEqual(['mascot.head.shocked', 'mascot.master']);

      // The board's mascot, the face of its default mouths and the cast library's presenter are one file: the approved master.
      const master = fileOf(view, 'mascot.master');
      expect(master).toMatchObject({ assetId: fileOf(before, 'mascot.master').assetId, approval: { status: 'approved' }, waiting: { assetId: master2.id } });
      expect(view.groups.find((g) => g.key === 'mouths')!.sets[0]!.face).toMatchObject({ assetId: master.assetId });
      const cast = (await app.inject({ method: 'GET', url: `/api/channels/${SAY_WHAT_CHANNEL.slug}/cast` })).json<{ characters: { spriteUrl: string }[] }>();
      expect(cast.characters[0]!.spriteUrl).toBe(master.url);

      // A waiting file is served (the owner must see it to approve it), locked down like every other.
      const waiting = await app.inject({ method: 'GET', url: shocked.waiting!.url });
      expect([waiting.statusCode, waiting.headers['content-type'], waiting.headers['content-security-policy']]).toEqual([200, 'image/svg+xml', SVG_CSP]);
    } finally {
      await app.close();
      await c.close();
    }
  });

  it('lists only the registry rows the media route serves, each with the type it is served with', async () => {
    const { c, app } = await start();
    try {
      const seeded = await seedBrand(c);
      const row = async (key: string, data: Omit<Prisma.MediaAssetUncheckedCreateInput, 'storageKey' | 'channelId'>, role: unknown) => {
        await c.providers.storage.put(key, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>', { contentType: data.mimeType });
        return db.mediaAsset.create({ data: { ...data, channelId: seeded.channelId, storageKey: key, metadata: json({ registry: BRAND_REGISTRY, role, brandSet: 'say-what', version: 1, approval: 'approved' }) } });
      };
      // Marked as brand files, but the media route refuses each by rule.
      const refused = [
        await row('test/list/doc.pdf', { kind: 'DOCUMENT', mimeType: 'application/pdf' }, 'template.contract'),
        await row('test/list/page.svg', { kind: 'VECTOR', mimeType: 'text/html' }, 'logo.page'),
        await row('test/list/script.ttf', { kind: 'FONT', mimeType: 'text/javascript' }, 'font.script-400'),
        await row('test/list/blank.svg', { kind: 'VECTOR', mimeType: 'image/svg+xml' }, '  '),
        await row('test/list/empty.svg', { kind: 'VECTOR', mimeType: 'image/svg+xml' }, ''),
      ];
      // Marked as brand files and served: a picture of a kind the route always served, and a vector typed loosely.
      const photo = await row('test/list/photo.png', { kind: 'IMAGE', mimeType: 'image/png', width: 640, height: 480 }, 'photo.owner');
      const loose = await row('test/list/loose.svg', { kind: 'VECTOR', mimeType: 'IMAGE/SVG+XML; charset=utf-8' }, 'template.end_card');

      const view = (await app.inject({ method: 'GET', url: `/api/channels/${SAY_WHAT_CHANNEL.slug}/brand` })).json<ChannelBrandView>();
      const listed = view.groups.flatMap((g) => g.files);
      for (const r of refused) {
        expect(listed.some((f) => f.assetId === r.id)).toBe(false);
        expect((await app.inject({ method: 'GET', url: `/api/media/${r.id}` })).statusCode).toBe(404);
      }
      expect(view.set).toMatchObject({ files: SAY_WHAT_BRAND_FILES.length + COSTUMES + 2 });
      expect(view.groups.find((g) => g.key === 'other')!.files.map((f) => [f.assetId, f.role, f.label, f.mimeType])).toEqual([
        [photo.id, 'photo.owner', 'Photo owner', 'image/png'],
        [loose.id, 'template.end_card', 'Template end card', 'image/svg+xml'],
      ]);
      // No tile has a URL the route refuses, and each answers with the type the view states.
      for (const f of listed) {
        const r = await app.inject({ method: 'HEAD', url: f.url });
        expect([f.role, r.statusCode, r.headers['content-type']]).toEqual([f.role, 200, f.mimeType]);
      }
    } finally {
      await app.close();
      await c.close();
    }
  });
});

describe('brand files on the media route', () => {
  it('serves a brand vector as a locked-down SVG and a brand font with its own type, and the presenter cast picture with them', async () => {
    const { c, app } = await start();
    try {
      await seedBrand(c);
      const view = (await app.inject({ method: 'GET', url: `/api/channels/${SAY_WHAT_CHANNEL.slug}/brand` })).json<ChannelBrandView>();

      const master = fileOf(view, 'mascot.master');
      const svg = await app.inject({ method: 'GET', url: master.url });
      expect(svg.statusCode).toBe(200);
      expect(svg.headers['content-type']).toBe('image/svg+xml');
      expect(svg.headers['x-content-type-options']).toBe('nosniff');
      expect(svg.headers['content-security-policy']).toBe(SVG_CSP);
      expect(svg.headers['x-frame-options']).toBe('DENY');
      const onDisk = readFileSync(join(ROOT, sayWhatBrandFile('mascot.master').path));
      expect(svg.rawPayload.equals(onDisk)).toBe(true);
      // A part of it (a range) is locked down as the whole is.
      const part = await app.inject({ method: 'GET', url: master.url, headers: { range: 'bytes=0-99' } });
      expect(part.statusCode).toBe(206);
      expect(part.headers['content-type']).toBe('image/svg+xml');
      expect(part.headers['content-security-policy']).toBe(SVG_CSP);

      const font = view.fonts[0]!.files[0]!;
      const ttf = await app.inject({ method: 'GET', url: font.url });
      expect(ttf.statusCode).toBe(200);
      expect(ttf.headers['content-type']).toBe('font/ttf');
      expect(ttf.headers['x-content-type-options']).toBe('nosniff');
      expect(createHash('sha256').update(ttf.rawPayload).digest('hex')).toBe(createHash('sha256').update(readFileSync(join(ROOT, sayWhatBrandFile('font.bebas-neue-400').path))).digest('hex'));

      // Every file the board names is served, a picture as an SVG.
      for (const f of view.groups.flatMap((g) => g.files)) {
        const r = await app.inject({ method: 'GET', url: f.url });
        expect([f.role, r.statusCode, r.headers['content-type']]).toEqual([f.role, 200, f.mimeType]);
      }

      // The presenter's cast picture is the vector master: it was a 404, and is the same locked-down SVG now.
      const cast = (await app.inject({ method: 'GET', url: `/api/channels/${SAY_WHAT_CHANNEL.slug}/cast` })).json<{ characters: { key: string; spriteUrl: string }[] }>();
      expect(cast.characters).toHaveLength(1);
      expect(cast.characters[0]!.spriteUrl).toBe(master.url);
      const sprite = await app.inject({ method: 'GET', url: cast.characters[0]!.spriteUrl });
      expect([sprite.statusCode, sprite.headers['content-type'], sprite.headers['content-security-policy']]).toEqual([200, 'image/svg+xml', SVG_CSP]);

      // The lock holds on every kind of answer, not only on the file itself: a HEAD, and a range past the end.
      const locked = (r: { headers: Record<string, unknown> }) => [r.headers['content-type'], r.headers['x-content-type-options'], r.headers['content-security-policy'], r.headers['x-frame-options']];
      const LOCKED = ['image/svg+xml', 'nosniff', SVG_CSP, 'DENY'];
      const head = await app.inject({ method: 'HEAD', url: master.url });
      expect(head.statusCode).toBe(200);
      expect(head.rawPayload.byteLength).toBe(0);
      expect(locked(head)).toEqual(LOCKED);
      const past = await app.inject({ method: 'GET', url: master.url, headers: { range: `bytes=${onDisk.byteLength + 10}-` } });
      expect(past.statusCode).toBe(416);
      expect(locked(past)).toEqual(LOCKED);

      // It is the route's, not the brand files': any SVG this route serves is locked down, here a picture of a kind
      // served before that happens to be typed as an SVG.
      const drawn = await db.mediaAsset.create({ data: { kind: 'IMAGE', storageKey: 'test/drawn.svg', mimeType: 'image/svg+xml' } });
      await c.providers.storage.put(drawn.storageKey, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><script>alert(1)</script></svg>', { contentType: 'image/svg+xml' });
      const other = await app.inject({ method: 'GET', url: `/api/media/${drawn.id}` });
      expect(other.statusCode).toBe(200);
      expect(locked(other)).toEqual(LOCKED);

      // What was served before keeps the dashboard's own policy.
      const png = await db.mediaAsset.create({ data: { kind: 'IMAGE', storageKey: 'test/picture.png', mimeType: 'image/png' } });
      await c.providers.storage.put(png.storageKey, new Uint8Array([137, 80, 78, 71]), { contentType: 'image/png' });
      const picture = await app.inject({ method: 'GET', url: `/api/media/${png.id}` });
      expect(picture.statusCode).toBe(200);
      expect(picture.headers['content-type']).toBe('image/png');
      expect(picture.headers['content-security-policy']).toMatch(/^default-src 'self'/);
    } finally {
      await app.close();
      await c.close();
    }
  });

  it('refuses every vector or font that is not a registered brand file, and every kind refused before', async () => {
    const { c, app } = await start();
    try {
      const seeded = await seedBrand(c);
      const put = async (key: string, type: string) => {
        await c.providers.storage.put(key, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>', { contentType: type });
        return key;
      };
      const brand = { registry: BRAND_REGISTRY, role: 'logo.test', brandSet: 'say-what', version: 1, approval: 'approved' };
      const refused: [string, Prisma.MediaAssetUncheckedCreateInput][] = [
        // A vector and a font of the channel's library that the registry does not hold.
        ['a vector outside the brand set', { kind: 'VECTOR', channelId: seeded.channelId, storageKey: await put('test/plain.svg', 'image/svg+xml'), mimeType: 'image/svg+xml' }],
        ['a font outside the brand set', { kind: 'FONT', channelId: seeded.channelId, storageKey: await put('test/plain.ttf', 'font/ttf'), mimeType: 'font/ttf' }],
        // The marker alone is not a registration: the registry is a channel's library.
        ['a marked vector of no channel', { kind: 'VECTOR', storageKey: await put('test/no-channel.svg', 'image/svg+xml'), mimeType: 'image/svg+xml', metadata: json(brand) }],
        ['a marked vector with no role', { kind: 'VECTOR', channelId: seeded.channelId, storageKey: await put('test/no-role.svg', 'image/svg+xml'), mimeType: 'image/svg+xml', metadata: json({ registry: BRAND_REGISTRY }) }],
        ['a vector marked for another registry', { kind: 'VECTOR', channelId: seeded.channelId, storageKey: await put('test/other.svg', 'image/svg+xml'), mimeType: 'image/svg+xml', metadata: json({ ...brand, registry: 'cast' }) }],
        // A registered row of a brand kind is served only as that kind's own type.
        ['a brand vector stored as a page', { kind: 'VECTOR', channelId: seeded.channelId, storageKey: await put('test/page.svg', 'text/html'), mimeType: 'text/html', metadata: json(brand) }],
        ['a brand font stored as a script', { kind: 'FONT', channelId: seeded.channelId, storageKey: await put('test/script.ttf', 'text/javascript'), mimeType: 'text/javascript', metadata: json({ ...brand, role: 'font.test-400' }) }],
        // The kinds refused before, the marker or not.
        ['narration', { kind: 'NARRATION_AUDIO', storageKey: await put('test/narration.wav', 'audio/wav'), mimeType: 'audio/wav' }],
        ['a document marked as a brand file', { kind: 'DOCUMENT', channelId: seeded.channelId, storageKey: await put('test/doc.pdf', 'application/pdf'), mimeType: 'application/pdf', metadata: json(brand) }],
        ['subtitles', { kind: 'SUBTITLE', storageKey: await put('test/subs.srt', 'text/plain'), mimeType: 'text/plain' }],
        ['an infographic', { kind: 'INFOGRAPHIC', storageKey: await put('test/info.svg', 'image/svg+xml'), mimeType: 'image/svg+xml' }],
        ['another file', { kind: 'OTHER', storageKey: await put('test/other.bin', 'application/octet-stream'), mimeType: 'application/octet-stream' }],
      ];
      for (const [what, data] of refused) {
        const asset = await db.mediaAsset.create({ data });
        const r = await app.inject({ method: 'GET', url: `/api/media/${asset.id}` });
        expect([what, r.statusCode]).toEqual([what, 404]);
        expect(r.headers['content-type']).toMatch(/^application\/json/);
      }
      // A vector of a project (not the library) that carries the marker.
      const project = await db.project.create({ data: { slug: 'brand-test', title: 'Brand test', topic: 'A test', channelId: seeded.channelId } });
      const inProject = await db.mediaAsset.create({ data: { kind: 'VECTOR', channelId: seeded.channelId, projectId: project.id, storageKey: await put('test/project.svg', 'image/svg+xml'), mimeType: 'image/svg+xml', metadata: json(brand) } });
      expect((await app.inject({ method: 'GET', url: `/api/media/${inProject.id}` })).statusCode).toBe(404);
    } finally {
      await app.close();
      await c.close();
    }
  });
});
