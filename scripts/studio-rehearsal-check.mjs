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

  const brief = { requestId: randomUUID(), kind: 'SAMPLE', brief: 'Why do leaves change colour in autumn?', standard: true };
  const quote = await client(root, brief);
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
  const after = await status();
  assert.equal(after.audit.issueCount, 0);
  assert.equal(after.audit.checkedOrders, 1);
  assert.equal(after.capacity.activeOrders, 0);
  assert.equal(after.capacity.committedCents, 0);
  assert.equal(after.capacity.freeCents, before.capacity.freeCents - after.capacity.usedCents);
  assert.equal(after.slots.used, 0);
  const reopened = await owner(root + '/intake', { closed: false, version: closed.version });
  assert.equal(reopened.closed, false);
  console.log('One brief, clean billing checks and unused budget released.');
  console.log('Passed quote, reservation, production, QA, approval and repeat download. The test charge settled once.');
}
