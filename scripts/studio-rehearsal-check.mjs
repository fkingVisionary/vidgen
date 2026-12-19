import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

/** Run the public buyer workflow in the disposable studio. All amounts are test USD. */
export async function checkDelivery(client, owner, signal, visitor) {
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
  await assert.rejects(client(path + '/accept', { quoteVersion: quote.quoteVersion }), /HTTP 409/);
  const accepted = await client(path + '/accept', { quoteVersion: quote.quoteVersion, rights: true });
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
  const series = root + '/series';
  const { today, priceCents } = await client(series);
  assert.equal(priceCents, 3200);
  const created = await client(series, { version: 0, profile: {
    name: 'Science club', niche: 'Botany', series: 'Outdoors', continuity: 'Follow the same guide.',
    cadence: 'weekly', firstDate: today, monthlyCents: 6400, shortsPerEpisode: 0, kit,
  } });
  const channel = created.channels[0];
  const nextWeek = new Date(Date.parse(today) + 7 * 86_400_000).toISOString().slice(0, 10);
  const dates = { version: channel.version, priceCents, rights: true, items: [
    { date: today, topic: 'How does a seed know when to sprout?' },
    { date: nextWeek, topic: 'Where do plants store energy?' },
  ] };
  const approve = series + '/' + channel.id + '/approve';
  const scheduled = await client(approve, dates);
  assert.deepEqual(scheduled.channels[0].slots.map(row => row.state), ['QUOTED', 'PLANNED']);
  await assert.rejects(client(approve, dates), /HTTP 409/);
  const future = await client(root + '/' + scheduled.channels[0].slots[0].orderId);
  assert.equal(future.totalCents, priceCents - quote.totalCents);
  assert.equal((await client('/api/billing')).accounts[0].reservedCents, 0);
  const cases = path + '/cases';
  await client(cases, { category: 'RIGHTS', message: 'Confirm use of the test illustration.', previousId: null });
  const { id: caseId } = (await client(cases)).cases[0];
  await owner(root + '/protection/' + future.memberId + '/resolve', { caseId, resolution: 'Confirmed for this rehearsal.' });
  assert.ok((await client(cases)).cases[0].resolvedAt);
  assert.equal((await client('/api/billing')).accounts[0].availableCents, 3200);
  console.log('Verified scheduled quotes, a duplicate approval, sample credit and support without further charges.');
  // Exercise the public entry separately from the invited buyer. Only this
  // local runner can create a new rehearsal account through its own origin.
  const market = '/api/showcase';
  const terms = await visitor(market);
  assert.ok(terms.open && terms.mode === 'open');
  const { token } = await visitor(market + '/visit', { campaign: 'rehearsal', source: 'organic', referral: 'demo', segment: 'channels' });
  const config = { name: 'Line One', niche: 'Railways', topic: 'The last station', episodes: 2, look: 'paper', voice: 'warm' };
  await visitor(market + '/plan', { token, config });
  const joined = await visitor(market + '/join', { token, displayName: 'Test subscriber', contact: false,
    email: 'subscriber@example.test', password: randomUUID() });
  assert.equal(joined.status, 'joined');
  assert.equal((await visitor('/api/studio/session')).user.role, 'CLIENT');
  assert.deepEqual((await visitor('/api/billing/onboarding')).config, config);
  const plans = '/api/billing/plans';
  const initialPlans = await visitor(plans);
  assert.equal(initialPlans.availableCents, 0);
  const creator = initialPlans.offers.find(option => option.tier === 'creator');
  assert.equal(creator.availability, 'open');
  assert.equal(initialPlans.offers.find(option => option.tier === 'studio').availability, 'full');
  const start = { version: 0, action: 'start', requestId: randomUUID(), tier: 'creator', amountCents: creator.priceCents };
  const subscription = await visitor(plans, start);
  assert.equal(subscription.status, 'active');
  assert.equal((await visitor(plans, start)).availableCents, creator.priceCents);
  assert.equal((await visitor(root)).orders.length, 0);
  const growth = await owner('/api/billing/growth');
  assert.equal(growth.recurring.mrrCents, creator.priceCents);
  assert.equal(growth.funnel.revenueCents, 1800);
  assert.equal(growth.drafts.length, 0);
  assert.ok(growth.attribution.some(row => row.dimension === 'campaign' && row.label === 'rehearsal' && row.subscriptions === 1));
  const ending = await visitor(plans, { action: 'cancel', requestId: randomUUID(), version: subscription.version });
  assert.equal(ending.status, 'ending');
  assert.equal((await owner('/api/billing/growth')).recurring.mrrCents, 0);
  console.log('Verified referral attribution, registration, membership replay, capacity and cancellation.');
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
