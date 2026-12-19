import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

/** Run the public buyer workflow in the disposable studio. All amounts are test USD. */
export async function checkDelivery(client, owner, signal) {
  const root = '/api/billing/orders';
  const status = () => owner(root + '/health');
  const before = await status();
  assert.equal(before.intake.closed, false);
  assert.equal(before.slots.used, 0);
  assert.equal(before.audit.issueCount, 0);
  assert.equal(before.audit.checkedAccounts, 1);
  assert.equal(before.capacity.freeCents, 2000);
  await assert.rejects(client(root + '/health'), /HTTP 403/);
  await assert.rejects(client(root + '/schedule'), /HTTP 403/);
  assert.equal((await owner(root + '/schedule')).queueCount, 0);

  const initial = await client(root + '/memory');
  const saved = await client(root + '/memory', { version: initial.version,
    profile: { structure: 'explainer', pace: 'brisk', characters: 'A botanist', visuals: '', narration: '', avoid: [] } });
  const kit = { name: 'Seasonal science', audience: 'Gardeners', tone: 'Curious', look: 'paper', voice: 'warm', color: '#227755' };
  const brief = { requestId: randomUUID(), kind: 'SAMPLE', brief: 'Why do leaves change colour in autumn?', standard: true,
    creative: { kit, script: '', direction: saved.profile } };
  const quote = await client(root, brief);
  assert.equal(quote.creative.direction.characters, 'A botanist');
  assert.equal((await client(root, brief)).id, quote.id);
  assert.equal(quote.status, 'QUOTED');
  assert.equal(quote.totalCents, 1800);
  const path = root + '/' + quote.id;
  const accepted = await client(path + '/accept', { quoteVersion: quote.quoteVersion });
  assert.equal(accepted.status, 'RESERVED');
  assert.equal((await client('/api/billing')).accounts[0].reservedCents, 1800);
  const active = await status();
  assert.equal(active.slots.used, 1);
  assert.equal(active.audit.issueCount, 0);
  assert.equal(active.audit.checkedOrders, 1);
  assert.equal(active.capacity.activeOrders, 1);
  assert.ok(active.capacity.committedCents > 0);
  assert.ok(active.capacity.freeCents < before.capacity.freeCents);
  const closed = await owner(root + '/intake', { closed: true, version: active.intake.version });
  assert.equal(closed.closed, true);
  await assert.rejects(client(root, { ...brief, requestId: randomUUID() }), /HTTP 409/);
  console.log('Sandbox funds reserved and intake closed. Waiting for the accepted order to clear the worker and media checks…');
  let review = accepted;
  const end = Date.now() + 120_000;
  while (review.status !== 'IN_REVIEW') {
    assert.ok(Date.now() < end, 'Sample preview timed out.');
    assert.notEqual(review.production?.state, 'HELD', 'Local production stopped. Check FFmpeg codecs and resources.');
    await sleep(750, undefined, { signal });
    review = await client(path);
  }
  assert.equal(review.production.mode, 'rehearsal');
  assert.equal(review.downloadUrl, null);
  const preview = await client(review.previewUrl, undefined, true);
  assert.equal(preview.subarray(4, 8).toString(), 'ftyp');
  assert.equal((await owner(path)).production.spentCents, 40);
  for (let attempt = 0; attempt < 2; attempt++) {
    const order = await client(path + '/approve', { version: review.previewVersion });
    assert.equal(order.status, 'DELIVERED');
    const video = await client(order.downloadUrl, undefined, true);
    assert.ok(video.equals(preview), 'Delivery must match the approved preview.');
  }
  const [account] = (await client('/api/billing')).accounts;
  assert.equal(account.availableCents, 3200);
  assert.equal(account.reservedCents, 0);
  const rated = await client(path + '/experience', {
    version: saved.version, remember: true, feedback: { score: 5, note: '', dislikes: ['Fast zooms'] },
  });
  assert.deepEqual(rated.profile.avoid, ['Fast zooms']);
  assert.deepEqual((await client(path)).creative.direction.avoid, []);
  const updates = await client(root + '/updates');
  assert.ok(updates.unread > 0);
  await client(root + '/updates/seen', { through: updates.asOf });
  assert.equal((await client(root + '/updates')).unread, 0);
  const report = await owner(root + '/daily');
  assert.equal(report.days.reduce((sum, day) => sum + day.revenueCents, 0), 1800);
  assert.equal(report.days.reduce((sum, day) => sum + day.delivered, 0), 1);
  const after = await status();
  assert.equal(after.audit.issueCount, 0);
  assert.equal(after.audit.checkedOrders, 1);
  assert.equal(after.capacity.activeOrders, 0);
  assert.equal(after.capacity.committedCents, 0);
  assert.equal(after.capacity.freeCents, before.capacity.freeCents - after.capacity.usedCents);
  assert.equal(after.slots.used, 0);
  const reopened = await owner(root + '/intake', { closed: false, version: closed.version });
  assert.equal(reopened.closed, false);
  const { activeId } = await owner(root + '/safety/stop', {});
  assert.ok(activeId);
  await assert.rejects(owner(root + '/automation-pause', { paused: false, intakeVersion: reopened.version }), /HTTP 409/);
  await owner(root + '/safety/review', { activeId, reviewed: true });
  const reviewed = await status();
  assert.equal(reviewed.paused, true);
  assert.equal(reviewed.intake.closed, true);
  console.log('Verified creative preferences, delivery updates, daily totals and emergency stop.');
  console.log('One brief, clean billing checks and unused budget released.');
  console.log('Passed quote, reservation, production, QA, approval and repeat download. The test charge settled once.');
}
