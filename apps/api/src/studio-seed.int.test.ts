import { createChannel } from '@docengine/animation';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { studioStarter } from '../../web/src/studio-starter.ts';
import { parseEnv } from './env.ts';
import { seedStudio } from './seed.ts';

describe('workspace release seed', () => {
  const db = useTestDatabase();
  const test = { NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL };
  const owner = parseEnv(test);
  const customer = parseEnv({
    ...test,
    STUDIO_KIND: 'customer',
    STUDIO_ID: 'test-customer',
    STUDIO_AUTH: 'accounts',
    STUDIO_BOOTSTRAP_EMAIL: 'example@example.test',
    STUDIO_BOOTSTRAP_TOKEN: 'testCustomerBootstrapTokenForLocalTestOnly',
  });
  const brief = { name: 'Blueprint', slug: 'blueprint', audience: 'Curious engineers', subject: 'How cities work', colour: '#1E584E' };

  it('starts empty, accepts the first customer channel, and leaves it alone on subsequent releases', async () => {
    await seedStudio(db, customer);
    expect(await db.channel.count()).toBe(0);
    const first = await createChannel(db, studioStarter(brief), 'test-customer');
    await seedStudio(db, customer);
    expect(await db.studioInvite.count()).toBe(1);
    expect(await db.channel.findMany()).toMatchObject([{ id: first.channelId, slug: brief.slug, autonomyLevel: 'L0', voiceProfileFamilyId: null }]);
    expect(await db.channelStyleGuide.count()).toBe(1);
    expect(await db.project.count()).toBe(0);
    expect(await db.mediaAsset.count()).toBe(0);
    expect(await db.visualProfileFamily.count()).toBe(0);
    expect(await db.voiceProfileFamily.count()).toBe(0);
    expect(await db.providerCall.count()).toBe(0);
    expect(await db.job.count()).toBe(0);
  });

  it('refuses an owner release against a customer database before writing any owner data', async () => {
    await seedStudio(db, customer);
    await expect(seedStudio(db, owner)).rejects.toThrow(/different studio/);
    expect(await db.channel.count()).toBe(0);
    expect(await db.project.count()).toBe(0);
  });

  it('refuses to adopt an existing unbound channel in customer mode', async () => {
    await createChannel(db, studioStarter(brief), 'existing');
    await expect(seedStudio(db, customer)).rejects.toThrow(/empty database/);
    expect(await db.studioBinding.count()).toBe(0);
    expect(await db.studioInvite.count()).toBe(0);
  });

  it('keeps the default owner seed idempotent with mock storage', async () => {
    await seedStudio(db, owner);
    await seedStudio(db, owner);
    expect(await db.project.findMany({ include: { channel: true } })).toMatchObject([
      { title: 'Tulip Mania', channel: { name: 'History & Economics' } },
    ]);
    expect(await db.channel.count()).toBe(1);
    expect(await db.providerCall.count()).toBe(0);
  });
});
