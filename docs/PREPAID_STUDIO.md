# Prepaid studio pilot

Use this guide to rehearse selling a sample, delivering an episode and reconciling a monthly allowance. All amounts are test USD. Prices below are examples. The app has no live payment mode.

## Keep personal production separate

Leave the owner studio at `STUDIO_BILLING=off` (the default). No billing routes or client invitations are available there. An accepted order reserves funds and an order slot. A trusted operator handles production by default. In an explicitly configured customer studio, [order automation](ORDER_AUTOMATION.md) can start work on acceptance. The client has no direct worker, budget or publishing controls.

Start with the [clean customer studio procedure](STUDIO_WORKSPACES.md#a-clean-second-brand). Give each customer organisation its own origin, database, storage, workers and provider credentials. Owners are trusted operators with access to every client and production in their studio. Invite buyers as **Client**. Producer and Reviewer roles have no access to billing. Client and staff accounts cannot be converted into one another.

Use a fresh test database and mock providers. Apply migrations only to that isolated database before starting the new build. Keep the worker off during portal-only tests. Never run the integration suite against a persistent studio.

## Rehearse without a payment provider

Set the following on the test customer studio in addition to its account bootstrap settings. Keep the same configuration on all processes.

```dotenv
STUDIO_KIND=customer
STUDIO_ID=pilot-one
STUDIO_AUTH=accounts
STUDIO_BILLING=sandbox
STUDIO_ORDER_LIMIT=1
WORKER_ENABLED=false
```

The database remembers its first funding mode. Turning billing off hides the portal and blocks client login. It does not cancel a subscription or erase balances. Use a different empty customer database for Stripe tests. Leave the owner database untouched.

**Optional instant quotes.** Add a single standard format as JSON. Omit the setting to quote every brief by hand.

```dotenv
STUDIO_STANDARD_OFFER='{"style":"Flat illustration and narration","sampleCents":1800,"episodeCents":32000,"episodeMinutes":20,"revisionLimit":1,"deliveryDays":4}'
```

This example offers a US$18 sample and a US$320 episode. A standard quote lasts seven days. The server supplies the price, length, style, revision count and delivery time. A client can also request a custom quote. Later changes to the offer leave existing quotes intact.

1. As the studio owner, open Team, select Client and share the single-use invitation privately. The app does not email it. Open it in a separate browser profile and set a password. The client lands in Projects, with a separate Billing tab.
2. **Fund.** In the owner's Billing screen, select the client and simulate a top-up. The sandbox defaults to US$50 per top-up and US$200 per monthly allowance. Override the amounts in cents with `STRIPE_TEST_TOPUP_CENTS` and `STRIPE_TEST_MONTHLY_CENTS` if needed.
3. As the client, start a project and submit a 30-second sample brief with an excerpt. Choose the studio format for an instant quote or specify a custom style. Review the story, brand and narration. The owner sets the custom price, delivery window, revisions and expiry in Orders. Neither submission nor quoting spends funds. These examples use fixed prices. The [automation guide](ORDER_AUTOMATION.md) covers adaptive pricing and the owner contribution report.
4. **Accept.** Confirm the exact quote version as the client. In the example, US$32 remains available and US$18 is held. Only one accepted, undelivered order can occupy the default studio slot. Increase `STUDIO_ORDER_LIMIT` only as capacity allows. Every reservation counts, including a fully discounted one. Concurrent buyers cannot take the same final slot.
5. **Produce and review.** The owner marks the order started, produces the work in the correct studio and selects an eligible MP4. Confirm the client, channel, rights, content and runtime before attaching it. A sample can be a successful channel sample or a finished film between 25 and 35 seconds. Episodes use eligible films or episode cuts. The owner remains responsible for matching the brief. A client with preview access can copy the stream. Clients can request changes within the quoted limit. Each revision requires a different master.
6. **Deliver.** Approval verifies the selected version and settles the reservation once. The client can download the same MP4 again, with metadata, captions, chapters, credits and thumbnail where available. External captions and thumbnails are limited to 16 MiB per file. Keep approved originals and sufficient temporary space for integrity checks. Moving or deleting a file can break delivery. No automatic YouTube upload is part of an order.
7. **Reorder.** A delivered paid sample reduces the first episode by up to the episode price. With these example prices the new quote is US$302. Only the highest-priced eligible sample applies. The client must confirm a fresh quote if eligibility changes. Track total support minutes and operator costs in Orders. Compare delivered orders and repeat episode buyers with Operations costs, failed attempts, storage, delivery and fees. Recorded order revenue alone does not measure margin.

## Reconcile cancellations and expiry

- A client may cancel before work starts. The owner can cancel until delivery. Cancelling a reservation releases the slot and any eligible sample credit. Overdue orders remain visible for a decision. Timeouts never settle orders.
- Monthly funds are spent first, in expiry order. A payment failure adds nothing. A held amount survives month-end for its original order. Releasing it after expiry cannot create new available credit. One-time top-ups carry forward. A reversal after spending can create a shortfall that only a top-up can cover.
- Test a failure, a cancellation, a duplicate payment and a refund in the sandbox. Release holds before refunding the remaining balance of a payment. The owner must reconfirm if that amount changes. The sandbox issues monthly allowances manually.
- Billing shows the latest 50 receipts. Clients can download receipts or export their profile, orders and full receipt history as JSON. Keep processor records for reconciliation. Test receipts have no tax or invoicing status.

## Stripe test integration

Use an isolated Stripe test account for this studio. Supply a flat one-time USD price and a flat monthly USD price. Each amount equals the credited amount. Use quantity one, card payments, no trials, taxes, discounts, prorations or price switches. Limit portal features to payment methods and cancellation. Set secrets outside Git.

```dotenv
STUDIO_BILLING=stripe_test
STUDIO_PUBLIC_URL=https://studio.example.org
STRIPE_TEST_TOPUP_PRICE_ID=price_replace_topup
STRIPE_TEST_MONTHLY_PRICE_ID=price_replace_monthly
STRIPE_TEST_TOPUP_CENTS=5000
STRIPE_TEST_MONTHLY_CENTS=20000
```

Also provide `STRIPE_TEST_SECRET_KEY` (test secret) and `STRIPE_TEST_WEBHOOK_SECRET` (endpoint signing secret). Use a bare HTTPS origin without a trailing slash. The database pins this pair of price IDs and amounts so delayed payments and renewals can be checked. Changing the prices requires a new test database. Rotating credentials for the same Stripe test account is independent.

Send signed test events to `POST /api/billing/stripe/webhook`. Preserve the original request bytes.

| Purpose | Events |
| --- | --- |
| Checkout | `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired` |
| Funding | `invoice.paid`, `invoice.payment_failed` |
| Plan state | `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted` |
| Reversals | `refund.created`, `refund.updated`, `charge.dispute.closed` |

A browser redirect never issues funds. Check receipts before retrying a timed-out checkout. Only a verified payment can fund a top-up, and only a paid invoice can fund a month. A pending monthly checkout must be reconciled before a second plan can start. Initiate Stripe test refunds in the test dashboard. Reconcile the resulting webhook against the original payment. Inspect failed webhook deliveries and retry after resolving the cause.

## Account closure

The client downloads any needed files, cancels the plan and submits a password-confirmed deletion request. They can withdraw it until processing starts. Resolve outstanding orders, unused funds, disputes and subscriptions before the owner confirms. To finish an open approval first, withdraw the request. Review customer-specific production files, backups and retention obligations separately.

The Stripe adapter checks for open sessions, subscriptions and unposted payments before removing a test customer. If a removal times out, check the remote result and allow 15 minutes before retrying. A successful closure revokes sessions, deactivates and anonymises the member, clears order text and removes delivery snapshots. Accounting amounts, timestamps, identifiers and processor references remain. Original production media and backups require a separate deletion process.

## Verification and launch gates

With Node, pnpm and FFmpeg installed, point both `DATABASE_URL` and `TEST_DATABASE_URL` at a disposable local PostgreSQL database whose name includes `test`. These tests clear data. The Stripe tests sign fixtures and use an offline transport.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm exec vitest run --project unit apps/web/src/studio-*.test.ts apps/api/src/env.test.ts
pnpm exec vitest run --project integration --testTimeout=60000 --hookTimeout=60000 apps/api/src/billing*.int.test.ts apps/api/src/studio-*.int.test.ts
```

Before accepting real money, rehearse checkout and webhook recovery with Stripe test credentials, verify a complete second-brand delivery and restore, and establish rights, retention, refund, support and pricing terms. Verify provider spend limits and capacity independently. Measure repeat orders at the target margin and the effect on personal release dates before offering recurring plans. This pilot does not provision new studios automatically.
