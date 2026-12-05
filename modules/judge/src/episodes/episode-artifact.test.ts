import { describe, expect, it } from 'vitest';
import { DIGEST_MAX_CHARS } from '../artifacts.ts';
import { STORY_DIGEST_MIN_CHARS, episodeArtifact, episodeArtifactId, type EpisodeDigestInput, type EpisodeDigestStory } from './episode-artifact.ts';

/** The EPISODE gate's artifact (A5b2): the digest the Judge reads, within DIGEST_MAX_CHARS, and its identity (Q11). */

const EPISODE = '00000000-0000-7000-8000-000000000001';

function story(i: number, text = 'A sentence of the story (test).'): EpisodeDigestStory {
  return {
    segmentKey: `S${i}`,
    candidateKey: `K${i}`,
    title: `Story ${i} (test)`,
    subject: 'economics',
    era: '17th century',
    region: 'Holy Roman Empire',
    tone: 'ABSURD',
    commissionScore: 8.25,
    centralQuestion: `Why did story ${i} happen? (test)`,
    scriptVersion: 2,
    opening: [text, text],
    closing: [text, text],
    estimatedSec: 330,
    claims: [{ statement: text, verdict: 'SUPPORTED' }],
  };
}

const input = (n: number, o: Partial<EpisodeDigestInput> = {}): EpisodeDigestInput => ({
  episodeId: EPISODE,
  orderVersion: 2,
  theme: 'Money that stopped meaning anything',
  logline: 'Three times money broke (test).',
  stories: Array.from({ length: n }, (_, i) => story(i + 1)),
  runtime: { estimateSec: 1152.5, minSec: 900, maxSec: 1290, action: 'IN_WINDOW' },
  penalty: 6,
  pairs: [{ from: 'K1', to: 'K2', penalty: 3, reasons: ['same subject (economics)'] }],
  unavoidable: ['S1 (K1) and S2 (K2) are two similar stories side by side (+3: same subject (economics)); no order the opener and closer rules allow keeps them apart'],
  ...o,
});

describe('the EPISODE digest', () => {
  it('states the theme, the runtime and the penalties as facts, the unavoidable problems as facts, and how to send it back', () => {
    const r = episodeArtifact(input(3));
    expect(r.ok).toBe(true);
    const { artifact } = r as Extract<typeof r, { ok: true }>;
    expect(artifact).toMatchObject({ gate: 'EPISODE', kind: 'episode', version: 2, label: 'running order v2', facts: { gate: 'EPISODE' } });
    expect(artifact.digest).toContain('Runtime (computed by code; a fact): estimated 1152.5 s (19.2 min) against the window 900 s–1290 s (15 min–21.5 min): inside the window; the runtime check found IN_WINDOW.');
    expect(artifact.digest).toContain('Order penalty (computed by code; lower is better): 6. Adjacent pairs: K1 → K2: +3 (same subject (economics)).');
    expect(artifact.digest).toContain('(facts: weigh them, do not send the order back for them alone)');
    expect(artifact.digest).toContain('a fix with target "story:S2" drops that story from this episode');
    expect(artifact.digest).toContain('S2 · K2 "Story 2 (test)": subject economics, era 17th century, region Holy Roman Empire, tone ABSURD; commission score 8.25; estimate 330 s (script v2).');
  });

  it('cuts each story to its share so the digest stays within DIGEST_MAX_CHARS', () => {
    const long = 'word '.repeat(2000);
    const r = episodeArtifact(input(12, { stories: Array.from({ length: 12 }, (_, i) => story(i + 1, long)) }));
    expect(r.ok).toBe(true);
    const { artifact } = r as Extract<typeof r, { ok: true }>;
    expect(artifact.digest.length).toBeLessThanOrEqual(DIGEST_MAX_CHARS);
    expect(artifact.digest).toContain('…');
    for (let i = 1; i <= 12; i++) expect(artifact.digest).toContain(`S${i} · K${i}`);
  });

  it('is not judged when the stories cannot each have their share (the Director holds the order)', () => {
    const r = episodeArtifact(input(80));
    expect(r).toMatchObject({ ok: false });
    expect((r as { why: string }).why).toMatch(new RegExp(`under the ${STORY_DIGEST_MIN_CHARS} a story needs$`));
    expect(episodeArtifact(input(0))).toEqual({ ok: false, chars: 0, why: 'the order has no stories' });
  });

  it('names the same order with the same digest by the same uuid, and anything else by another (Q11)', () => {
    const a = episodeArtifact(input(3)) as { ok: true; artifact: { id: string }; digestHash: string };
    const b = episodeArtifact(input(3)) as { ok: true; artifact: { id: string }; digestHash: string };
    const c = episodeArtifact(input(3, { logline: 'Another logline (test).' })) as { ok: true; artifact: { id: string } };
    expect(a.artifact.id).toBe(b.artifact.id);
    expect(a.artifact.id).not.toBe(c.artifact.id);
    expect(a.artifact.id).toBe(episodeArtifactId(EPISODE, 2, a.digestHash));
    expect(episodeArtifactId(EPISODE, 3, a.digestHash)).not.toBe(a.artifact.id);
    expect(a.artifact.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
