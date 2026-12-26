import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { MockStorageProvider } from '@docengine/providers';
import {
  LEAD,
  ONE_FOOT,
  facesOf,
  facingKnown,
  headedRight,
  headingOfAlpha,
  keepHeaded,
  noteFaces,
  type Faces,
} from './heading.ts';

const W = 200;
const H = 400;

/**
 * A figure 200×400 on clear paper: a head (r 50) over the middle `headX` of the width, a body, and a leg to each
 * foot, a foot `x` across the width (0..1) lifted `lift` of the height off the ground (0: on it).
 */
async function figure(feet: readonly { x: number; lift: number }[], headX = 0.5): Promise<Uint8Array> {
  const hx = headX * W;
  const legs = feet
    .map(({ x, lift }) => {
      const fx = x * W;
      const fy = H - 12 - lift * H;
      return `<path d="M ${hx} 260 L ${fx} ${fy}" stroke="#203050" stroke-width="20" stroke-linecap="round"/><ellipse cx="${fx}" cy="${fy}" rx="14" ry="10" fill="#111"/>`;
    })
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect x="${hx - 35}" y="120" width="70" height="150" fill="#6a8fd0"/>${legs}<circle cx="${hx}" cy="70" r="50" fill="#f2c9a0"/></svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

async function alphaOf(bytes: Uint8Array): Promise<{ alpha: Uint8Array; width: number; height: number }> {
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const alpha = new Uint8Array(info.width * info.height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * info.channels + info.channels - 1]!;
  return { alpha, width: info.width, height: info.height };
}

const heading = async (bytes: Uint8Array) => {
  const { alpha, width, height } = await alphaOf(bytes);
  return headingOfAlpha(alpha, width, height);
};

// A runner heading left: the planted foot ahead of them on the left, the other kicked up behind on the right.
const RUNNING_LEFT = [{ x: 0.25, lift: 0 }, { x: 0.8, lift: 0.14 }];
const RUNNING_RIGHT = [{ x: 0.75, lift: 0 }, { x: 0.2, lift: 0.14 }];
// Facing the viewer mid-step: both feet on the ground, apart.
const BOTH_FEET = [{ x: 0.3, lift: 0 }, { x: 0.7, lift: 0 }];
// One foot on the ground under the head, the other lifted.
const UNDER = [{ x: 0.5, lift: 0 }, { x: 0.85, lift: 0.14 }];

describe('a drawing on the move heads the way it goes (KI-858)', () => {
  it('reads the way a figure on one foot heads from where that foot is', async () => {
    expect(await heading(await figure(RUNNING_LEFT))).toBe('left');
    expect(await heading(await figure(RUNNING_RIGHT))).toBe('right');
    // The head off the middle: the way is the foot's from the head, not from the picture's middle.
    expect(await heading(await figure([{ x: 0.55, lift: 0 }, { x: 0.95, lift: 0.14 }], 0.75))).toBe('left');
  });

  it('reads no way for both feet on the ground, a foot under the head, or no figure', async () => {
    expect(await heading(await figure(BOTH_FEET))).toBeNull();
    // Both feet on the ground off the head's middle: still a stance, no way ahead.
    expect(await heading(await figure([{ x: 0.15, lift: 0 }, { x: 0.6, lift: 0 }]))).toBeNull();
    expect(await heading(await figure(UNDER))).toBeNull();
    expect(headingOfAlpha(new Uint8Array(W * H), W, H)).toBeNull();
    // The thresholds as documented: a stance is wider than one foot, a lead clear of a foot under the head.
    expect(ONE_FOOT).toBeGreaterThan(LEAD);
  });

  it('mirrors a drawing on the move heading left, so it heads right as the stage takes it to', async () => {
    const left = await figure(RUNNING_LEFT);
    const turned = await headedRight('cast/characters/jogger/jogging.png', left);
    expect(turned).not.toBeNull();
    expect(await heading(turned!)).toBe('right');
    // Mirrored, nothing else: each row read backwards.
    const a = await alphaOf(left);
    const b = await alphaOf(turned!);
    expect(b.width).toBe(a.width);
    for (const y of [40, 200, 380]) for (const x of [10, 60, 150]) expect(b.alpha[y * W + (W - 1 - x)]).toBe(a.alpha[y * W + x]);
    // A walk on, a step in, an entrance are on the move too.
    for (const key of ['walking', 'stepping-in', 'entering-helmet', 'hurrying-with-bag']) expect(await headedRight(`cast/characters/jogger/${key}.png`, left)).not.toBeNull();
  });

  it('leaves a drawing as it is: heading right or neither way, not on the move, frozen mid-step, or not a person', async () => {
    expect(await headedRight('cast/characters/jogger/jogging.png', await figure(RUNNING_RIGHT))).toBeNull();
    expect(await headedRight('cast/characters/jogger/jogging.png', await figure(BOTH_FEET))).toBeNull();
    expect(await headedRight('cast/characters/jogger/jogging.png', await figure(UNDER))).toBeNull();
    const left = await figure(RUNNING_LEFT);
    expect(await headedRight('cast/characters/jogger/pointing-left.png', left)).toBeNull();
    expect(await headedRight('cast/characters/jogger/base.png', left)).toBeNull();
    expect(await headedRight('cast/characters/jogger/frozen-mid-step.png', left)).toBeNull();
    expect(await headedRight('cast/characters/jogger/stepping-back.png', left)).toBeNull();
    // Walking backwards, a figure faces away from the way it goes.
    expect(await headedRight('cast/characters/jogger/walking-backward.png', left)).toBeNull();
    expect(await headedRight('cast/characters/jogger/walking-backwards-with-bag.png', left)).toBeNull();
    expect(await headedRight('cast/props/jogging-machine.png', left)).toBeNull();
  });
});

describe('a drawing whose check recorded its person facing left is mirrored (KI-982)', () => {
  const POINTING = 'cast/characters/jogger/pointing-at-sacks.png';

  it('reads the way from the check record; any other record says nothing', () => {
    for (const faces of ['left', 'right', 'viewer']) expect(facesOf({ status: 'APPROVED', faces })).toBe(faces);
    const others = [null, undefined, 'left', [], {}, { status: 'APPROVED' }, { faces: null }, { faces: 'up' }];
    for (const qa of [...others, { faces: ['left'] }]) expect(facesOf(qa)).toBeNull();
  });

  it('keeps the way of the drawing a path shows now: one drawn again with no record is no longer known (KI-982)', () => {
    const faces = new Map<string, Faces>();
    noteFaces(faces, POINTING, { status: 'APPROVED', faces: 'left' });
    expect([...faces]).toEqual([[POINTING, 'left']]);
    noteFaces(faces, POINTING, { status: 'APPROVED', faces: 'viewer' });
    expect([...faces]).toEqual([[POINTING, 'viewer']]);
    noteFaces(faces, POINTING, { status: 'APPROVED' });
    expect([...faces]).toEqual([]);
  });

  it('the stage knows which way a pose looks where its record says, once it is mirrored to look right (KI-982)', async () => {
    const drawn = await figure(BOTH_FEET, 0.4);
    for (const faces of ['left', 'right', 'viewer'] as const) {
      expect(facingKnown(POINTING, faces)).toBe(true);
      expect((await headedRight(POINTING, drawn, faces)) !== null).toBe(faces === 'left');
    }
    for (const none of [null, undefined]) expect(facingKnown(POINTING, none)).toBe(false);
    // Going backwards it is left as it is drawn, so looking left it stays.
    const back = 'cast/characters/jogger/walking-backwards-pointing-at-sacks.png';
    expect(await headedRight(back, drawn, 'left')).toBeNull();
    expect([facingKnown(back, 'left'), facingKnown(back, 'right')]).toEqual([false, true]);
  });

  it('mirrors a pose recorded facing left; any other record, or none, leaves it as it was', async () => {
    const drawn = await figure(BOTH_FEET, 0.4);
    const turned = await headedRight(POINTING, drawn, 'left');
    const [a, b] = [await alphaOf(drawn), await alphaOf(turned!)];
    for (const y of [40, 200, 380]) {
      for (const x of [10, 60, 150]) expect(b.alpha[y * W + (W - 1 - x)]).toBe(a.alpha[y * W + x]);
    }
    for (const faces of ['right', 'viewer', null] as const) {
      expect(await headedRight(POINTING, drawn, faces)).toBeNull();
    }
    expect(await headedRight(POINTING, drawn)).toBeNull();
  });

  it('one on the move is measured first: its record counts only where its outline does not say', async () => {
    const JOGGING = 'cast/characters/jogger/jogging.png';
    expect(await headedRight(JOGGING, await figure(RUNNING_RIGHT), 'left')).toBeNull();
    expect(await headedRight(JOGGING, await figure(RUNNING_LEFT), 'right')).not.toBeNull();
    expect(await headedRight(JOGGING, await figure(BOTH_FEET), 'left')).not.toBeNull();
    expect(await headedRight(JOGGING, await figure(BOTH_FEET), 'viewer')).toBeNull();
  });

  it("a person's base drawing, a thing, a place and one walking backwards are left as they are", async () => {
    const drawn = await figure(BOTH_FEET, 0.4);
    const others = [
      'cast/characters/jogger/base.png',
      'cast/characters/jogger/walking-backwards.png',
      'cast/props/arrow.png',
      'cast/sets/street.png',
    ];
    for (const path of others) expect(await headedRight(path, drawn, 'left')).toBeNull();
  });

  it('a mirrored drawing is kept once in its channel, under a name of its own picture (MOCK storage)', async () => {
    const storage = new MockStorageProvider();
    const puts: string[] = [];
    const counted = {
      head: (key: string) => storage.head(key),
      put: (...a: Parameters<typeof storage.put>) => (puts.push(a[0]), storage.put(...a)),
    };
    const turned = (await headedRight(POINTING, await figure(BOTH_FEET, 0.4), 'left'))!;
    const key = await keepHeaded(counted, 'ch-1', turned);
    expect(key).toMatch(/^library\/channels\/ch-1\/headed\/[0-9a-f]{32}\.png$/);
    expect(Buffer.from(await storage.get(key)).equals(Buffer.from(turned))).toBe(true);
    // The same picture again is the same file, stored no second time; another picture is another file.
    expect(await keepHeaded(counted, 'ch-1', turned)).toBe(key);
    expect(puts).toEqual([key]);
    expect(await keepHeaded(counted, 'ch-1', await figure(BOTH_FEET, 0.4))).not.toBe(key);
  });
});
