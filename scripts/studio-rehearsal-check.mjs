import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const market = '/api/showcase';
const plans = '/api/billing/plans';
const prospects = '/api/billing/prospects';
const topic = 'Why do leaves change colour in autumn?';

async function enrol(visitor, owner, beta, config, email, displayName) {
  const terms = await visitor(market);
  assert.ok(terms.open);
  assert.equal(terms.mode, beta ? 'beta' : 'open');
  const password = randomUUID();
  async function apply() {
    const { token } = await visitor(market + '/visit', {
      campaign: 'rehearsal', source: 'organic', referral: 'demo', segment: 'channels',
    });
    await visitor(market + '/plan', { token, config });
    return visitor(market + '/join', { token, displayName, contact: false, email, ...(!beta && { password }) });
  }
  if (beta) {
    // Separate visits from one applicant must not create two leads or grant access.
    for (let i = 0; i < 2; i++) assert.equal((await apply()).status, 'waitlisted');
    assert.equal((await visitor('/api/studio/session')).user, null);
    await assert.rejects(visitor('/api/billing/orders'), /HTTP 401/);
    const { leads, contacts } = await owner(prospects);
    assert.equal(contacts.length, 0);
    assert.equal(leads.length, 1);
    assert.equal(leads[0].email, email);
    assert.equal(leads[0].status, 'waitlisted');
    const invite = prospects + '/' + leads[0].id + '/invite';
    const accept = token => visitor('/api/studio/accept', { name: displayName, password, token });
    const first = await owner(invite, {});
    await assert.rejects(owner(invite, {}), /HTTP 409/);
    const replacement = await owner(invite, { expectedInviteId: first.inviteId });
    await assert.rejects(accept(first.token), /HTTP 409/);
    assert.equal((await visitor('/api/studio/session')).user, null);
    const accepted = await accept(replacement.token);
    assert.equal(accepted.restoreSample, true);
    assert.equal(accepted.user.role, 'CLIENT');
    await assert.rejects(accept(replacement.token), /HTTP 409/);
    assert.equal((await owner(prospects)).leads.length, 0);
    await assert.rejects(visitor(prospects), /HTTP 403/);
  } else {
    assert.equal((await apply()).status, 'joined');
  }
  const { user } = await visitor('/api/studio/session');
  assert.equal(user.role, 'CLIENT');
  assert.equal(user.email, email);
  const saved = await visitor('/api/billing/onboarding');
  assert.deepEqual(saved.config, config);
  assert.equal(saved.contact, false);
  assert.equal((await visitor(plans)).availableCents, 0);
  assert.equal((await visitor('/api/billing/orders')).orders.length, 0);
}

async function fundQuote(client, quote, path) {
  const { shortfalls } = await client(plans);
  assert.equal(shortfalls.length, 1);
  const { orderId, quoteVersion, amountCents } = shortfalls[0];
  assert.equal(orderId, quote.id);
  assert.equal(quoteVersion, quote.quoteVersion);
  assert.equal(amountCents, quote.totalCents);
  const funding = { action: 'topup', requestId: randomUUID(), version: 0, orderId, quoteVersion, amountCents };
  await assert.rejects(client(plans, { ...funding, requestId: randomUUID(), amountCents: amountCents + 1 }), /HTTP 409/);
  await assert.rejects(client(plans, { ...funding, requestId: randomUUID(), quoteVersion: quoteVersion + 1 }), /HTTP 409/);
  await Promise.all([client(plans, funding), client(plans, funding)]);
  const funded = await client(plans);
  assert.equal(funded.availableCents, amountCents);
  assert.equal(funded.shortfalls.length, 0);
  assert.equal((await client('/api/billing')).accounts[0].reservedCents, 0);
  assert.equal((await client(path)).status, 'QUOTED');
  console.log('Verified exact beta funding, stale quote rejection and concurrent retries without starting production.');
}

