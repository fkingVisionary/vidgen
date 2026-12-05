import { describe, expect, it } from 'vitest';
import { catalogueEntry, renderProvenance, type CatalogueFacts } from './catalogue.ts';

/** The catalogue row of a rendered story (A5b2): built from its approved versions, its provenance kept with it. */

const facts = (o: Partial<CatalogueFacts> = {}): CatalogueFacts => ({
  channelId: 'channel-1',
  episodeId: 'episode-1',
  candidate: { storyKey: 'hanoi-rat-bounty-1902', title: 'The Hanoi Rat Bounty', subject: 'economics', era: '20th century', region: 'Vietnam, Hanoi', tone: 'ABSURD', commissionScore: 8.4 },
  projectId: 'story-1',
  dossierId: 'dossier-1',
  storyId: 'arch-1',
  scriptId: 'script-1',
  render: {
    id: 'render-1',
    storyboardId: 'board-1',
    voiceAssemblyId: 'voice-1',
    durationMs: 301_000,
    report: {
      durationMs: 300_400,
      variant: 'EPISODE_MEMBER',
      music: { narrationOnly: false, attributions: ['Track A by Someone (CC BY)'], cues: [{ trackId: 't1', title: 'Track A' }, { trackId: 't1', title: 'Track A' }, { trackId: 't2', title: 'Track B' }] },
      newCast: [{ kind: 'CHARACTER', key: 'governor', costUsd: 0.04 }],
      missingCast: [],
    },
  },
  voiceAssemblyId: 'voice-1',
  commissionRights: { verdict: 'CLEAR' },
  ...o,
});

describe('the catalogue row', () => {
  it('points at the approved versions and the render, with its length from the render report and its rights', () => {
    expect(catalogueEntry(facts())).toEqual({
      entry: {
        channelId: 'channel-1',
        projectId: 'story-1',
        storyKey: 'hanoi-rat-bounty-1902',
        title: 'The Hanoi Rat Bounty',
        subject: 'economics',
        era: '20th century',
        region: 'Vietnam, Hanoi',
        tone: 'ABSURD',
        dossierId: 'dossier-1',
        storyId: 'arch-1',
        scriptId: 'script-1',
        voiceAssemblyId: 'voice-1',
        storyboardId: 'board-1',
        animationRenderId: 'render-1',
        durationMs: 300_400,
        rights: {
          screen: { verdict: 'CLEAR' },
          render: {
            variant: 'EPISODE_MEMBER',
            music: { narrationOnly: false, attributions: ['Track A by Someone (CC BY)'], tracks: [{ trackId: 't1', title: 'Track A' }, { trackId: 't2', title: 'Track B' }] },
            cast: [{ kind: 'CHARACTER', key: 'governor' }],
            missingCast: [],
          },
        },
        originalEpisodeId: 'episode-1',
        commissionScore: 8.4,
      },
    });
  });

  it("takes the asset's length when the report has none, and a score of 0 when none is recorded", () => {
    const r = catalogueEntry(facts({ render: { id: 'render-1', storyboardId: 'board-1', voiceAssemblyId: null, durationMs: 299_000, report: null }, candidate: { ...facts().candidate, commissionScore: null } }));
    expect(r).toMatchObject({ entry: { durationMs: 299_000, commissionScore: 0, rights: { screen: { verdict: 'CLEAR' }, render: { music: { narrationOnly: false, attributions: [], tracks: [] }, cast: [], missingCast: [] } } } });
  });

  it('names what a story that never went through a gate lacks, and is not written', () => {
    expect(catalogueEntry(facts({ dossierId: null, voiceAssemblyId: null }))).toEqual({ missing: ['an approved research dossier', 'an approved narration'] });
  });

  it("reads a report it does not know without failing", () => {
    expect(renderProvenance({ music: { cues: 'nonsense' }, newCast: [{ key: 3 }] })).toEqual({ music: { narrationOnly: false, attributions: [], tracks: [] }, cast: [], missingCast: [] });
  });
});
