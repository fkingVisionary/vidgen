import { randomUUID } from 'node:crypto';
import { DEFAULT_DELIVERY, DEFAULT_VOICE_PROFILE_CONFIG } from '@docengine/core';
import type { ProjectService } from '@docengine/pipeline';
import { ElevenLabsVoiceProvider, MockVoiceProvider, type ProviderSet, type VoiceLicence } from '@docengine/providers';
import { describe, expect, it, vi } from 'vitest';
import type { ProfileRow } from './config.ts';
import type { Production } from './profiles.ts';
import type { VoiceScript } from './script.ts';
import { ACCOUNT_BLOCK, CREDIT_MARGIN, FREE_PLAN_BLOCK, LEAST_CREDITS_PER_CHARACTER, VoiceService, accountLook } from './service.ts';

/**
 * The voice account is read before a narration is planned to start (KI-913): a plan on the Free plan, or with credits
 * that are certainly too few, is blocked with what to do about it, before any run or job exists; credits that may not
 * last are a warning, and block nothing. No database, no network: the account's answer comes from a fake endpoint, the
 * script and the production profile from modules of their own, replaced here.
 */

const hoisted = vi.hoisted(() => ({ script: null as unknown, production: null as unknown }));
vi.mock('./script.ts', async (original) => ({ ...(await original<typeof import('./script.ts')>()), approvedScript: async () => ({ id: 'script-1', version: 1 }), loadScriptForVoice: async () => hoisted.script }));
vi.mock('./profiles.ts', async (original) => ({ ...(await original<typeof import('./profiles.ts')>()), resolveProduction: async () => hoisted.production, profileViews: async () => [{ name: 'House narrator', version: 1 }] }));

