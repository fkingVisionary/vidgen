import type { IdeasPromptInput } from '../ideas.ts';
import type { PackagePromptInput } from '../packaging.ts';

/**
 * The inputs the History & Economics prompt snapshots were captured with
 * (default-profile.snapshot.json, written from the code as it was before the
 * prompts took the channel profile). The tests build the same prompts for the
 * default profile and compare them byte for byte.
 */

export const IDEAS_SAMPLE: IdeasPromptInput = {
  channel: { name: 'History & Economics', niche: 'Economic history explained with cut-out cartoon storytelling' },
  style: { label: 'Documentary', summary: 'a narrated documentary' },
  minutes: { min: 8, max: 15 },
  rules: ['Never mock real victims.', 'Music: a score, not wall-to-wall.'],
  count: 5,
  history: [
    { title: 'The Coffee Ban', status: 'DENIED', reason: 'too small' },
    { title: 'The Mississippi Bubble', status: 'STARTED', reason: null },
    { title: 'The Great Stink', status: 'PITCHED', reason: null },
    { title: 'Kipper und Wipper', status: 'APPROVED', reason: 'more like this' },
  ],
  made: ['Tulip Mania'],
};

export const PACKAGE_SAMPLE: PackagePromptInput = {
  title: 'Tulip Mania',
  channel: 'History & Economics',
  style: 'Documentary',
  idea: { hook: 'A single bulb for the price of a house.', thumbnail: 'A merchant clutching a tulip' },
  narration: 'In the winter of 1637 a tulip bulb changed hands in Haarlem.\nThen the buyers stopped coming.',
  chapters: [
    { sectionKey: '1', startMs: 0, firstWords: 'In the winter of 1637' },
    { sectionKey: '2', startMs: 95_000, firstWords: 'Then the buyers stopped coming' },
  ],
  cast: [{ key: 'merchant', name: 'The merchant', poses: ['shocked', 'laughing'] }],
  sets: [{ key: 'haarlem-inn', name: 'A Haarlem inn' }],
};
