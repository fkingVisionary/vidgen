import { expect, it } from 'vitest';
import { ProjectPages } from './owner-steps.ts';
import type { Phone } from './phone.ts';

const off = { allowed: false, reason: 'Architecture v1 was built by story engine 1' };
const on = { allowed: true, reason: null };

/** A phone on a server that answers these pages, and what it tapped and sent. */
function phoneOn(pages: Record<string, unknown>) {
  const tapped: string[] = [];
  const sent: string[] = [];
  const phone = {
    get: async (path: string) => {
      if (!(path in pages)) throw new Error(`no page ${path}`);
      return pages[path];
    },
    send: async (_: string, path: string) => {
      sent.push(path);
      return { id: 'job', job: { id: 'job' } };
    },
    tap: (t: { tapped: string }) => (tapped.push(t.tapped), t),
    tapAsked: (t: { tapped: string }) => (tapped.push(t.tapped), t),
    started: () => {},
    said: () => {},
    picture: async () => {},
  };
  return { tapped, sent, pages: new ProjectPages(phone as unknown as Phone, 'story 2', 'p2') };
}
const project = (status: string) => ({ id: 'p2', slug: 'two', kind: 'EPISODE_STORY', status, jobs: [] });

// KI-985: it was tapped from the project's status alone, so a button that the page shows grey passed unseen.
it('stops at "Generate Script Draft" where the page greys it, and says why', async () => {
  const grey = phoneOn({
    '/api/projects/p2': project('STORY_APPROVED'),
    '/api/projects/p2/script': { editorial: { generate: off } },
  });
  await expect(grey.pages.next()).rejects.toThrow(`story 2: "Generate Script Draft" is off: ${off.reason}`);
  expect([...grey.tapped, ...grey.sent]).toEqual([]);

  const live = phoneOn({
    '/api/projects/p2': project('STORY_APPROVED'),
    '/api/projects/p2/script': { editorial: { generate: on } },
  });
  expect(await live.pages.next()).toEqual({ tapped: true });
  expect(live).toMatchObject({ tapped: ['Generate Script Draft'], sent: ['/api/projects/p2/script'] });
});
