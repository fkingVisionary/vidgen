import { proofInput, type StudioBoard } from '@docengine/core';
import { expect, it } from 'vitest';
import { episodePanel, episodePictureInput } from './order-episode-rehearsal.ts';
import { proofRenderer, renderProof } from './order-studio-proof.ts';

const color = '#eea677';
const scene = { visual: 'Private visual', narration: 'Private trailer', caption: '', shot: 'auto', motion: 'auto', host: true } as const;
const board: StudioBoard = {
  version: 1, mode: 'auto', approved: 0, research: 'Private research', title: 'Private working title', outro: '', lettering: 'serif',
  style: 'coast', host: { name: 'Private host', face: 'rose', hair: 'crop', hairColor: 'ink', outfit: 'jacket', glasses: true, color },
  speed: 'natural', accent: 'auto', format: 'youtube', captions: 'plain', transition: 'cut', score: 'quiet', mix: 0, sfx: 'off',
  scenes: [scene, scene, scene],
  episode: {
    structure: 'anthology', minutes: 2,
    parts: [
      { title: 'Dawn', seconds: 41, synopsis: 'Private note', narration: 'A quiet morning.' },
      { title: 'Evening', seconds: 79, synopsis: 'Private story', narration: 'A quiet night.', style: 'noir', motion: 'pan', shot: 'detail' },
    ],
  },
};

it('returns the identical rehearsal artwork for a redacted proof and the full submitted board', async () => {
  for (const format of ['youtube', 'shorts'] as const) {
    const source = { ...board, format };
    const input = proofInput(source, color, 1);
    const proof = await renderProof(input);
    const film = episodePictureInput(source, color, 1);
    expect(JSON.stringify(input)).not.toMatch(/Private|quiet|Dawn/);
    expect(JSON.stringify(film)).not.toMatch(/Private|quiet/);
    expect(proof).toMatchObject({ startMs: 41000, durationMs: 79000, width: film.width, height: film.height });
    expect(Buffer.from(proof.image, 'base64').equals(await episodePanel(film, 1))).toBe(true);
  }
});

it('bounds parallel proof work and releases the lock on success or invalid input', async () => {
  const render = proofRenderer();
  const input = proofInput(board, color, 0);
  const first = render('A', input);
  const second = render('B', input);
  await expect(render('A', input)).rejects.toMatchObject({ httpStatus: 429 });
  await expect(render('C', input)).rejects.toMatchObject({ httpStatus: 429 });
  await Promise.all([first, second]);
  await expect(render('A', { ...input, narration: 'forbidden' })).rejects.toMatchObject({ httpStatus: 400 });
  await expect(render('A', input)).resolves.toMatchObject({ index: 0, startMs: 0 });
});
