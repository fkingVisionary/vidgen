import type { EpisodeMediaContract } from '@docengine/core';
import type { StageContext } from '@docengine/pipeline';
import { describe, expect, it } from 'vitest';
import { createEpisodeAssembleStage, createEpisodeFrameRenderStage, createEpisodeQaStage, type EpisodeAssembleDeps, type EpisodeFrameRenderDeps, type EpisodeQaDeps } from './index.ts';

describe('@docengine/episode-media', () => {
  it("exports the three stages as the design's contract names them", () => {
    const stages = { createEpisodeFrameRenderStage, createEpisodeAssembleStage, createEpisodeQaStage } satisfies Pick<
      EpisodeMediaContract<StageContext, EpisodeFrameRenderDeps, EpisodeAssembleDeps, EpisodeQaDeps>,
      'createEpisodeFrameRenderStage' | 'createEpisodeAssembleStage' | 'createEpisodeQaStage'
    >;
    const narrationAudio: EpisodeFrameRenderDeps['narrationAudio'] = async () => ({ bytes: new Uint8Array(), mimeType: 'audio/wav', mock: true });
    expect([stages.createEpisodeFrameRenderStage({ narrationAudio }), stages.createEpisodeAssembleStage({}), stages.createEpisodeQaStage({ qaModel: 'test-qa-model' })].map((s) => [s.type, s.mock])).toEqual([
      ['EPISODE_FRAME_RENDER', false],
      ['EPISODE_ASSEMBLE', false],
      ['EPISODE_QA', false],
    ]);
  });
});
