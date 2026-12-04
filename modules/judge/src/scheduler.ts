import { channelConfigById } from '@docengine/channel';
import type { Database } from '@docengine/database';
import { silentLogger, type Logger } from '@docengine/pipeline';
import type { EpisodeService } from './episodes/service.ts';
import { ideasPause, type IdeasService } from './ideas.ts';

/**
 * Keeps each autonomous channel's pipeline full (STUDIO_PLAN §3): on every
 * tick, a channel above L0 with fewer than `minWaiting` ideas waiting for the
 * person, and no batch running, gets a new batch from its Ideas agent —
 * unless its agent rests: its last batches pitched nothing to decide (the
 * commissioning rejected everything, or they repeated or failed), so none is
 * started for a day after the last (ideasPause; the inbox says why, and a
 * person can ask at any time). Off when the autopilot is off
 * (AUTOPILOT_ENABLED=false) or IDEAS_AUTOGENERATE is.
 *
 * With anthology episodes on (`episodes`: AUTOPILOT_ENABLED and
 * EPISODES_ENABLED; docs/design/ANTHOLOGY_EPISODES.md §3.1), a channel whose
 * newest guide makes anthology episodes gets no single-film ideas. With an
 * episode service wired (EPISODES_AUTOPITCH), it is pitched an episode instead
 * whenever it has none being pitched or waiting for Gate 1
 * (EpisodeService.ensurePitched); without one, auto-pitch is off and only its
 * owner pitches (a debug line, nothing else). Every other channel is looked at
 * as before. With episodes off, nothing changes and no episode is pitched.
 */
export interface IdeasSchedulerConfig {
  enabled: boolean;
  intervalMs: number;
  /** Ideas waiting below which a channel gets a new batch. */
  minWaiting: number;
  batchSize: number;
  /** Anthology episodes are on: anthology channels get no single-film ideas, and are pitched episodes when an episode service is wired (default off). */
  episodes?: boolean;
  /** Single-film ideas are generated (IDEAS_AUTOGENERATE; default on). Off with episodes on: only episodes are pitched. */
  ideas?: boolean;
}

export class IdeasScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly logger: Logger;

  constructor(
    private readonly deps: { db: Database; ideas: IdeasService; episodes?: Pick<EpisodeService, 'ensurePitched'>; logger?: Logger },
    private readonly config: IdeasSchedulerConfig,
  ) {
    this.logger = deps.logger ?? silentLogger;
  }

  start(): void {
    if (!this.config.enabled || this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.config.intervalMs);
    this.timer.unref?.();
    setTimeout(() => void this.tick(), Math.min(this.config.intervalMs, 120_000)).unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One look at every channel (returns the channels a batch was started, or an episode pitched, for). */
  async tick(): Promise<string[]> {
    const started: string[] = [];
    try {
      const channels = await this.deps.db.channel.findMany({ where: { status: 'ACTIVE', autonomyLevel: { not: 'L0' } }, select: { id: true, slug: true, name: true } });
      for (const c of channels) {
        if (this.config.episodes && (await this.makesEpisodes(c))) {
          if (await this.pitchEpisode(c)) started.push(c.slug);
          continue;
        }
        if (this.config.ideas === false) continue;
        const waiting = await this.deps.db.channelIdea.count({ where: { channelId: c.id, status: 'PITCHED' } });
        if (waiting >= this.config.minWaiting) continue;
        const pause = await ideasPause(this.deps.db, c);
        if (pause) {
          this.logger.info({ channel: c.slug, until: pause.until, why: pause.message }, 'ideas scheduler: the channel\'s last batches pitched nothing; it rests');
          continue;
        }
        try {
          await this.deps.ideas.generate(c.id, { count: this.config.batchSize }, 'scheduler');
          started.push(c.slug);
        } catch (err) {
          this.logger.info({ channel: c.slug, err: err instanceof Error ? err.message : String(err) }, 'ideas scheduler skipped a channel');
        }
      }
    } catch (err) {
      this.logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'ideas scheduler tick failed');
    }
    return started;
  }

  /** Whether the channel's newest guide makes anthology episodes (a guide that cannot be read: not here; its ideas fail with why, as before). */
  private async makesEpisodes(c: { id: string; slug: string }): Promise<boolean> {
    try {
      const config = await channelConfigById(this.deps.db, c.id);
      return config.guide !== null && config.profile.editorial.defaultFormat === 'ANTHOLOGY';
    } catch (err) {
      this.logger.warn({ channel: c.slug, err: err instanceof Error ? err.message : String(err) }, 'ideas scheduler: the channel\'s guide cannot be read');
      return false;
    }
  }

  /** Pitches the anthology channel an episode unless one is open; true when one was pitched. No episode service: auto-pitch is off. */
  private async pitchEpisode(c: { id: string; slug: string }): Promise<boolean> {
    if (!this.deps.episodes) {
      this.logger.debug({ channel: c.slug }, 'ideas scheduler: episode auto-pitch is off (EPISODES_AUTOPITCH); the anthology channel is pitched by its owner');
      return false;
    }
    try {
      const r = await this.deps.episodes.ensurePitched(c.id);
      if (r.outcome === 'PITCHED') this.logger.info({ channel: c.slug, episodeId: r.episode.id, stories: r.episode.storiesTarget }, 'ideas scheduler: an episode is being pitched');
      else if (r.outcome === 'REFUSED') this.logger.info({ channel: c.slug, code: r.code, why: r.message }, 'ideas scheduler: no episode is pitched for the channel');
      return r.outcome === 'PITCHED';
    } catch (err) {
      this.logger.warn({ channel: c.slug, err: err instanceof Error ? err.message : String(err) }, 'ideas scheduler: the episode pitch failed');
      return false;
    }
  }
}