describe('the voice account, asked once (accountLook)', () => {
  const voiceOn = (licence: (VoiceLicence & { creditsLeft?: number | null }) | Error | null, mock = false, perCharacter?: (model: string) => number | null) => {
    const asked = { licence: 0, quick: [] as boolean[] };
    const voice = {
      info: { kind: 'VOICE' as const, name: 'elevenlabs', mock, rates: [] },
      ...(licence
        ? {
            licence: async (o?: { quick?: boolean }) => {
              asked.licence++;
              asked.quick.push(o?.quick === true);
              if (licence instanceof Error) throw licence;
              return licence;
            },
          }
        : {}),
      ...(perCharacter ? { creditsPerCharacter: perCharacter } : {}),
    };
    return { voice, asked };
  };
  const paid = (creditsLeft: number | null | undefined, creditsResetAt?: string) => ({ commercial: true, plan: 'creator', detail: 'paid', ...(creditsLeft === undefined ? {} : { creditsLeft }), ...(creditsResetAt ? { creditsResetAt } : {}) });
  const of = (characters: number, model = 'eleven_v4') => ({ characters, model });
  const CLEAR = { blocked: null, warning: null };

  it('blocks on the Free plan, whatever its credits, in words the owner can act on', async () => {
    const { voice, asked } = voiceOn({ commercial: false, plan: 'free', detail: 'free', creditsLeft: 10_000 });
    expect(await accountLook(voice, of(100))).toEqual({ blocked: 'The voice account is on the Free plan, which cannot be used for a published video. Upgrade the plan, then start the narration.', warning: null });
    expect(FREE_PLAN_BLOCK).toBe('The voice account is on the Free plan, which cannot be used for a published video. Upgrade the plan, then start the narration.');
    expect(asked.licence).toBe(1);
    // A page waits on this look: it asks the quick way (one short attempt), never the job guard's patient one.
    expect(asked.quick).toEqual([true]);
  });

  it('a count the provider did not call firm only warns, however few it shows: the account may go past its limit', async () => {
    const unsure = { ...paid(0), creditsUnsure: true as const };
    expect(await accountLook(voiceOn(unsure).voice, of(8_000))).toEqual({
      blocked: null,
      warning: 'The voice account may run out of credits during this narration: 0 left, about 10,000 needed. If it does, what was made is kept and Retry finishes it after you add credits.',
    });
    // The same count called firm is certainly too few.
    expect((await accountLook(voiceOn(paid(0)).voice, of(8_000))).blocked).toMatch(/^The voice account has 0 credits left/);
  });

  it('blocks only when the credits are certainly too few: fewer than a fifth of a credit a character, with whole numbers', async () => {
    expect(LEAST_CREDITS_PER_CHARACTER).toBe(0.2);
    expect(CREDIT_MARGIN).toBe(1.25);
    // 8,000 characters cannot take fewer than 1,600 credits: 1,599 are certainly too few, 1,600 are not.
    expect(await accountLook(voiceOn(paid(1_599)).voice, of(8_000))).toEqual({ blocked: 'The voice account has 1,599 credits left; this narration needs about 10,000. Add credits, then start the narration.', warning: null });
    expect((await accountLook(voiceOn(paid(1_600)).voice, of(8_000))).blocked).toBeNull();
    expect((await accountLook(voiceOn(paid(0)).voice, of(8_001))).blocked).toBe('The voice account has 0 credits left; this narration needs about 10,002. Add credits, then start the narration.');
    expect((await accountLook(voiceOn(paid(1)).voice, of(1_234_567))).blocked).toBe('The voice account has 1 credit left; this narration needs about 1,543,209. Add credits, then start the narration.');
    // The narration the provider counted at 1,606 credits (7,315 characters, KI-633) is not refused on an account
    // that has them, though a credit a character would call for 9,144.
    expect((await accountLook(voiceOn(paid(1_606)).voice, of(7_315))).blocked).toBeNull();
    // An empty narration is never short.
    expect(await accountLook(voiceOn(paid(0)).voice, of(0))).toEqual(CLEAR);
  });

  it('warns, and blocks nothing, when the credits may not last: between that floor and what the narration is likely to need', async () => {
    // 8,000 characters are likely to need 10,000 credits (a credit a character and a quarter more).
    expect(await accountLook(voiceOn(paid(1_600)).voice, of(8_000))).toEqual({
      blocked: null,
      warning: 'The voice account may run out of credits during this narration: 1,600 left, about 10,000 needed. If it does, what was made is kept and Retry finishes it after you add credits.',
    });
    expect((await accountLook(voiceOn(paid(9_999)).voice, of(8_000))).warning).toBe('The voice account may run out of credits during this narration: 9,999 left, about 10,000 needed. If it does, what was made is kept and Retry finishes it after you add credits.');
    expect(await accountLook(voiceOn(paid(10_000)).voice, of(8_000))).toEqual(CLEAR);
  });

  it('counts what is likely needed at the model’s credits a character, when the provider says them; the floor is the same for every model', async () => {
    const rate = (model: string) => (model === 'eleven_flash_v2_5' ? 0.5 : model === 'eleven_v4' ? 1 : null);
    // A flash model: 8,000 characters are likely to need 5,000.
    expect(await accountLook(voiceOn(paid(5_000), false, rate).voice, of(8_000, 'eleven_flash_v2_5'))).toEqual(CLEAR);
    expect((await accountLook(voiceOn(paid(4_999), false, rate).voice, of(8_000, 'eleven_flash_v2_5'))).warning).toMatch(/: 4,999 left, about 5,000 needed\./);
    expect((await accountLook(voiceOn(paid(1_599), false, rate).voice, of(8_000, 'eleven_flash_v2_5'))).blocked).toBe('The voice account has 1,599 credits left; this narration needs about 5,000. Add credits, then start the narration.');
    // A model it has no rate for is counted at a credit a character, like a provider that says nothing.
    expect((await accountLook(voiceOn(paid(9_999), false, rate).voice, of(8_000, 'some_new_model'))).warning).toMatch(/about 10,000 needed/);
    expect((await accountLook(voiceOn(paid(9_999), false, rate).voice, of(8_000, 'eleven_v4'))).warning).toMatch(/about 10,000 needed/);
  });

  it('says when the credits refill, in plain words (UTC), when that is within three days; not for a later, past or unreadable date', async () => {
    const now = new Date('2026-12-30T15:00:00Z');
    const short = (resetAt?: string) => accountLook(voiceOn(paid(100, resetAt)).voice, of(8_000), now);
    expect((await short('2027-01-01T00:30:00.000Z')).blocked).toBe('The voice account has 100 credits left; this narration needs about 10,000. They refill on Friday, 1 January. Add credits, then start the narration.');
    // The day is the UTC day, whatever the zone of the machine: a minute before midnight is still Thursday.
    expect((await short('2026-12-31T23:59:00.000Z')).blocked).toBe('The voice account has 100 credits left; this narration needs about 10,000. They refill on Thursday, 31 December. Add credits, then start the narration.');
    const plain = 'The voice account has 100 credits left; this narration needs about 10,000. Add credits, then start the narration.';
    // Exactly three days ahead is said; a minute more is not.
    expect((await short('2027-01-02T15:00:00.000Z')).blocked).toMatch(/\. They refill on Saturday, 2 January\. Add credits/);
    expect((await short('2027-01-02T15:01:00.000Z')).blocked).toBe(plain);
    expect((await short('2026-12-30T15:00:00.000Z')).blocked).toBe(plain);
    expect((await short('2026-12-01T00:00:00.000Z')).blocked).toBe(plain);
    expect((await short('soon')).blocked).toBe(plain);
    expect((await short()).blocked).toBe(plain);
    // Every block of the account still opens the way a caller that asks again later looks for.
    expect(ACCOUNT_BLOCK.test((await short('2027-01-01T00:30:00.000Z')).blocked!)).toBe(true);
    // The warning says it too, last.
    expect((await accountLook(voiceOn(paid(2_000, '2027-01-01T00:30:00.000Z')).voice, of(8_000), now)).warning).toBe(
      'The voice account may run out of credits during this narration: 2,000 left, about 10,000 needed. If it does, what was made is kept and Retry finishes it after you add credits. They refill on Friday, 1 January.',
    );
  });

  it('blocks and warns of nothing when the plan or the credits cannot be told, the lookup fails, the provider does not say, or the voice is a mock', async () => {
    expect(await accountLook(voiceOn(paid(null)).voice, of(8_000))).toEqual(CLEAR);
    expect(await accountLook(voiceOn(paid(undefined)).voice, of(8_000))).toEqual(CLEAR);
    expect(await accountLook(voiceOn({ commercial: null, plan: null, detail: 'the plan could not be looked up: HTTP 503', creditsLeft: null }).voice, of(8_000))).toEqual(CLEAR);
    const broken = voiceOn(new Error('socket hang up'));
    expect(await accountLook(broken.voice, of(8_000))).toEqual(CLEAR);
    expect(broken.asked.licence).toBe(1);
    expect(await accountLook(voiceOn(null).voice, of(8_000))).toEqual(CLEAR);
    const mock = voiceOn({ commercial: false, plan: 'free', detail: 'free', creditsLeft: 0 }, true);
    expect(await accountLook(mock.voice, of(8_000))).toEqual(CLEAR);
    expect(mock.asked.licence).toBe(0);
    expect(await accountLook(new MockVoiceProvider(), of(8_000, 'mock'))).toEqual(CLEAR);
  });
});

