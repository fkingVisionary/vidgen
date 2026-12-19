import type { StudioCutLabel } from '@docengine/core';
import type { Prisma } from '@docengine/database';

// Never take an asset key, account ID or title from a reviewer's request.
export const finished: Prisma.EpisodeCutWhereInput = {
  status: { in: ['READY', 'APPROVED'] },
  finishedAt: { not: null },
  durationMs: { gt: 0 },
  asset: { kind: 'RENDER', mimeType: 'video/mp4' },
};
// A film's delivered MP4 is a VIDEO_CLIP. Exclude samples, partial boards and every episode component.
export const finishedFilm: Prisma.AnimationRenderWhereInput = {
  status: 'SUCCEEDED', finishedAt: { not: null },
  project: { kind: 'FILM', archivedAt: null, episodeId: null, frameOf: null, OR: [{ channelId: null }, { channel: { internal: false } }] },
  storyboard: { scope: 'FULL' },
  asset: { kind: { in: ['VIDEO_CLIP', 'RENDER'] }, mimeType: 'video/mp4', durationMs: { gt: 0 } },
};
export const filmSelect = {
  storyboardVersion: true, finishedAt: true,
  project: { select: { title: true, channel: { select: { name: true } } } },
  asset: { select: { durationMs: true } },
} satisfies Prisma.AnimationRenderSelect;
export const labelSelect = {
  version: true, durationMs: true, finishedAt: true,
  episode: { select: { theme: true, channel: { select: { name: true } } } },
} satisfies Prisma.EpisodeCutSelect;

export function label(cut: Prisma.EpisodeCutGetPayload<{ select: typeof labelSelect }>): StudioCutLabel {
  return {
    kind: 'episode', finishedAt: cut.finishedAt?.toISOString() ?? null,
    channel: cut.episode.channel.name, title: cut.episode.theme || 'Untitled episode', version: cut.version, durationMs: cut.durationMs ?? 0,
  };
}

export function filmLabel(render: Prisma.AnimationRenderGetPayload<{ select: typeof filmSelect }>): StudioCutLabel {
  return {
    kind: 'film', finishedAt: render.finishedAt?.toISOString() ?? null,
    channel: render.project.channel?.name ?? 'Single film', title: render.project.title,
    version: render.storyboardVersion, durationMs: render.asset?.durationMs ?? 0,
  };
}
