// Invoked only by studio-rehearsal.mjs, in a second throwaway cluster.
// Never boot the application, Director, queue, provider registry or worker here.
import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { parseStudioEnginePlan, studioPitch } from '@docengine/core';
import { createDatabase } from '@docengine/database';
import { ProjectService } from '@docengine/pipeline';
import { nativeFilmProject } from './order-native.ts';
import { createRehearsalChannel } from './studio-plan-sandbox.ts';

async function check() {
  const url = process.env.DATABASE_URL ?? '';
  assert(/^postgresql:\/\/postgres:[0-9a-f]{48}@127\.0\.0\.1:\d+\/postgres$/.test(url));
  const expected = realpathSync(join(process.env.HOME!, 'engine', 'pg'));
  const plan = parseStudioEnginePlan(JSON.parse(readFileSync(0, 'utf8')));
  const db = createDatabase({ connectionString: url });
  try {
    const [cluster] = await db.$queryRaw<{ location: string }[]>`SELECT current_setting('data_directory') AS location`;
    assert.equal(realpathSync(cluster!.location), expected);
    assert.equal(await db.studioBinding.count(), 0);
    assert.equal(await db.channel.count(), 0);
    assert.equal(await db.project.count(), 0);
    if (plan.structure === 'single') {
      const film = await new ProjectService({ db }).createProject(nativeFilmProject(plan), 'sandbox');
      assert.equal(film.status, 'IDEA');
      assert.equal(film.kind, 'FILM');
      assert.equal(film.targetMinutesMin, plan.minutes);
      assert.equal(film.targetMinutesMax, plan.minutes);
    } else {
      const { channel, service } = await createRehearsalChannel(db);
      const request = studioPitch(plan, 500);
      const pitch = await service.pitch(channel.channelId, 'sandbox', request);
      assert.equal(pitch.status, 'PITCHING');
      assert.equal(pitch.channelGuideId, channel.guideId);
      assert.equal(pitch.storiesTarget, plan.parts.length);
      assert.deepEqual(pitch.named, request.named);
      assert.deepEqual(pitch.runtimeMinutes, request.runtimeMinutes);
      assert.equal(pitch.episodeCapUsd, 5);
      assert.equal(pitch.storyCapUsd, 1);
    }
    assert.equal(await db.job.count(), 0);
    assert.equal(await db.providerCall.count(), 0);
    return plan.structure === 'single' ? 'FILM' : 'ANTHOLOGY';
  } finally {
    await db.$disconnect();
  }
}

check().then(result => process.stdout.write(result)).catch(() => { process.exitCode = 1; });
