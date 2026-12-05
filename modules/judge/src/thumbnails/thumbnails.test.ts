import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SAY_WHAT_APPROVED_COSTUMES, SAY_WHAT_COSTUME_FILES, SAY_WHAT_PROFILE, brandRole, sayWhatBrandFile } from '@docengine/channel';
import { ChannelProfile, THUMBNAIL_COSTUMES, type PresenterHeadExpression, type PresenterPoseFile } from '@docengine/core';
import { MockImageProvider } from '@docengine/providers';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { EPISODE_PACKAGE_PROMPT_VERSION, EpisodePackageOutput, episodePackageSystemPrompt, episodeNames, payoffCheck, type EpisodeEvidence, type EpisodeOption } from '../packaging.ts';
import { bannerLines, bannerSvg, layoutBanner, tornPolygon } from './banner.ts';
import { BIG_HEAD_SHARE, FRAME, composeBannerScene, composeBigReaction, wordsInsideFrame, type SceneThumbnailGeometry } from './compose.ts';
import { antennaeOver, figureSvg, swapFace, wearCostume } from './figure.ts';
import { SCENE_PAINT_CAP_USD, paintScene, scenePrompt } from './scene.ts';

/**
 * THUMB-1's two styles (SW-035) drawn from the brand's own vector art over a stand-in scene: the words never leave the
 * frame, the banner is the same for the same seed, the key word is the biggest, the big reaction's head is 55-70% of
 * the frame's height with nothing at its sides but the scene, lightly softened; the episode Packager's words per layout;
 * the scene's paint with a MOCK image provider. Nothing is called.
 */

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (path: string) => readFileSync(`${ROOT}${path}`, 'utf8');
const pose = (p: PresenterPoseFile) => read(sayWhatBrandFile(brandRole.mascotPose(p)).path);
const head = (e: PresenterHeadExpression) => read(sayWhatBrandFile(brandRole.mascotHead(e)).path);
const costume = (c: string) => read(SAY_WHAT_COSTUME_FILES.find((f) => f.role === brandRole.costume(c))!.path);
const FONT = '"Bebas Neue", sans-serif';

