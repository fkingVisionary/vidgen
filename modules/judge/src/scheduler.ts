import type { Database } from '@docengine/database';
import { silentLogger, type Logger } from '@docengine/pipeline';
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
 */
export interface IdeasSchedulerConfig {
  enabled: boolean;
  intervalMs: number;
  /** Ideas waiting below which a channel gets a new batch. */
  minWaiting: number;
  batchSize: number;
}

export class IdeasScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly logger: Logger;

  constructor(
    private readonly deps: { db: Database; ideas: IdeasService; logger?: Logger },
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

  /** One look at every channel (returns the channels a batch was started for). */
  async tick(): Promise<string[]> {
    const started: string[] = [];
    try {
      const channels = await this.deps.db.channel.findMany({ where: { status: 'ACTIVE', autonomyLevel: { not: 'L0' } }, select: { id: true, slug: true, name: true } });
      for (const c of channels) {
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
}
