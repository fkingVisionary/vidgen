import { NonRetryableError, type StageContext } from '@docengine/pipeline';
import { MockVoiceProvider, type VoiceLicence } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { createVoiceStage } from './stage.ts';

/**
 * The VOICE job asks the voice account's plan before anything is sent (KI-867): narration made on a plan whose audio
 * may not go in a public video (ElevenLabs' Free plan) would have to be made again on a paid one.
 */
describe('the voice plan comes first (KI-867)', () => {
  const REACHED = 'the job went on to read its runs';
  const ctxOn = (licence: VoiceLicence | null, mock = false) => {
    const asked = { licence: 0 };
    const warned: unknown[] = [];
    const voice = Object.assign(new MockVoiceProvider(), {
      info: { kind: 'VOICE' as const, name: 'elevenlabs', mock, rates: [] },
      ...(licence ? { licence: async () => (asked.licence++, licence) } : {}),
    });
    const ctx = {
      job: { id: 'job-1', input: { runIds: ['run-1'] } },
      project: { id: 'project-1' },
      providers: { voice, storage: { info: { kind: 'STORAGE', name: 's3', mock: false, rates: [] } } },
      db: {
        voiceRun: {
          findMany: async () => {
            throw new Error(REACHED);
          },
        },
      },
      logger: { warn: (o: unknown) => void warned.push(o), info: () => undefined, error: () => undefined },
      signal: new AbortController().signal,
    } as unknown as StageContext;
    return { ctx, asked, warned };
  };
  const run = (ctx: StageContext) => createVoiceStage().run(ctx);

  it('stops before anything is sent on a plan whose audio may not be used commercially, saying how to go on', async () => {
    const { ctx, asked } = ctxOn({ commercial: false, plan: 'free', detail: "ElevenLabs' free plan (status free): its audio may be used non-commercially only" });
    const err = await run(ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NonRetryableError);
    expect((err as Error).message).toBe(
      "No narration was made: the voice account is on a plan whose audio may not be used in a public video (ElevenLabs' free plan (status free): its audio may be used non-commercially only). Move the account to a paid plan, then start the narration again; nothing was spent.",
    );
    expect(asked.licence).toBe(1);
  });

  it('goes on with a paid plan, a plan it could not tell (said in the log), a provider that does not say, and a mock voice', async () => {
    const paid = ctxOn({ commercial: true, plan: 'creator', detail: 'paid' });
    await expect(run(paid.ctx)).rejects.toThrow(REACHED);
    const unknown = ctxOn({ commercial: null, plan: null, detail: 'the plan could not be looked up: HTTP 503' });
    await expect(run(unknown.ctx)).rejects.toThrow(REACHED);
    expect(unknown.warned).toEqual([{ detail: 'the plan could not be looked up: HTTP 503' }]);
    await expect(run(ctxOn(null).ctx)).rejects.toThrow(REACHED);
    const mock = ctxOn({ commercial: false, plan: 'free', detail: 'free' }, true);
    await expect(run(mock.ctx)).rejects.toThrow(REACHED);
    expect(mock.asked.licence).toBe(0);
  });
});