/** A stand-in scene: a busy picture (a gradient with stripes), so a figure's halo and the banner are drawn as over a painting. */
async function standInScene(): Promise<Uint8Array> {
  const stripes = Array.from({ length: 16 }, (_, i) => `<rect x="${i * 80}" y="0" width="40" height="720" fill="#${i % 2 ? '7a4a2a' : '3a5a7a'}" opacity="0.5"/>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="#2b3a55"/><stop offset="1" stop-color="#c2793a"/></linearGradient></defs><rect width="1280" height="720" fill="url(#g)"/>${stripes}</svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}
/** A strip at one side of a picture, below the banner, in grey: what a thumbnail shows at its side. */
const sideStrip = async (png: Uint8Array, left: number) => sharp(png).extract({ left, top: 360, width: 120, height: 340 }).greyscale().raw().toBuffer();
/** How closely two strips follow each other (Pearson's r over their pixels): 1 is the same picture, brightness aside. */
function likeness(a: Buffer, b: Buffer): number {
  const n = a.length;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i]!;
    mb += b[i]!;
  }
  ma /= n;
  mb /= n;
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i]! - ma;
    const db = b[i]! - mb;
    ab += da * db;
    aa += da * da;
    bb += db * db;
  }
  return ab / Math.sqrt(aa * bb);
}

function inFrame(g: SceneThumbnailGeometry) {
  expect(wordsInsideFrame(g.banner, 8), 'every word inside the frame, with a margin').toBe(true);
  const sizes = g.banner.lines.map((l) => l.size);
  const key = g.banner.lines.find((l) => l.key)!;
  expect(key.size, 'the key word is the biggest').toBe(Math.max(...sizes));
  for (const l of g.banner.lines.filter((x) => !x.key)) expect(l.size).toBeLessThan(key.size);
}

describe("the banner's words", () => {
  it('puts the key word on a line of its own, the words before it above and after it below', () => {
    expect(bannerLines('The train that disappeared').map((l) => [l.text, l.key])).toEqual([
      ['THE TRAIN THAT', false],
      ['DISAPPEARED', true],
    ]);
    expect(bannerLines('Rats paid in tails', 'paid').map((l) => [l.text, l.key])).toEqual([
      ['RATS', false],
      ['PAID', true],
      ['IN TAILS', false],
    ]);
    expect(bannerLines('Backfired').map((l) => [l.text, l.key])).toEqual([['BACKFIRED', true]]);
  });

  it('tears the same banner for the same seed, another for another seed', async () => {
    const box = { x: 100, y: 40, width: 600, height: 200 };
    expect(tornPolygon(box, 'cut-1:banner-scene')).toEqual(tornPolygon(box, 'cut-1:banner-scene'));
    expect(tornPolygon(box, 'cut-1:banner-scene')).not.toEqual(tornPolygon(box, 'cut-2:banner-scene'));
    const layout = await layoutBanner(bannerLines('Money by the cartload'), 'Bebas Neue', { region: { x: 420, y: 30, width: 820, height: 400 }, maxKeySize: 200 });
    expect(bannerSvg(layout, 'seed-a')).toBe(bannerSvg(layout, 'seed-a'));
    expect(bannerSvg(layout, 'seed-a')).not.toBe(bannerSvg(layout, 'seed-b'));
  });

  it('shrinks a long word to fit its region rather than clip it', async () => {
    for (const text of ['Kipper und Wipperzeit', 'Counterfeiters everywhere', 'Price edict', 'Rats', 'Ratcatchers']) {
      const layout = await layoutBanner(bannerLines(text), 'Bebas Neue', { region: { x: 420, y: 30, width: 820, height: 400 }, maxKeySize: 200 });
      expect(wordsInsideFrame(layout, 8), text).toBe(true);
      for (const l of layout.lines) expect(l.box.x + l.box.width, text).toBeLessThanOrEqual(420 + 820 + 1);
    }
  });
});

describe('the vector figure', () => {
  it("swaps the face from a head file and wears a costume on his head, the antennae through or under it", () => {
    const shocked = pose('shocked');
    const withFace = swapFace(shocked, head('skeptical'));
    expect(withFace).not.toBe(shocked);
    expect(withFace.match(/id="face"/g)).toHaveLength(1);
    const hat = wearCostume(shocked, costume('detective-fedora'));
    expect(hat).toContain('id="costume"');
    expect(antennaeOver(costume('detective-fedora'))).toBe(true);
    expect(antennaeOver(costume('lab-goggles'))).toBe(false);
    expect(figureSvg({ base: shocked, face: head('excited'), costume: costume('top-hat') })).toContain('id="costume"');
    // The approved art itself is never changed: the pose's text is what it was.
    expect(pose('shocked')).toBe(shocked);
  });

  it("has every costume as a vector piece in the master units: THUMB-1's approved by the owner (SW-035, 2026-12-06), COSTUME-2's awaiting", () => {
    expect(SAY_WHAT_COSTUME_FILES.map((f) => f.role)).toEqual(THUMBNAIL_COSTUMES.map((c) => `costume.${c}`));
    for (const f of SAY_WHAT_COSTUME_FILES) {
      const svg = read(f.path);
      expect(svg, f.role).toMatch(/<svg[^>]*viewBox="0 0 1000 1400"/);
      expect(svg, f.role).toContain('id="costume"');
      if ((SAY_WHAT_APPROVED_COSTUMES as readonly string[]).includes(f.role.slice('costume.'.length))) expect(f).toMatchObject({ kind: 'VECTOR', approval: 'approved', approvedBy: { decision: 'SW-035', date: '2026-12-06' } });
      else expect(f).toMatchObject({ kind: 'VECTOR', approval: 'awaiting-owner', approvedBy: null });
    }
  });
});

describe('the two styles (SW-035)', () => {
  it('banner-scene: the presenter big on the left third, the banner on the right, every word inside the frame', async () => {
    const scene = await standInScene();
    for (const [text, key] of [
      ['Rats paid in tails', 'tails'],
      ['Price edict', null],
      ['Kipper und Wipperzeit', 'Wipperzeit'],
      ['The coins that shrank', null],
    ] as const) {
      const t = await composeBannerScene({ scene, presenter: { pose: pose('shocked') }, text, keyWord: key, seed: `test:${text}`, fontFamily: FONT });
      const meta = await sharp(t.png).metadata();
      expect([meta.width, meta.height, meta.format]).toEqual([FRAME.width, FRAME.height, 'png']);
      inFrame(t.geometry);
      // The presenter in the left third or so; the banner right of him.
      expect(t.geometry.presenter.x).toBeLessThan(FRAME.width * 0.05);
      expect(t.geometry.presenter.x + t.geometry.presenter.width).toBeLessThan(FRAME.width * 0.5);
      expect(t.geometry.banner.bounds.x).toBeGreaterThan(FRAME.width * 0.3);
    }
  }, 60_000);

  it('big-reaction: the head 55-70% of the frame high, one or two words across the top, nothing at the sides but the scene', async () => {
    const scene = await standInScene();
    const plain = { left: await sideStrip(scene, 0), right: await sideStrip(scene, FRAME.width - 120) };
    for (const [text, c] of [
      ['Backfired', 'detective-fedora'],
      ['Shrinkflation', 'laurel-wreath'],
      ['Rat tails', null],
      ['Kipper!', 'miner-helmet'],
    ] as const) {
      const t = await composeBigReaction({ scene, presenter: { pose: pose('shocked'), face: head('shocked'), costume: c ? costume(c) : null }, text, seed: `test:${text}`, fontFamily: FONT });
      inFrame(t.geometry);
      // The head at the top of its range: with the sides empty, he carries the frame.
      expect(t.geometry.headShare, text).toBeGreaterThanOrEqual(BIG_HEAD_SHARE.max - 0.01);
      expect(t.geometry.headShare, text).toBeLessThanOrEqual(BIG_HEAD_SHARE.max);
      // Slightly off centre, overlapping the banner's lower edge.
      const centre = t.geometry.presenter.x + t.geometry.presenter.width / 2;
      expect(Math.abs(centre - FRAME.width / 2)).toBeLessThan(FRAME.width * 0.12);
      expect(t.geometry.presenter.y).toBeLessThan(t.geometry.banner.bounds.y + t.geometry.banner.bounds.height);
      // No side figures (the owner's call): either side below the banner is the scene itself, only lightly softened, so
      // the story's place reads there (a heavy blur, or anything drawn over it, falls well below this).
      expect(t.geometry.presenter.x, text).toBeGreaterThan(120);
      expect(t.geometry.presenter.x + t.geometry.presenter.width, text).toBeLessThan(FRAME.width - 120);
      expect(t.geometry).not.toHaveProperty('sideFigures');
      expect(likeness(await sideStrip(t.png, 0), plain.left), text).toBeGreaterThan(0.975);
      expect(likeness(await sideStrip(t.png, FRAME.width - 120), plain.right), text).toBeGreaterThan(0.975);
    }
  }, 60_000);

  it('draws the same thumbnail for the same seed', async () => {
    const scene = await standInScene();
    const a = await composeBannerScene({ scene, presenter: { pose: pose('investigating') }, text: 'Rats paid in tails', seed: 'same', fontFamily: FONT });
    const b = await composeBannerScene({ scene, presenter: { pose: pose('investigating') }, text: 'Rats paid in tails', seed: 'same', fontFamily: FONT });
    expect(Buffer.from(a.png).equals(Buffer.from(b.png))).toBe(true);
  }, 30_000);
});

describe("the Packager's words for each layout", () => {
  const statement = 'In 1902 the French paid a bounty for every rat tail brought in, and Hanoi residents began farming rats.';
  const evidence: EpisodeEvidence = { claims: new Map([['S1:C001', { key: 'S1:C001', statement, verdict: 'ESTABLISHED', said: true }]]), names: episodeNames([statement]) };
  const rules = { maxWords: 4, layouts: ['banner-scene', 'big-reaction', 'subject-dominant'] };
  const thumb = (text: string, layout: string): EpisodeOption => ({ kind: 'thumbnail', text, claimKeys: ['S1:C001'], layout: layout as EpisodeOption['layout'], story: 'S1', mascotPose: null });

  it('holds banner-scene to two to four words and big-reaction to one or two', () => {
    const checked = payoffCheck(
      [thumb('RAT TAILS PAID', 'banner-scene'), thumb('TAILS', 'banner-scene'), thumb('BACKFIRED', 'big-reaction'), thumb('THE RAT FARMS', 'big-reaction'), thumb('THEY FARMED RATS', 'subject-dominant')],
      evidence,
      rules,
    );
    expect(checked.map((o) => o.paysOff)).toEqual([true, false, true, false, true]);
    expect(checked[1]!.reason).toBe('1 word: the banner-scene layout takes at least 2');
    expect(checked[3]!.reason).toBe('3 words: the big-reaction layout takes at most 2');
    // The channel's own cap still caps a layout's.
    expect(payoffCheck([thumb('RATS PAID IN TAILS', 'banner-scene')], evidence, { ...rules, maxWords: 3 })[0]!.reason).toBe("4 words: the channel's thumbnails have at most 3");
  });

  it('checks every layout\'s words against the claims (a figure the episode never says is refused in any layout)', () => {
    const checked = payoffCheck([thumb('5,000 TAILS', 'big-reaction'), thumb('5,000 RAT TAILS', 'banner-scene')], evidence, rules);
    expect(checked.map((o) => o.paysOff)).toEqual([false, false]);
    for (const o of checked) expect(o.reason).toMatch(/5,000.*none of the claims/);
  });

  it("asks for each layout's words, the key word, the expression and the costume only when the channel draws the new layouts", () => {
    const sayWhat = ChannelProfile.parse(SAY_WHAT_PROFILE);
    const system = episodePackageSystemPrompt(sayWhat);
    expect(system).toContain('- words per layout: banner-scene two to four; big-reaction one or two;');
    expect(system).toMatch(/keyWord/);
    expect(system).toMatch(/expression/);
    for (const c of THUMBNAIL_COSTUMES) expect(system).toContain(c);
    expect(system).toContain('- costumeDesign: for big-reaction, the costume designed for this episode alone');
    expect(system).toContain('a magnifying glass');
    // COSTUME-2: the fallback list is the channel's library as it stands (a designed piece too, a removed one never: costumeOffers).
    const withDesigned = episodePackageSystemPrompt(sayWhat, [{ key: 'gen-1920s-air-mail-pilots-leather-helmet', about: "a 1920s air-mail pilot's leather helmet (designed for an earlier episode)", origin: 'generated', status: 'awaiting-owner' }]);
    expect(withDesigned).toContain("gen-1920s-air-mail-pilots-leather-helmet (a 1920s air-mail pilot's leather helmet (designed for an earlier episode))");
    expect(withDesigned).not.toContain('detective-fedora');
    // A channel without them: the brief as it was (the default profile's words untouched).
    const before = episodePackageSystemPrompt({ ...sayWhat, thumbnail: { ...sayWhat.thumbnail, layouts: ['subject-dominant', 'mascot-reaction', 'character-side'] } });
    expect(before).not.toMatch(/keyWord|costume|banner-scene/);
    expect(EPISODE_PACKAGE_PROMPT_VERSION).toBe('studio-package-episode-1.3-2026-12-06');
  });

  it("parses each thumbnail's key word, expression and costume, null when not given", () => {
    const base = { titles: [{ text: 'Rats for tails in Hanoi', claimKeys: ['S1:C001'] }], lead: 'A bounty for every rat tail.', summary: 'The French paid for rat tails, and rats were farmed.', tags: [], notes: [] };
    const out = EpisodePackageOutput.parse({
      ...base,
      thumbnails: [
        { layout: 'banner-scene', text: 'RATS PAID IN TAILS', claimKeys: ['S1:C001'], story: 'S1', mascotPose: null, keyWord: 'TAILS', expression: 'shocked' },
        { layout: 'big-reaction', text: 'BACKFIRED', claimKeys: ['S1:C001'], story: 'S1', mascotPose: null, expression: 'excited', costume: 'explorer-hat', costumeDesign: { name: "a 1900s colonial rat-catcher's cap", setting: 'Hanoi, 1902' } },
        { layout: 'subject-dominant', text: 'RAT FARMS', claimKeys: ['S1:C001'], story: 'S1', mascotPose: null },
      ],
    });
    expect(out.thumbnails.map((t) => [t.keyWord, t.expression, t.costume])).toEqual([
      ['TAILS', 'shocked', null],
      [null, 'excited', 'explorer-hat'],
      [null, null, null],
    ]);
    expect(out.thumbnails.map((t) => t.costumeDesign)).toEqual([null, { name: "a 1900s colonial rat-catcher's cap", setting: 'Hanoi, 1902' }, null]);
    // The fallback is any key: code checks it against the channel's library (a designed piece's key is not in a list).
    expect(EpisodePackageOutput.parse({ ...base, thumbnails: [{ layout: 'big-reaction', text: 'X', claimKeys: ['S1:C001'], story: 'S1', mascotPose: null, costume: 'gen-rat-cap' }] }).thumbnails[0]!.costume).toBe('gen-rat-cap');
    expect(() => EpisodePackageOutput.parse({ ...base, thumbnails: [{ layout: 'big-reaction', text: 'X', claimKeys: ['S1:C001'], story: 'S1', mascotPose: null, costumeDesign: { name: 'x' } }] })).toThrow();
  });
});

describe("the episode's painted scene", () => {
  const story = { title: 'The Great Hanoi Rat Hunt', moments: ['In 1902 the French paid a bounty for every rat tail.'] };

  it('asks for one comic-ink picture with no words and the left third kept simple', () => {
    const { prompt, negativePrompt } = scenePrompt({ theme: 'Plans that backfired', story });
    expect(prompt).toMatch(/comic/i);
    expect(prompt).toMatch(/left third/i);
    expect(prompt).toMatch(/no text/i);
    expect(negativePrompt).toMatch(/text/);
  });

  it('paints once with the MOCK image provider, and falls back (recorded) when it fails or costs more than the cap', async () => {
    const calls: string[] = [];
    const call = (async (_kind: string, op: string, fn: () => Promise<unknown>, opts: { onRecorded?: (id: string) => void }) => {
      calls.push(op);
      const out = await fn();
      opts.onRecorded?.('call-1');
      return out;
    }) as never;
    const painted = await paintScene(call, new MockImageProvider(), { theme: 'Plans that backfired', story, model: null, seedKey: 'cut-1' });
    expect(painted).toMatchObject({ source: 'painted', mock: true, providerCallId: 'call-1' });
    expect(painted.png).not.toBeNull();
    expect(painted.note).toMatch(/^MOCK painted scene/);
    expect(calls).toEqual(['image.generate']);

    // Over the cap: refused before any call.
    class Dear extends MockImageProvider {
      override estimateCostUsd() {
        return { ...super.estimateCostUsd(), usd: SCENE_PAINT_CAP_USD + 0.01 };
      }
    }
    const over = await paintScene(call, new Dear(), { theme: 'x', story, model: null, seedKey: 'cut-1' });
    expect(over).toMatchObject({ source: 'fallback', png: null });
    expect(over.note).toMatch(/more than its \$0\.30 cap/);
    expect(calls).toHaveLength(1);

    // Refused by the model: the fallback, with why.
    class Refusing extends MockImageProvider {
      override async generate(): Promise<never> {
        throw new Error('the request was refused');
      }
    }
    const failed = await paintScene(call, new Refusing(), { theme: 'x', story, model: null, seedKey: 'cut-1' });
    expect(failed).toMatchObject({ source: 'fallback', png: null });
    expect(failed.note).toMatch(/refused/);
    expect(await paintScene(call, null, { theme: 'x', story, model: null, seedKey: 'cut-1' })).toMatchObject({ source: 'fallback' });
  });
});
