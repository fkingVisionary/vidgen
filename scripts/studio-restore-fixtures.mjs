// Two invented buyers in a private sandbox. No provider, worker or renderer is started.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const brands = ['coast', 'orchard'];
const hash = data => createHash('sha256').update(data).digest('hex');

// A file-by-file manifest from the stopped source detects changes during either copy.
export function manifest(root, relative = '') {
  const result = [];
  for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
    const file = join(relative, entry.name);
    if (entry.isDirectory()) {
      result.push('directory ' + file, ...manifest(root, file));
    } else {
      assert.ok(entry.isFile(), 'Unexpected link or special file in the isolated cluster.');
      result.push(hash(readFileSync(join(root, file))) + ' ' + file);
    }
  }
  return result.sort();
}

export async function seedStudio(db, media) {
  mkdirSync(media, { mode: 0o700 });
  const incident = randomUUID(), owner = randomUUID();
  await db.query(`INSERT INTO studio_members (id, email, name, role, password_hash)
    VALUES ($1, 'owner@example.test', 'Recovery owner', 'OWNER', 'no-login')`, [owner]);
  await db.query(`INSERT INTO studio_deadlines (id, title, due_at, minutes, created_by)
    VALUES ($1, 'Planning fixture', now() + interval '1 day', 30, $2)`, [randomUUID(), owner]);
  await db.query('INSERT INTO studio_advisory_reviews (key, reviewed_by) VALUES ($1, $2)', [hash(incident), owner]);
  await db.query("INSERT INTO studio_safety_events (id, reason, actor_id) VALUES ($1, 'EMERGENCY', $2)", [incident, owner]);
  await db.query(`INSERT INTO studio_binding (workspace_id, kind, accounts, billing_mode, fulfillment_mode,
    production_paused, intake_closed, safety_stop_id) VALUES ($1, 'customer', true, 'sandbox', 'rehearsal', true, true, $2)`,
  ['drill-' + randomUUID(), incident]);

  for (const brand of brands) {
    const done = brand === 'orchard';
    const member = randomUUID(), channel = randomUUID(), project = randomUUID(), job = randomUUID();
    const order = randomUUID(), run = randomUUID(), lot = randomUUID(), asset = randomUUID();
    const key = brand + '.bin';
    const bytes = Buffer.from('Synthetic restore fixture ' + brand + ' ' + randomUUID());
    writeFileSync(join(media, key), bytes, { flag: 'wx', mode: 0o600 });

    await db.query(`INSERT INTO studio_members (id, email, name, role, password_hash)
      VALUES ($1, $2, $3, 'CLIENT', 'no-login')`, [member, brand + '@example.test', brand]);
    await db.query('INSERT INTO studio_campaigns (id, cost_cents, updated_at) VALUES ($1, 1400, now())', [brand]);
    await db.query(`INSERT INTO studio_prospects (id, member_id, token_hash, source, campaign, referral, segment, config,
      email, contact, status, configured_at, joined_at, updated_at)
      VALUES ($1, $2, $3, 'organic', $4, '', 'channels', $5, $6, $7, 'joined', now(), now(), now())`,
    [randomUUID(), member, hash(Buffer.from(randomUUID())), brand, { name: brand, niche: 'History', topic: 'First film',
      look: 'paper', voice: 'warm', episodes: 2 }, brand + '@example.test', done]);
    await db.query(`INSERT INTO studio_plans (member_id, tier, status, price_cents, slots, updated_at)
      VALUES ($1, 'creator', 'waitlist', 3600, 2, now())`, [member]);
    await db.query(`INSERT INTO studio_plan_events (id, member_id, digest, action, tier)
      VALUES ($1, $2, 'recovery-fixture', 'waitlist', 'creator')`, [randomUUID(), member]);
    await db.query('INSERT INTO channels (id, slug, name, updated_at) VALUES ($1, $2, $2, now())', [channel, brand]);
    await db.query(`INSERT INTO projects (id, channel_id, slug, title, topic, updated_at)
      VALUES ($1, $2, $3, $3, 'Recovery fixture', now())`, [project, channel, brand]);
    await db.query(`INSERT INTO jobs (id, project_id, type, status, phase_seq, attempts, locked_at, locked_by,
      checkpoint, is_mock, updated_at) VALUES ($1, $2, 'ANIMATION_RENDER', $3, 0, 1, $4, $5, $6, true, now())`,
    [job, project, done ? 'SUCCEEDED' : 'RUNNING', done ? null : new Date(), done ? null : 'mock-worker', { assets: 57, brand }]);
    await db.query(`INSERT INTO media_assets (id, project_id, kind, storage_key, mime_type, size_bytes, checksum_sha256, is_mock)
      VALUES ($1, $2, 'RENDER', $3, 'application/octet-stream', $4, $5, true)`, [asset, project, key, bytes.length, hash(bytes)]);
    await db.query(`INSERT INTO provider_calls (id, project_id, job_id, kind, provider, operation, provider_request_id,
      status, is_mock, estimated_cost_usd, actual_cost_usd, completed_at)
      VALUES ($1, $2, $3, 'IMAGE', 'fixture', 'illustrate', $4, $5, true, 0.50, $6, $7)`,
    [randomUUID(), project, job, 'mock-' + brand, done ? 'SUCCEEDED' : 'PENDING', done ? '0.40' : null, done ? new Date() : null]);
    await db.query(`INSERT INTO billing_orders (id, member_id, kind, brief, target_seconds, style, status, quote_version,
      price_cents, accepted_at, started_at, delivered_at, preview_version, approved_version, fulfillment_mode, updated_at)
      VALUES ($1, $2, 'EPISODE', $3, 120, 'Paper', $4, 1, 1800, now(), now(), $5, $6, $6, 'rehearsal', now())`,
    [order, member, brand, done ? 'DELIVERED' : 'IN_PROGRESS', done ? new Date() : null, done ? 1 : null]);
    const profile = {
      name: brand, niche: 'Science', series: 'Weekends', continuity: '', cadence: 'weekly',
      firstDate: '2026-12-19', monthlyCents: 30000, shortsPerEpisode: 2,
      kit: { name: brand, look: 'paper', voice: 'warm', tone: 'Curious', audience: 'Explorers', color: '#123456' },
    };
    const series = randomUUID();
    await db.query('INSERT INTO studio_series (id, member_id, profile) VALUES ($1, $2, $3)', [series, member, profile]);
    await db.query(`INSERT INTO studio_series_slots (id, series_id, sequence, date, topic, snapshot, state, order_id,
      estimate_cents, due_date, rights_version, updated_at)
      VALUES ($1, $2, 1, '2026-12-19', $3, $4, 'QUOTED', $5, 1800, '2026-12-23', 1, now())`,
    [randomUUID(), series, brand, profile, order]);
    if (!done) await db.query(`INSERT INTO studio_cases (id, member_id, order_id, category, message, actor_id)
      VALUES ($1, $2, $3, 'RIGHTS', 'Fixture awaiting review', $2)`, [randomUUID(), member, order]);
    await db.query(`INSERT INTO order_productions (id, order_id, version, mode, state, channel_slug, cap_cents, project_id,
      job_id, asset_id, lease, lease_until, updated_at) VALUES ($1, $2, 1, 'rehearsal', $3, $4, 900, $5, $6, $7, $8, $9, now())`,
    [run, order, done ? 'DELIVERED' : 'RUNNING', brand, project, job, done ? asset : null,
      done ? null : randomUUID(), done ? null : new Date(Date.now() + 120_000)]);
    await db.query(`INSERT INTO order_spend (id, production_id, operation_key, service, operation, model, maximum_micros,
      spent_micros, basis, settled_at) VALUES ($1, $2, 'mock-request', 'local', 'rehearsal', 'test', 500000, $3, $4, $5)`,
    [randomUUID(), run, done ? 400000 : null, done ? 'SIMULATED' : null, done ? new Date() : null]);
    await db.query(`INSERT INTO billing_lots (id, member_id, payment_id, amount_cents) VALUES ($1, $2, $3, 5000)`, [lot, member, brand]);
    await db.query(`INSERT INTO billing_reservations (order_id, member_id, amount_cents, status, closed_at)
      VALUES ($1, $2, 1800, $3, $4)`, [order, member, done ? 'SETTLED' : 'RESERVED', done ? new Date() : null]);
    await db.query('INSERT INTO billing_allocations (order_id, lot_id, amount_cents) VALUES ($1, $2, 1800)', [order, lot]);
    const payment = randomUUID();
    await db.query(`INSERT INTO billing_receipts (id, member_id, operation_key, kind, amount_cents, lot_id)
      VALUES ($1, $2, $3, 'TOP_UP', 5000, $4)`, [payment, member, 'payment:' + brand, lot]);
    await db.query('INSERT INTO billing_events (event_id, receipt_id) VALUES ($1, $2)', ['payment-' + brand, payment]);
    await db.query(`INSERT INTO billing_receipts (id, member_id, operation_key, kind, amount_cents, order_id)
      VALUES ($1, $2, $3, 'RESERVE', 1800, $4)`, [randomUUID(), member, 'reserve:' + order, order]);
    if (done) {
      await db.query(`INSERT INTO billing_receipts (id, member_id, operation_key, kind, amount_cents, order_id)
        VALUES ($1, $2, $3, 'SETTLE', 1800, $4)`, [randomUUID(), member, 'close:' + order, order]);
      await db.query(`INSERT INTO billing_deliveries (id, order_id, version, kind, source_id, asset_id, checksum, size_bytes, snapshot)
        VALUES ($1, $2, 1, 'rehearsal', $3, $4, $5, $6, '{}')`, [randomUUID(), order, run, asset, hash(bytes), bytes.length]);
    }
  }
}