describe('a plan reads the voice account before anything is created (VoiceService.plan)', () => {
  const TEXTS = ['The first bulb changed hands in spring.', 'By summer it had a price, and by autumn the price had doubled.', 'In winter nobody could pay.'];
  const blocks = TEXTS.map((text, order) => ({ id: `block-${order + 1}`, key: `1.${order + 1}`, text, delivery: DEFAULT_DELIVERY, visual: { intent: 'NONE' as const, mustShow: [], mustAvoid: [], priority: 'NORMAL' as const, fictional: false, note: '' }, infoClass: 'DOCUMENTED' as const, speakerId: null, order, sectionKey: 'SC01', estimatedDurationSec: 4 }));
  hoisted.script = { id: 'script-1', version: 1, status: 'APPROVED', sections: [{ id: 'section-1', key: 'SC01', sequence: 1, title: 'The bulb', blocks }], pronunciations: [], blocks: new Map(blocks.map((b) => [b.key, b])) } satisfies VoiceScript;

  /** A studio whose voice account answers the subscription lookup with `subscription` (an Error: the lookup fails). */
  function studio(subscription: Record<string, unknown> | Error, lexicon: { term: string; status: string }[] = []) {
    const lookups: string[] = [];
    const voice = new ElevenLabsVoiceProvider({
      apiKey: 'unit-test-key',
      model: 'eleven_v4',
      voiceId: 'voice-abc',
      outputFormat: 'mp3_44100_128',
      sleep: async () => undefined,
      fetch: async (input) => {
        lookups.push(String(input).replace('https://api.elevenlabs.io', ''));
        if (subscription instanceof Error) throw subscription;
        return Response.json(subscription);
      },
    });
    const version = {
      id: randomUUID(),
      name: 'House narrator',
      version: 1,
      provider: 'elevenlabs',
      voiceId: 'voice-abc',
      modelId: 'eleven_v4',
      language: 'en',
      outputFormat: 'mp3_44100_128',
      config: { ...DEFAULT_VOICE_PROFILE_CONFIG, providerSettings: voice.normalizeSettings({}).settings },
      active: true,
      notes: null,
      createdBy: 'system',
      createdAt: new Date(0),
      familyId: null,
      basedOnId: null,
      origin: { kind: 'DEFAULTS' },
      family: null,
    } as unknown as ProfileRow;
    hoisted.production = { languageVersionId: 'language-1', language: 'en', mode: 'DEFAULT', revision: 0, family: null, version, newer: null, overrides: {}, problem: null, blocked: null, notices: [], updatedBy: null, updatedAt: null } satisfies Production;
    const written: string[] = [];
    const db = {
      project: { findUnique: async () => ({ id: 'project-1', slug: 'tulips', masterLanguage: 'en' }) },
      languageVersion: { findUnique: async () => ({ id: 'language-1', language: 'en', projectId: 'project-1' }) },
      voicePronunciation: {
        findMany: async () => lexicon.map((e) => ({ id: randomUUID(), kind: 'NAME', method: 'DEFAULT', pronunciation: null, source: 'EDITOR', hint: null, updatedBy: null, ...e })),
        createMany: async () => void written.push('voicePronunciation'),
      },
    };
    const providers = { voice, storage: { info: { kind: 'STORAGE', name: 's3', mock: false, rates: [] } } } as unknown as ProviderSet;
    const service = new VoiceService({ db: db as never, projects: {} as ProjectService, providers, config: { confirmCharacters: 3_000, maxCharacters: 40_000 } });
    return { service, lookups, written };
  }
  const FULL = { scope: { kind: 'FULL' as const } };
  // An account that says outright it stops at its limit: its count is firm (creditsUnsure, KI-913).
  const paid = { tier: 'creator', status: 'active', can_extend_character_limit: false };

  it('the Free plan blocks the plan with the sentence the owner reads, from one free lookup', async () => {
    const s = studio({ tier: 'free', status: 'free', character_count: 10_000, character_limit: 10_000 });
    const plan = await s.service.plan('tulips', FULL, 'autopilot');
    expect(plan.blocked).toBe('The voice account is on the Free plan, which cannot be used for a published video. Upgrade the plan, then start the narration.');
    expect(s.lookups).toEqual(['/v1/user/subscription']);
    expect(s.written).toEqual([]);
  });

  it('credits that are certainly too few block it with both numbers; each plan asks the account once', async () => {
    const short = studio({ ...paid, character_count: 99_990, character_limit: 100_000 });
    const plan = await short.service.plan('tulips', FULL, 'autopilot');
    const needed = Math.ceil(plan.estimate.characters * 1.25);
    expect(plan.estimate.characters).toBeGreaterThan(100);
    expect(plan.blocked).toBe(`The voice account has 10 credits left; this narration needs about ${needed}. Add credits, then start the narration.`);
    expect(plan.estimate.costNote).not.toMatch(/voice account/);
    expect(short.lookups).toHaveLength(1);
    // The least it could take (a fifth of a credit a character) is not a block.
    const floor = Math.ceil(plan.estimate.characters * 0.2);
    expect((await studio({ ...paid, character_count: 100_000 - floor + 1, character_limit: 100_000 }).service.plan('tulips', FULL, 'autopilot')).blocked).toMatch(/^The voice account has /);
    expect((await studio({ ...paid, character_count: 100_000 - floor, character_limit: 100_000 }).service.plan('tulips', FULL, 'autopilot')).blocked).toBeNull();
  });

  it('credits that may not last block nothing: the plan says so where its cost is said, with what happens and what to do; enough say nothing', async () => {
    const tight = studio({ ...paid, character_count: 99_900, character_limit: 100_000, next_character_count_reset_unix: Math.floor(Date.now() / 1000) + 24 * 60 * 60 });
    const plan = await tight.service.plan('tulips', FULL, 'autopilot');
    const needed = Math.ceil(plan.estimate.characters * 1.25);
    expect(plan.blocked).toBeNull();
    expect(plan.estimate.costNote).toMatch(
      new RegExp(`^The voice account may run out of credits during this narration: 100 left, about ${needed} needed\\. If it does, what was made is kept and Retry finishes it after you add credits\\. They refill on \\w+day, \\d{1,2} \\w+\\. ${plan.estimate.characters} characters `),
    );
    expect(tight.lookups).toHaveLength(1);
    // Exactly what it is likely to need: no warning, the cost note as it is without an account.
    const enough = studio({ ...paid, character_count: 100_000 - needed, character_limit: 100_000 });
    const fine = await enough.service.plan('tulips', FULL, 'autopilot');
    expect(fine.blocked).toBeNull();
    expect(fine.estimate.costNote).toMatch(new RegExp(`^${plan.estimate.characters} characters `));
    await enough.service.plan('tulips', FULL, 'autopilot');
    expect(enough.lookups).toHaveLength(2);
  });

  it('an account that cannot be read blocks nothing (the job is the second check), and never fails the plan', async () => {
    const down = studio(new Error('socket hang up'));
    expect((await down.service.plan('tulips', FULL, 'autopilot')).blocked).toBeNull();
    const bare = studio(paid);
    expect((await bare.service.plan('tulips', FULL, 'autopilot')).blocked).toBeNull();
  });

  it('a plan something else blocks keeps that reason, and the account is not asked', async () => {
    const s = studio({ tier: 'free', status: 'free' }, [{ term: 'bulb', status: 'PENDING' }]);
    const plan = await s.service.plan('tulips', FULL, 'autopilot');
    // The words the Autopilot's pronunciation pass looks for.
    expect(plan.blocked).toBe('Decide the pronunciation list before generating the whole narration: bulb');
    expect(s.lookups).toEqual([]);
  });

  it('marks its two reasons as the account’s, so a caller can tell them from any other and ask again later', async () => {
    const free = await studio({ tier: 'free', status: 'free' }).service.plan('tulips', FULL, 'autopilot');
    const short = await studio({ ...paid, character_count: 100_000, character_limit: 100_000 }).service.plan('tulips', FULL, 'autopilot');
    expect([free.blocked, short.blocked].map((b) => ACCOUNT_BLOCK.test(b!))).toEqual([true, true]);
    expect(ACCOUNT_BLOCK.test('Decide the pronunciation list before generating the whole narration: bulb')).toBe(false);
    expect(ACCOUNT_BLOCK.test('Real narration needs durable storage: set STORAGE_PROVIDER=s3')).toBe(false);
  });
});
