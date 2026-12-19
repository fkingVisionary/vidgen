# Plan recurring series and test studio capacity

These tools run in a dedicated customer studio with individual accounts and test billing. Keep the personal studio, its editing work, workers, storage, accounts and generation budgets separate. A native order can spend real provider credits even when billing uses test funds. Use the [local rehearsal](STUDIO_REHEARSAL.md) to explore both roles with synthetic media.

## Set up a series

1. Open **Projects → Series planner** as a client. Set a channel name, subjects, a series title, continuity notes and a monthly USD ceiling. Each buyer can maintain eight profiles. Copy an existing brand kit or creative direction into a profile, then edit it independently.
2. Choose the first quote date and a cadence. Weekly and twice-weekly plans cover four weeks. The twice-weekly option suggests a second date three days after the first. Monthly plans use the next anniversary and adapt to shorter months. A Shorts count is for planning only.
3. Choose **Plan episodes**. The suggestions use the subjects and earlier topics in this profile. They are editable local prompts without a live trend feed. Change dates or topics, remove entries or add up to 12 in one approval. The studio rejects repeated days and normalised titles in the same channel. Skipped entries and cancelled orders release their dates and titles.
4. Check each month's estimated total, expected first-preview dates, available capacity and the rights declaration. A date means the day to prepare a quote in the studio timezone. Actual delivery timing starts on individual acceptance. The schedule can change while the buyer decides.
5. Approve the batch. Today's entry becomes a quote immediately. The elected customer scheduler checks future dates every minute, in groups of up to 20. The studio saves the profile and offer terms for each approved entry. New profile edits do not rewrite previous briefs. No calendar action takes payment, reserves money or launches a render.
6. Open each quote. Check the total, any eligible sample credit and the revision allowance. Confirm rights to all supplied material, then reserve credit for that order. The reservation still requires available funds, production capacity, a feasible deadline and the existing studio budget checks. Approval of the finished preview remains separate.
7. Use the calendar or episode list to find a quote, review a cut or retrieve approved assets. **Pause quotes** suspends future preparation. It leaves issued quotes and accepted work intact. **Skip episode** removes a pending or held date. A held entry can be retried once the problem clears. If the offer changed, skip that date and approve a new plan.

**Budget example.** At US$320 per episode, a US$1,000 channel budget can fit three full-price episodes in a month. Approval checks gross estimates against the month of each planned date. Acceptance checks the actual net amount against earlier non-cancelled acceptances for the same channel in that calendar month. Two quotes from different plans cannot race past that ceiling. The personal channel and standalone customer briefs are outside this per-profile ceiling. All commissioned generation still shares the [studio spending controls](STUDIO_OPERATIONS.md).

## Assign separate production guides

Profiles contain creative preferences. The studio controls which native production guide and narrator apply. In **Orders → Account review**, select a customer, open **Channel assignments** and check the immutable profile ID. This section lists only channel names, IDs, quote counts, pause status and assigned destinations.

- With `STUDIO_SERIES_CHANNELS` unset, series episodes use the existing `STUDIO_ORDER_CHANNEL`. Separate profiles still have independent budgets and creative snapshots.
- To route brands independently, configure `STUDIO_SERIES_CHANNELS` consistently on API and worker processes. Its value is a JSON object mapping studio profile IDs to existing channel slugs. For example, `{"11111111-1111-4111-8111-111111111111":"reef-documentaries"}`.
- Once a mapping is supplied, every native series requires its own entry. The assigned channel must be active, non-internal and L1 with a compatible single-film guide. A changed assignment cannot silently redirect an already queued production to a different channel. Keep the original mapping while draining existing work. A customer cannot choose a channel slug in a brief.
- The standard runtime, style, pricing and production prerequisites still apply. This does not create YouTube channels, authorise publishing, produce Shorts or switch on anthology rendering.

## Review activity and resolve requests

The **Account review** panel highlights five briefs in an hour, three cancellations in a week, three refunds in 30 days, any chargeback in 30 days, unresolved calls on held or cancelled work, calls outstanding beyond 15 minutes and open rights or dispute cases. These signals call for review. They do not automatically penalise an account.

The owner can record private notes or pause new work for one buyer. A pause blocks new briefs, calendar approval, scheduled quotes and new reservations. Existing production, support and downloads continue. The standard limits of 20 open briefs and 20 new requests a day also apply to scheduled quotes.

Use **Project support** to report a refund request, billing dispute or rights issue. A buyer may have one unresolved request per order and submit five requests per day. Resolving an issue posts a client-visible response and project update. It does not move money. Follow the wallet link to review the original credit and the [billing procedure](PREPAID_STUDIO.md). Private owner notes are excluded from the buyer's view and account export. Open client requests must be resolved before closure.

| Setting | Default | Effect |
| --- | --- | --- |
| `STUDIO_REQUIRE_RIGHTS` | false | Enable to enforce rights confirmation on older manual and rehearsal API clients. The web confirmation, calendar approval and native reservations always require it. |
| `STUDIO_RETENTION_DAYS` | 0 | Off until set to 30–3650 days. The customer scheduler scrubs text on up to 500 resolved cases and 500 skipped dates older than the limit each day. |

The retention task preserves financial evidence, open issues, approved delivery files and active work. Account closure removes the buyer's planning profiles, including snapshots, and redacts incident messages. Apply separate retention policies to production assets, external services and backups.

## Rehearse a month

Open **Orders → Business simulator** as the owner. Enter the starting customer count, acquisition and churn, subscription price, included videos, realistic generation cost, operating expenses, delivery cost, processing fees and delay to payout. Adjust workers, protected capacity, deadlines and failures. Compare estimated contribution, cash shortfall, break-even and work declined or left unfinished.

The calculator models a 30-day period in hours with deterministic fictional buyers. It recognises earned revenue on delivery, separates undelivered balances and models peak cash needed before payouts. Revisions use a quarter of the first-cut generation cost. The price shock and failure inputs are assumptions. Compare scenarios with the same inputs before changing one constraint. Use actual cost receipts and measured throughput to calibrate the model before drawing conclusions about pricing.

Run the following from the repository root after building.

| Command | Evidence |
| --- | --- |
| `pnpm studio:simulation` | Eight in-memory scenarios with 10, 50, 100 and 500 customers, at baseline and under stress. The printed monetary columns are US cents. |
| `pnpm studio:editor-check --demo` | A synthetic master goes through the [offline editor contract](STUDIO_EDITOR_CONTRACT.md) and media checks. |
| `pnpm studio:restore` | A [temporary database and media restore](STUDIO_RESTORE.md) verifies data and files without using a hosted backup. |
| `pnpm studio:rehearsal --check` | A local buyer and owner exercise the API, QA, delivery, series scheduling, support and emergency controls. |

### Concurrent reservations

Use only an empty, disposable PostgreSQL database configured as in the [test setup](PREPAID_STUDIO.md). The integration suite clears its test database.

```sh
STUDIO_LOAD_TEST=1 pnpm exec vitest run --project integration --reporter=verbose \
  --testTimeout=120000 --hookTimeout=120000 apps/api/src/order-load.int.test.ts
```

This exercise runs simultaneous in-process HTTP requests against PostgreSQL using 10, 50, 100 and 500 synthetic buyers. It verifies four available customer slots, one protected slot, buyer isolation, balances and duplicate acceptance. The API queues admission locally before taking database connections. The shared database lock still governs final capacity. More than 1,024 waiting reservations on one process or a wait over 30 seconds returns a rate-limit response. Check the order before retrying. These tests measure reservation behaviour. They do not measure production rendering throughput, independent hosted replicas or a live payment processor.