/** Run the public buyer workflow in the disposable studio. All amounts are test USD. */
export async function checkDelivery(client, owner, signal, visitor, beta = false) {
  const root = '/api/billing/orders';
  if (beta) {
    await enrol(client, owner, true, { name: 'Seasonal science', niche: 'Gardeners', topic, episodes: 2,
      look: 'paper', voice: 'warm' }, 'buyer@example.test', 'Pilot buyer');
    console.log('Verified private beta approval, invitation replacement, one-time acceptance and an empty wallet.');
  }
  const remainingCents = beta ? 0 : 3200;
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
  const brief = { requestId: randomUUID(), kind: 'SAMPLE', brief: topic, standard: true,
    creative: { kit, script: '', direction: saved.profile } };
  const quote = await client(root, brief);
  assert.equal(quote.creative.direction.characters, 'A botanist');
  assert.equal((await client(root, brief)).id, quote.id);
  assert.equal(quote.status, 'QUOTED');
  assert.equal(quote.totalCents, 1800);
  const path = root + '/' + quote.id;
  if (beta) await fundQuote(client, quote, path);
  await assert.rejects(client(path + '/accept', { quoteVersion: quote.quoteVersion }), /HTTP 409/);
  const accepted = await client(path + '/accept', { quoteVersion: quote.quoteVersion, rights: true });
  assert.equal(accepted.status, 'RESERVED');
  assert.equal((await client('/api/billing')).accounts[0].reservedCents, 1800);
  const held = await client(plans);
  assert.equal(held.reservedCents, 1800);
  assert.equal(held.availableCents, remainingCents);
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
  async function waitForCut(version) {
    const end = Date.now() + 120_000;
    for (;;) {
      const cut = await client(path);
      assert.notEqual(cut.production?.state, 'HELD', 'Local production stopped. Check FFmpeg codecs and resources.');
      if (cut.status === 'IN_REVIEW') {
        assert.equal(cut.previewVersion, version);
        assert.equal(cut.production.mode, 'rehearsal');
        assert.equal(cut.downloadUrl, null);
        await assert.rejects(visitor(cut.previewUrl, undefined, true), /HTTP 401/);
        const video = await client(cut.previewUrl, undefined, true);
        assert.equal(video.subarray(4, 8).toString(), 'ftyp');
        assert.equal((await owner(path)).production.spentCents, 40 * version);
        return { cut, video };
      }
      assert.ok(Date.now() < end, 'Sample preview timed out.');
      await sleep(750, undefined, { signal });
    }
  }
  const first = await waitForCut(1);
  const revision = { requestId: randomUUID(), version: 1, notes: 'Explain the colour change.',
    sceneEdits: [{ second: 5, note: 'Show the leaf in close-up.' }] };
  const revise = data => client(path + '/revise', data);
  for (const result of await Promise.all([revise(revision), revise(revision)])) {
    assert.equal(result.revisionsUsed, 1);
    assert.equal(result.totalCents, 1800);
  }
  await assert.rejects(revise({ ...revision, notes: 'Different change' }), /HTTP 409/);
  await assert.rejects(client(first.cut.previewUrl, undefined, true), /HTTP 404/);
  const { cut: review, video: preview } = await waitForCut(2);
  assert.ok(!preview.equals(first.video));
  assert.deepEqual(review.sceneEdits, revision.sceneEdits);
  assert.equal((await revise(revision)).previewVersion, 2);
  await assert.rejects(client(path + '/approve', { version: 1 }), /HTTP 409/);
  await assert.rejects(revise({ ...revision, requestId: randomUUID(), version: 2 }), /HTTP 409/);
  assert.equal((await client('/api/billing')).accounts[0].reservedCents, 1800);
  assert.equal((await status()).slots.used, 1);
  console.log('Verified one timecoded revision, duplicate retries, retired preview and unchanged reservation.');
  for (let attempt = 0; attempt < 2; attempt++) {
    const order = await client(path + '/approve', { version: review.previewVersion });
    assert.equal(order.status, 'DELIVERED');
    const video = await client(order.downloadUrl, undefined, true);
    assert.ok(video.equals(preview), 'Delivery must match the approved preview.');
  }
  const [account] = (await client('/api/billing')).accounts;
  assert.equal(account.availableCents, remainingCents);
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
  assert.equal((await client('/api/billing')).accounts[0].availableCents, remainingCents);
  console.log('Verified scheduled quotes, a duplicate approval, sample credit and support without further charges.');
  // A second signed-in client must never receive the first buyer's files.
  const config = { name: 'Line One', niche: 'Railways', topic: 'The last station', episodes: 2, look: 'paper', voice: 'warm' };
  await enrol(visitor, owner, beta, config, 'subscriber@example.test', 'Test subscriber');
  await assert.rejects(visitor(path), /HTTP 404/);
  await assert.rejects(visitor(review.previewUrl, undefined, true), /HTTP 404/);
  await assert.rejects(visitor((await client(path)).downloadUrl, undefined, true), /HTTP 404/);
  console.log('Verified client isolation for order details, preview and final download.');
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
  assert.equal(growth.capacity.budget.limitCents, 2000);
  assert.equal(growth.capacity.budget.usedCents, 80);
  assert.equal(growth.capacity.budget.committedCents, 0);
  assert.equal(growth.capacity.budget.freeCents, 1920);
  assert.equal(growth.capacity.committed, creator.slots);
  assert.equal(Object.values(growth.prevented30d).reduce((sum, count) => sum + count, 0), 0);
  assert.equal((await client(plans)).reservedCents, 0);
  await assert.rejects(visitor('/api/billing/growth'), /HTTP 403/);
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
