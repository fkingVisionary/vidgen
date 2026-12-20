import { createChannel } from '@docengine/animation';
import { historyEconomicsGuide } from '@docengine/core';
import type { Database } from '@docengine/database';
import { EpisodeService } from '@docengine/judge';
import { ProjectService } from '@docengine/pipeline';

// Fictional channel for the disposable planning check and its integration tests only.
export async function createRehearsalChannel(db: Database) {
  const guide = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
  const channel = await createChannel(db, {
    slug: 'test-harbour', name: 'Test harbour', niche: 'Fictional harbour stories',
    guide: { ...guide, profile: {
      ...guide.profile,
      identity: { ...guide.profile.identity, descriptor: 'Fictional coastal anthology' },
      editorial: {
        ...guide.profile.editorial, defaultFormat: 'ANTHOLOGY',
        formats: [{
          key: 'ANTHOLOGY', label: 'Coastal anthology', totalMinutes: { min: 25, max: 35 },
          stories: { min: 5, max: 6, minutesEach: { min: 4, max: 7 } },
          parts: [{ part: 'STORY', seconds: null }],
        }],
      },
      production: { ...guide.profile.production, videoCapUsd: 2, episodeCapUsd: 12 },
    } },
  }, 'test');
  return { channel, service: new EpisodeService({ db, projects: new ProjectService({ db }), videoCeilingUsd: 1 }) };
}
