import { randomUUID } from 'node:crypto';
import { createChannel } from '@docengine/animation';
import { SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import type { EpisodeCandidateStatus, EpisodeStatus } from '@docengine/core';
import { ProjectService } from '@docengine/pipeline';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { GUARD_LEDGER_RULES, confirmNewEvidence as confirmAt, loadGuardSnapshot, resurfacingGuard, themeGuard } from './guard.ts';
import { EpisodeService } from './service.ts';
import { pitchScores } from './testing.ts';

/**
 * The guard's snapshot of a channel, read from its rows (§3.4): the newest ledger row of each story (with the stored
 * sources a resolvable rejection rests on, and every source of its story's research), the catalogue, the stories live
 * in its other open episodes, and its other episodes' themes. Another channel's rows, and the episode being pitched,
 * are not in it.
 */

const db = useTestDatabase();

async function anthology(slug: string, name: string) {
  return createChannel(db, { slug, name, guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
}

async function candidate(episodeId: string, key: string, storyKey: string, title: string, status: EpisodeCandidateStatus = 'PITCHED') {
  return db.episodeCandidate.create({
    data: { episodeId, candidateKey: key, storyKey, status, title, subjectKey: storyKey.replace(/-/g, ' '), hook: 'h', premise: 'p', angle: 'a', evidenceNotes: 'e', subject: 'history', era: '1930s', region: 'Australia', tone: 'ABSURD', pitchScores: pitchScores(8), pitchScore: 8, rank: Number(key.slice(1)) },
  });
}

async function moveTo(episodeId: string, status: EpisodeStatus, theme: string, decidedAt: Date | null = null) {
  await db.episode.update({ where: { id: episodeId }, data: { status, theme, themeKey: theme.toLowerCase().replace(/\s+/g, '-'), themeReason: decidedAt ? 'Decided (test).' : null, themeDecidedAt: decidedAt } });
}

describe('loadGuardSnapshot', () => {
  it("reads the channel's ledger, catalogue, open episodes and themes, not another channel's nor the episode being pitched", async () => {
    const ch = await anthology('say-what', 'Say What?');
    const other = await anthology('elsewhere', 'Elsewhere');
    const projects = new ProjectService({ db });
    const episodes = new EpisodeService({ db, projects, videoCeilingUsd: 15 });
    const film = await projects.createProject(tulipInput, 'test');
    const source = await db.source.create({ data: { projectId: film.id, sourceType: 'REPUTABLE_SECONDARY', title: 'The Sky Burned, a Report', url: 'https://example.org/sky-report', citation: 'A report (test).' } });

    // An episode in production (one of its stories live, one rejected), then a published one (closed).
    const open = await episodes.pitch('say-what', 'owner');
    await moveTo(open.id, 'COMMISSIONING', 'Wars nobody won', new Date('2026-11-10T00:00:00Z'));
    await candidate(open.id, 'K1', 'great-emu-war-1932', 'The Emu War');
    await candidate(open.id, 'K2', 'pig-war-1859', 'The Pig War', 'REJECTED');
    const published = await episodes.pitch('say-what', 'owner');
    await moveTo(published.id, 'PUBLISHED', 'Strange skies', new Date('2026-11-12T00:00:00Z'));
    await candidate(published.id, 'K1', 'ball-lightning-1726', 'Lightning in the Church', 'ACCEPTED');
    // Another channel: its episode and its ledger are not this channel's history.
    const theirs = await episodes.pitch('elsewhere', 'owner');
    await candidate(theirs.id, 'K1', 'mary-celeste-1872', 'The Empty Ship');

    const decide = (storyKey: string, o: { channelId?: string; outcome?: 'REJECTED' | 'ACCEPTED'; resolvable?: boolean; retired?: boolean; sourceIds?: string[]; at: string }) =>
      db.commissioningDecision.create({
        data: { decisionKey: `test:${randomUUID()}`, channelId: o.channelId ?? ch.channelId, storyKey, stage: 'RESEARCH', outcome: o.outcome ?? 'REJECTED', reason: `${storyKey} (test)`, resolvable: o.resolvable ?? true, retired: o.retired ?? false, guideVersion: 1, decidedBy: 'judge', evidence: { claimKeys: [], sourceIds: o.sourceIds ?? [] }, createdAt: new Date(o.at) },
      });
    await decide('tunguska-event-1908', { outcome: 'ACCEPTED', at: '2026-10-01T00:00:00Z' });
    const newest = await decide('tunguska-event-1908', { sourceIds: [source.id, 'https://example.org/older-paper', randomUUID()], at: '2026-11-01T00:00:00Z' });
    const retired = await decide('philadelphia-experiment-1943', { retired: true, resolvable: false, at: '2026-09-01T00:00:00Z' });
    await decide('mary-celeste-1872', { channelId: other.channelId, resolvable: false, at: '2026-11-05T00:00:00Z' });
    await db.catalogueStory.create({
      data: { channelId: ch.channelId, projectId: randomUUID(), storyKey: 'dancing-plague-1518', title: 'The Dancing Plague', subject: 'history', era: '16th century', region: 'Strasbourg', tone: 'MYSTERY', dossierId: randomUUID(), storyId: randomUUID(), scriptId: randomUUID(), voiceAssemblyId: randomUUID(), storyboardId: randomUUID(), animationRenderId: randomUUID(), durationMs: 300_000, originalEpisodeId: open.id, commissionScore: 8.9 },
    });

    // The episode being pitched: its own stories are its pitch, not prior stories.
    const pitching = await episodes.pitch('say-what', 'owner');
    await candidate(pitching.id, 'K1', 'lake-nyos-disaster-1986', 'The Lake That Exploded');

    const snap = await loadGuardSnapshot(db, ch.channelId, { episodeId: pitching.id });
    const byKey = new Map(snap.stories.map((s) => [s.storyKey, s]));
    expect([...byKey.keys()].sort()).toEqual(['ball-lightning-1726', 'dancing-plague-1518', 'great-emu-war-1932', 'philadelphia-experiment-1943', 'pig-war-1859', 'tunguska-event-1908']);
    // The newest row wins; the sources it rests on are read by id (an id that names no stored source is kept as it is).
    expect(byKey.get('tunguska-event-1908')!.ledger).toMatchObject({
      id: newest.id,
      outcome: 'REJECTED',
      resolvable: true,
      evidence: { sourceIds: [source.id, 'https://example.org/older-paper', expect.any(String)], sources: [{ url: 'https://example.org/sky-report', title: 'The Sky Burned, a Report' }] },
    });
    expect(byKey.get('philadelphia-experiment-1943')!.ledger).toMatchObject({ id: retired.id, retired: true, resolvable: false });
    // Live in an open episode; a rejected candidate is not live, nor is a closed episode's.
    expect(byKey.get('great-emu-war-1932')!.openIn).toEqual({ episodeId: open.id, candidateKey: 'K1', title: 'The Emu War' });
    expect(byKey.get('pig-war-1859')!.openIn).toBeNull();
    expect(byKey.get('ball-lightning-1726')!.openIn).toBeNull();
    expect(byKey.get('dancing-plague-1518')).toMatchObject({ catalogue: 'The Dancing Plague', texts: ['The Dancing Plague', 'dancing plague 1518'], ledger: null, openIn: null });
    expect(snap.themes.map((t) => [t.theme, t.status])).toEqual([
      ['Strange skies', 'PUBLISHED'],
      ['Wars nobody won', 'COMMISSIONING'],
    ]);

    // The guard on that snapshot.
    const verdicts = resurfacingGuard(snap, [
      { key: 'K1', storyKey: 'tunguska-event-1908', title: 'The Sky That Burned', subjectKey: 'Tunguska event, 1908', newEvidence: 'See "The Sky Burned, a Report" again.' },
      { key: 'K2', storyKey: 'tunguska-event-1908', title: 'The Sky That Burned', subjectKey: 'Tunguska event, 1908', newEvidence: 'See https://www.example.org/sky-report/ and https://example.org/older-paper.' },
      { key: 'K3', storyKey: 'tunguska-event-1908-revisited', title: 'Tunguska Event Revisited', subjectKey: 'Tunguska event', newEvidence: 'An expedition reported on 2026-11-20: "Tunguska Expedition Field Notes".' },
      { key: 'K4', storyKey: 'emu-war', title: 'When Emus Won a War', subjectKey: 'Great Emu War, 1932', newEvidence: null },
      { key: 'K5', storyKey: 'mary-celeste-1872', title: 'The Empty Ship', subjectKey: 'Mary Celeste, 1872', newEvidence: null },
      { key: 'K6', storyKey: 'ball-lightning-1726', title: 'Lightning in the Church', subjectKey: 'Ball lightning, 1726', newEvidence: null },
      { key: 'K7', storyKey: 'philadelphia-experiment-1943', title: 'The Ship That Vanished', subjectKey: 'Philadelphia Experiment, 1943', newEvidence: 'A 2027 interview.' },
      { key: 'K8', storyKey: 'dancing-plague-1518', title: 'Dance Till You Drop', subjectKey: 'Dancing plague, 1518', newEvidence: null },
      { key: 'K9', storyKey: 'lake-nyos-disaster-1986', title: 'The Lake That Exploded', subjectKey: 'Lake Nyos disaster, 1986', newEvidence: null },
    ]);
    expect(verdicts.map((v) => [v.key, v.drop?.rule ?? null])).toEqual([
      ['K1', 'NO_NEW_EVIDENCE'], // the quoted title is the stored source's, read by its id
      ['K2', 'NO_NEW_EVIDENCE'], // both URLs are ones the rejection rests on
      ['K3', null],
      ['K4', 'OPEN_EPISODE'],
      ['K5', null], // rejected for good on another channel only
      ['K6', null], // made in a closed episode's pitch, never decided nor catalogued
      ['K7', 'RETIRED'],
      ['K8', 'CATALOGUE'],
      ['K9', null], // the pitched episode's own story
    ]);
    // K3 names a source the rejection did not have: admitted once a search finds it (verify), its date alone would not do.
    expect(verdicts[2]!.admittedOver).toEqual([{ storyKey: 'tunguska-event-1908', over: 'NEW_EVIDENCE', priorDecisionId: newest.id, source: null, found: null }]);
    expect(verdicts[2]!.verify).toMatchObject([{ storyKey: 'tunguska-event-1908', priorDecisionId: newest.id, matchedBy: 'TITLE', urls: [], titles: ['Tunguska Expedition Field Notes'] }]);
    expect(resurfacingGuard(snap, [{ key: 'K3', storyKey: 'tunguska-event-1908-revisited', title: 'Tunguska Event Revisited', subjectKey: 'Tunguska event', newEvidence: 'An expedition reported on 2026-11-20.' }])[0]!.drop).toMatchObject({ rule: 'NO_NEW_EVIDENCE', priorDecisionId: newest.id });
    expect(verdicts[3]!.drop).toMatchObject({ matchedStoryKey: 'great-emu-war-1932', matchedBy: 'TITLE', matched: 'The Emu War', priorDecisionId: null, resolvable: true, retired: false });

    // The theme guard on it: an open episode's theme, not a published one's.
    expect(themeGuard(snap, 'Wars nobody won', new Date())).toMatchObject({ why: 'OPEN', episodeId: open.id, matchedBy: 'KEY' });
    expect(themeGuard(snap, 'Wars that nobody ever won', new Date())).toMatchObject({ why: 'OPEN', episodeId: open.id, matchedBy: 'WORDS' });
    expect(themeGuard(snap, 'Strange skies', new Date())).toBeNull();

    // Every ledger row of the channel counts, the pitched episode's own strikes included.
    await decide('lake-nyos-disaster-1986', { retired: true, resolvable: false, at: '2026-12-01T00:00:00Z' });
    const again = await loadGuardSnapshot(db, ch.channelId, { episodeId: pitching.id });
    expect(again.stories.find((s) => s.storyKey === 'lake-nyos-disaster-1986')).toMatchObject({ texts: ['lake nyos disaster 1986'], openIn: null, ledger: { retired: true } });
    // Without an episode being pitched, every episode of the channel is read.
    const all = await loadGuardSnapshot(db, ch.channelId);
    expect(all.themes.map((t) => t.episodeId)).toEqual([pitching.id, published.id, open.id]);
    expect(all.stories.find((s) => s.storyKey === 'lake-nyos-disaster-1986')!.openIn).toMatchObject({ episodeId: pitching.id, candidateKey: 'K1' });
  });

  it("never reads the guard's own rows back: one neither hides the sources of the rejection it repeats nor spreads a retirement", async () => {
    const ch = await anthology('say-what', 'Say What?');
    const projects = new ProjectService({ db });
    const episodes = new EpisodeService({ db, projects, videoCeilingUsd: 15 });
    const film = await projects.createProject(tulipInput, 'test');
    const nasa = await db.source.create({ data: { projectId: film.id, sourceType: 'REPUTABLE_SECONDARY', title: 'The Tunguska Impact Revisited', url: 'https://www.nasa-history.org/tunguska-revisited', citation: 'A history (test).' } });
    const earlier = await episodes.pitch('say-what', 'owner');
    const row = (decisionKey: string, storyKey: string, o: { resolvable: boolean; retired?: boolean; sourceIds?: string[]; at: string; by?: string }) =>
      db.commissioningDecision.create({
        data: { decisionKey, channelId: ch.channelId, episodeId: decisionKey.startsWith('guard:') ? earlier.id : null, storyKey, stage: decisionKey.startsWith('guard:') ? 'PITCH' : 'RESEARCH', outcome: 'REJECTED', reason: `${decisionKey} (test)`, resolvable: o.resolvable, retired: o.retired ?? false, guideVersion: 1, decidedBy: o.by ?? 'judge', evidence: { claimKeys: [], sourceIds: o.sourceIds ?? [] }, createdAt: new Date(o.at) },
      });

    // 1. A rejection that rested on a source; then the guard's row for a pitch that named only that source again.
    const rejection = await row('commission:judgement-1', 'tunguska-event-1908', { resolvable: true, sourceIds: [nasa.id], at: '2026-11-01T00:00:00Z' });
    await row(`guard:${earlier.id}:K1`, 'tunguska-event-1908', { resolvable: true, at: '2026-11-20T00:00:00Z', by: 'code' });
    // 2. A retired story, titled like another one; the guard's row for that other story, the retirement copied.
    const retired = await row('retire:decision-9', 'centralia-mine-fire-1962', { resolvable: false, retired: true, at: '2026-10-01T00:00:00Z', by: 'owner' });
    await db.episode.update({ where: { id: earlier.id }, data: { status: 'CANCELLED' } });
    await candidate(earlier.id, 'K2', 'centralia-mine-fire-1962', 'The Sky That Burned', 'REJECTED');
    await row(`guard:${earlier.id}:K3`, 'carrington-event-1859', { resolvable: false, retired: true, at: '2026-11-20T00:00:00Z', by: 'code' });
    expect(GUARD_LEDGER_RULES).toEqual(['RETIRED', 'REJECTED', 'STRUCK', 'NO_NEW_EVIDENCE']);

    const snap = await loadGuardSnapshot(db, ch.channelId);
    // The rejection still decides its story, with its source; the other story has no decision of its own.
    expect(snap.stories.find((x) => x.storyKey === 'tunguska-event-1908')!.ledger).toMatchObject({ id: rejection.id, evidence: { sources: [{ url: 'https://www.nasa-history.org/tunguska-revisited' }] } });
    expect(snap.stories.find((x) => x.storyKey === 'carrington-event-1859')).toBeUndefined();
    expect(snap.stories.find((x) => x.storyKey === 'centralia-mine-fire-1962')!.ledger!.id).toBe(retired.id);

    const [again, solar, titled] = resurfacingGuard(snap, [
      // The same source again (as another URL form): not new, so nothing to search for.
      { key: 'K1', storyKey: 'tunguska-event-1908', title: 'The Sky That Exploded', subjectKey: 'Tunguska event, 1908', newEvidence: 'See http://nasa-history.org/tunguska-revisited/' },
      // The other story under a title of its own: free.
      { key: 'K2', storyKey: 'carrington-event-1859', title: 'The Solar Storm of 1859', subjectKey: 'Carrington Event, 1859', newEvidence: null },
      // Under the retired story's title it is still matched to that story, by its own decision.
      { key: 'K3', storyKey: 'carrington-event-1859', title: 'When the Sky Burned', subjectKey: 'Carrington Event, 1859', newEvidence: null },
    ]);
    expect(again).toMatchObject({ drop: { rule: 'NO_NEW_EVIDENCE', priorDecisionId: rejection.id }, verify: [] });
    expect(solar!.drop).toBeNull();
    expect(titled!.drop).toMatchObject({ rule: 'RETIRED', matchedStoryKey: 'centralia-mine-fire-1962', matchedBy: 'TITLE', priorDecisionId: retired.id });
  });
  it("reads every source of a rejected story's research with the snapshot: the guard takes none of them as new", async () => {
    const ch = await anthology('say-what', 'Say What?');
    const other = await anthology('elsewhere', 'Elsewhere');
    const projects = new ProjectService({ db });
    const episodes = new EpisodeService({ db, projects, videoCeilingUsd: 15 });
    const research = async (title: string, sources: { title: string; url: string | null }[]) => {
      const project = await projects.createProject({ ...tulipInput, title }, 'test');
      for (const s of sources) await db.source.create({ data: { projectId: project.id, sourceType: 'REPUTABLE_SECONDARY', title: s.title, url: s.url, normalizedUrl: s.url, citation: `${s.title} (test).` } });
      return project;
    };
    const decide = (decisionKey: string, storyKey: string, o: { channelId?: string; episodeId?: string; projectId?: string; candidateId?: string; resolvable?: boolean; retired?: boolean; at: string }) =>
      db.commissioningDecision.create({
        data: { decisionKey, channelId: o.channelId ?? ch.channelId, episodeId: o.episodeId ?? null, projectId: o.projectId ?? null, candidateId: o.candidateId ?? null, storyKey, stage: decisionKey.startsWith('strike:') ? 'PITCH' : 'RESEARCH', outcome: 'REJECTED', reason: `${decisionKey} (test)`, resolvable: o.resolvable ?? true, retired: o.retired ?? false, guideVersion: 1, decidedBy: 'judge', evidence: { claimKeys: [], sourceIds: [] }, createdAt: new Date(o.at) },
      });

    // Tunguska, researched twice: first in a project an older ledger row names, then in the project of a later
    // episode's candidate, whose research failed (the newest row, which names no project).
    const first = await research('Tunguska, first research', [
      { title: 'The Tunguska Impact Revisited', url: 'https://www.nasa-history.org/tunguska-revisited' },
      { title: 'Kulik Expedition Diaries', url: null },
    ]);
    const second = await research('Tunguska, second research', [{ title: 'Tunguska event | Encyclopedia', url: 'https://www.encyclopedia.org/event/Tunguska-event' }]);
    const before = await episodes.pitch('say-what', 'owner');
    await moveTo(before.id, 'CANCELLED', 'Strange skies');
    await decide('commission:judgement-1', 'tunguska-event-1908', { episodeId: before.id, projectId: first.id, at: '2026-09-01T00:00:00Z' });
    const pitching = await episodes.pitch('say-what', 'owner');
    const again = await candidate(pitching.id, 'K1', 'tunguska-event-1908', 'The Sky That Burned', 'REJECTED');
    await db.episodeCandidate.update({ where: { id: again.id }, data: { projectId: second.id } });
    const newest = await decide('research-failed:job-2', 'tunguska-event-1908', { episodeId: pitching.id, candidateId: again.id, at: '2026-11-01T00:00:00Z' });

    // Stories whose rejection no evidence lifts get none: a struck one, a retired one.
    const struckProject = await research('Carrington, research', [{ title: 'The Solar Storm Papers', url: 'https://example.org/solar-storm-papers' }]);
    const struck = await candidate(before.id, 'K2', 'carrington-event-1859', 'The Solar Storm of 1859', 'REJECTED');
    await db.episodeCandidate.update({ where: { id: struck.id }, data: { projectId: struckProject.id } });
    await decide(`strike:${before.id}:K2`, 'carrington-event-1859', { episodeId: before.id, candidateId: struck.id, at: '2026-09-02T00:00:00Z' });
    const retiredProject = await research('Philadelphia, research', [{ title: 'The Ship Logbook of 1943', url: 'https://example.org/logbook' }]);
    await decide('commission:judgement-3', 'philadelphia-experiment-1943', { projectId: retiredProject.id, retired: true, resolvable: false, at: '2026-09-03T00:00:00Z' });
    // Another channel's research on a story of the same key is not this channel's.
    const theirs = await research('Mary Celeste, their research', [{ title: 'The Empty Ship Inquiry', url: 'https://example.org/empty-ship-inquiry' }]);
    await decide('commission:judgement-4', 'mary-celeste-1872', { channelId: other.channelId, projectId: theirs.id, at: '2026-09-04T00:00:00Z' });
    const ours = await decide('commission:judgement-5', 'mary-celeste-1872', { at: '2026-09-05T00:00:00Z' });

    const snap = await loadGuardSnapshot(db, ch.channelId, { episodeId: pitching.id });
    const ledgerOf = (storyKey: string) => snap.stories.find((x) => x.storyKey === storyKey)!.ledger!;
    // Both research projects' sources, by URL and title; the pitched episode's own research included.
    expect(ledgerOf('tunguska-event-1908')).toMatchObject({ id: newest.id, evidence: { sourceIds: [], sources: [] } });
    expect([...ledgerOf('tunguska-event-1908').dossierSources].sort((a, b) => a.title!.localeCompare(b.title!))).toEqual([
      { url: null, title: 'Kulik Expedition Diaries' },
      { url: 'https://www.nasa-history.org/tunguska-revisited', title: 'The Tunguska Impact Revisited' },
      { url: 'https://www.encyclopedia.org/event/Tunguska-event', title: 'Tunguska event | Encyclopedia' },
    ]);
    expect(ledgerOf('carrington-event-1859').dossierSources).toEqual([]);
    expect(ledgerOf('philadelphia-experiment-1943').dossierSources).toEqual([]);
    expect(ledgerOf('mary-celeste-1872')).toMatchObject({ id: ours.id, dossierSources: [] });

    // A pitch that cites a source of the story's own research names nothing new, whichever project holds it.
    const pitch = (key: string, newEvidence: string) => ({ key, storyKey: 'tunguska-event-1908', title: 'The Sky That Exploded', subjectKey: 'Tunguska event, 1908', newEvidence });
    const [encyclopedia, diaries, nasa, fresh] = resurfacingGuard(snap, [
      pitch('K2', 'See https://encyclopedia.org/event/Tunguska-event'),
      pitch('K3', 'The newly found "Kulik Expedition Diaries"'),
      pitch('K4', 'See http://nasa-history.org/tunguska-revisited/?utm_source=pitch'),
      pitch('K5', 'See https://www.jstor.org/stable/tunguska-2026'),
    ]);
    for (const v of [encyclopedia, diaries, nasa]) expect(v, v!.key).toMatchObject({ drop: { rule: 'NO_NEW_EVIDENCE', priorDecisionId: newest.id, reason: `resurfaced without new evidence (ledger ${newest.id})` }, verify: [] });
    // A source it does not hold is searched for, against the decision's date and everything known.
    expect(fresh!.drop).toBeNull();
    expect(fresh!.verify).toMatchObject([{ priorDecisionId: newest.id, decidedAt: new Date('2026-11-01T00:00:00Z'), urls: ['https://www.jstor.org/stable/tunguska-2026'] }]);
    expect([...fresh!.verify[0]!.known.urls].sort()).toEqual(['encyclopedia.org/event/Tunguska-event', 'nasa-history.org/tunguska-revisited']);
    const page = { url: 'https://www.jstor.org/stable/tunguska-2026', title: 'Tunguska: the 2026 survey', snippet: 'A new survey of the site of the Tunguska event.' };
    const confirmNewEvidence = (v: Parameters<typeof confirmAt>[0], results: Parameters<typeof confirmAt>[1]) => confirmAt(v, results, new Date('2026-12-04T00:00:00Z'));
    expect(confirmNewEvidence(fresh!, [{ ...page, publishedDate: '2026-11-20' }]).admittedOver).toEqual([{ storyKey: 'tunguska-event-1908', over: 'NEW_EVIDENCE', priorDecisionId: newest.id, source: page.url, found: { url: page.url, publishedDate: '2026-11-20' } }]);
    expect(confirmNewEvidence(fresh!, [{ ...page, publishedDate: '2026-10-31' }]).drop).toMatchObject({ rule: 'NO_NEW_EVIDENCE' });
    expect(confirmNewEvidence(fresh!, [page]).drop).toMatchObject({ rule: 'NO_NEW_EVIDENCE' });
    // The other stories: struck and retired whatever is cited; this channel's Mary Celeste may cite the other's source.
    const others = resurfacingGuard(snap, [
      { key: 'K6', storyKey: 'carrington-event-1859', title: 'The Solar Storm of 1859', subjectKey: 'Carrington Event, 1859', newEvidence: 'See https://www.jstor.org/stable/carrington-2026' },
      { key: 'K7', storyKey: 'mary-celeste-1872', title: 'The Empty Ship', subjectKey: 'Mary Celeste, 1872', newEvidence: 'See https://example.org/empty-ship-inquiry' },
    ]);
    expect(others.map((v) => [v.key, v.drop?.rule ?? null, v.verify.length])).toEqual([
      ['K6', 'STRUCK', 0],
      ['K7', null, 1],
    ]);
  });
});
