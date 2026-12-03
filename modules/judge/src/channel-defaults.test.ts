import { HISTORY_ECONOMICS_PROFILE, historyEconomicsGuide } from '@docengine/core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { composeDescription, composeThumbnail } from './packaging.ts';
import { rubricFor } from './rubrics.ts';

/**
 * The packager and the Judge read their defaults from the channel profile
 * (Stage 2A) and produce exactly what they produced before it.
 */

describe('packaging with the default channel profile', () => {
  it('ends every description with the same disclosure line', () => {
    const d = composeDescription({ lead: 'Hook.', summary: 'Summary.', chapters: [], sources: [], music: [], fiction: [] });
    expect(d).toBe('Hook.\n\nSummary.\n\nIllustrated and animated with AI-assisted tools; the history is researched from the sources above.');
    expect(d.endsWith(HISTORY_ECONOMICS_PROFILE.publishing.disclosureLine)).toBe(true);
  });

  it('draws the thumbnail without a set on the same sand background', async () => {
    const png = await composeThumbnail({ set: null, sprite: null, text: 'IT WAS A SCAM', side: 'right' });
    const { data } = await sharp(png).extract({ left: 2, top: 2, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
    expect([...data.subarray(0, 3)]).toEqual([0xd9, 0xb7, 0x7a]);
  });
});

describe('the Judge and script styles', () => {
  it('judges with a stored style as before, and refuses one it does not know', () => {
    const guide = { version: 2, content: historyEconomicsGuide('2026-11-30T00:00:00.000Z') };
    expect(rubricFor('SCRIPT', guide).version).toBe('script.2+guide.2');
    expect(rubricFor('SCRIPT', { version: 2, content: { ...guide.content, scriptStyle: 'ANIMATED_EXPLAINER' } }).version).toMatch(/\+animated_explainer$/);
    expect(() => rubricFor('SCRIPT', { version: 2, content: { ...guide.content, scriptStyle: 'NOT_A_STYLE' } })).toThrow(/Unknown script style/);
  });
});