/** Capture whole rows, including timestamps, high precision amounts, deduplication keys and opaque checkpoints. */
export async function snapshot(db, media) {
  const records = {};
  for (const table of ['studio_binding', 'studio_safety_events', 'studio_members', 'channels', 'projects', 'jobs', 'provider_calls',
    'studio_deadlines', 'studio_advisory_reviews', 'studio_campaigns', 'studio_prospects', 'studio_plans', 'studio_plan_events',
    'studio_series', 'studio_series_slots', 'studio_cases', 'media_assets', 'billing_orders', 'order_productions', 'order_spend',
    'billing_lots', 'billing_reservations', 'billing_allocations', 'billing_receipts', 'billing_events', 'billing_deliveries']) {
    const result = await db.query('SELECT to_jsonb(t)::text AS record FROM ' + table + ' t ORDER BY 1');
    assert.ok(result.rows.length, 'Missing fixture in ' + table);
    records[table] = hash(JSON.stringify(result.rows));
  }
  const assets = await db.query(`SELECT c.slug, m.storage_key, m.size_bytes, m.checksum_sha256
    FROM media_assets m JOIN projects p ON m.project_id = p.id JOIN channels c ON c.id = p.channel_id
    JOIN order_productions r ON r.project_id = p.id AND r.channel_slug = c.slug
    JOIN jobs j ON j.id = r.job_id AND j.project_id = p.id AND j.checkpoint->>'brand' = c.slug
    JOIN provider_calls pc ON pc.project_id = p.id AND pc.job_id = j.id AND pc.is_mock
    JOIN billing_orders o ON o.id = r.order_id JOIN studio_members s ON s.id = o.member_id AND s.name = c.slug
    JOIN studio_prospects v ON v.member_id = s.id AND v.config->>'name' = c.slug
    JOIN studio_campaigns campaign ON campaign.id = v.campaign AND campaign.id = c.slug
    JOIN studio_plans plan ON plan.member_id = s.id AND plan.status = 'waitlist'
    JOIN studio_plan_events e ON e.member_id = plan.member_id AND e.action = 'waitlist' AND e.tier = plan.tier
    JOIN billing_reservations h ON h.order_id = o.id::text AND h.member_id = s.id AND h.amount_cents = o.price_cents
    JOIN billing_allocations a ON a.order_id = h.order_id AND a.amount_cents = h.amount_cents
    JOIN billing_lots l ON l.id = a.lot_id AND l.member_id = s.id
    JOIN studio_series_slots slot ON slot.order_id = o.id
    JOIN studio_series series ON series.id = slot.series_id AND series.member_id = s.id AND series.profile->>'name' = c.slug
    ORDER BY c.slug`);
  assert.deepEqual(assets.rows.map(row => row.slug), brands);
  for (const row of assets.rows) {
    assert.equal(row.storage_key, row.slug + '.bin');
    const bytes = readFileSync(join(media, row.storage_key));
    assert.equal(bytes.length, Number(row.size_bytes));
    assert.equal(hash(bytes), row.checksum_sha256, 'Media checksum mismatch');
  }
  return records;
}
