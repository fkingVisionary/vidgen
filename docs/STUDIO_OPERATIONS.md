# Studio operations and creative profiles

Use a dedicated customer studio with individual accounts and test billing. The controls live in **Orders** for the studio owner and **Projects** for each client. Personal production stays in its own workspace with its own database, storage, credentials and workers. No part of this setup publishes to YouTube.

Start with a [local rehearsal](STUDIO_REHEARSAL.md). Run `pnpm studio:rehearsal --check` after building to exercise a temporary buyer account, production, media checks, delivery, reporting and an emergency stop. The rehearsal uses synthetic footage and test funds. Native generation can incur real provider charges even with test billing.

## Stop spending

Choose **Emergency stop** in Orders to close intake and pause automatic production together. Previously authorised work may finish and incur costs. Clients retain access to existing previews and deliveries.

1. Inspect the incident, linked orders, outstanding requests and provider statements. Check the separate budget at the provider as well.
2. Reconcile uncertain requests only after verifying the maximum. Even an outstanding request with a zero estimate needs review.
3. Acknowledge the incident and choose **Clear stop and stay paused**. A newer incident invalidates a confirmation from an older tab.
4. When it is safe, **Resume automation** and confirm. Review any held orders individually. **Reopen intake** separately when the studio can accept new work.

A provider charge above its authorised maximum triggers a stop, even if the order was cancelled or an earlier estimate was recorded. A late overage increases the recorded cost. A lower late report never frees the original reservation automatically.

The studio also checks for unusually expensive calls. With at least eight comparable receipts it uses the 75th percentile of the most recent 30 positive charges for the same service, operation, model, production stage, order kind and cost basis. Native vendor charges and metered costs are compared separately. Estimates, reviewed maxima and simulated costs are excluded. An unusual charge within its authorised limit can still produce a usable checkpoint. The stop blocks subsequent authorisations.

## Configure limits and scheduling

Use the same settings across the customer API and its workers. The [existing spending limits](ORDER_AUTOMATION.md) continue to apply. All amounts below are US cents.

| Setting | Default | Behaviour |
| --- | --- | --- |
| `STUDIO_ORDER_LIMIT` | 1 | Total concurrent order slots before reserving capacity. |
| `STUDIO_RESERVED_SLOTS` | 0 | Subtract this many slots from customer capacity. At least one customer slot must remain. |
| `STUDIO_AUTO_RECOVERIES` | 2 | Maximum automatic retries per version, from zero to five. Zero disables automatic retries. |
| `STUDIO_BURST_CAP_CENTS` | 0 | Set a positive value to stop before a new authorisation would exceed the rolling 15-minute limit. Zero disables this additional limit. |
| `STUDIO_SPIKE_MIN_CENTS` | 100 | Minimum single observed charge eligible for the unusual cost check. |
| `STUDIO_SPIKE_MULTIPLIER` | 3 | Trigger when an eligible charge exceeds this multiple of the comparable 75th percentile. |
| `STUDIO_REPORT_TIMEZONE` | Australia/Brisbane | Calendar days for reporting. The shared monthly spending limit still resets on UTC boundaries. |

For example, a total of four slots with one reserved allows three accepted customer orders, including manual work, orders on hold and previews awaiting a decision. This leaves planning capacity for the owner's channel. Compute, provider quotas and credentials remain independently provisioned in the personal studio.

The rolling limit includes recent settled usage by authorisation time and every unresolved request at its full maximum, even outside the window. A rejected request receives no receipt and triggers a stop. Treat it as a limit on new commitments. This control cannot reverse a charge already sent or cap other applications sharing a vendor account.

## Read the production schedule

**Production schedule** shows the next 20 automatic orders, expected preview times, deadlines and backlog totals. It models each available standard offer separately, with one serial worker. Admission checks run inside the same capacity lock as the buyer reservation. An order is declined before reserving funds if it misses its own deadline, makes an existing job late or further delays a late job.

The dispatcher picks the earliest deadline, favouring QA for ties. A ready job that waits ten minutes gets priority in waiting order. Jobs scheduled for later recovery leave the worker free for other orders. A live lease stays with its current worker.

After three comparable completed versions, estimates use the 75th percentile of the latest 20 start-to-QA times with the same production mode, style, order type and duration. Until then a native sample gets 15 minutes and an episode gets 15 times its runtime with a 30-minute minimum. A rehearsal uses at least one minute or its runtime, whichever is longer. Each estimate adds 15 seconds for dispatch. These are planning estimates for previews. They exclude future revisions, unresolved holds and client review time.

Safe recoveries reuse the existing order, version, spending records, checkpoints and available master. The first two delays are 30 and 60 seconds. Further retries double that delay. Recoverable cases include an expired worker lease, failed startup connectivity to storage or narration, and temporary media inspection errors. An active film job continues independently. Ambiguous charges, failed quality checks, exhausted retries and failed native film jobs require review. Never resubmit an uncertain paid request to test connectivity.

## Review results

**Daily report** defaults to the last complete day. Select today for partial results. The report counts accepted orders, previews, deadlines, revisions, holds, recoveries, deliveries, cancellations and ratings. Only verified settlements count as sales. Deposits and wallet holds stay out of revenue.

Estimated contribution subtracts production, outstanding maxima, cancelled work, operator costs and configured overhead from verified sales. Closed orders are attributed to their delivery or cancellation date. Late charges, ratings and corrections can change a previous day's results. Check warnings about missing tracking and manual work. This estimate excludes costs outside studio records. The dashboard calculates results on demand without an email service.

Clients can open **Updates** for the latest 40 milestones, upcoming quote expiries and delays. The unread total includes older entries. Browser notifications are optional, use generic wording and require permission, a supported browser and an open studio tab. No emails or web push subscriptions are created.

## Reuse a creative direction

1. In **Creative profile**, save a preferred story structure, pacing, recurring cast, visual details, narration and up to 12 things to avoid.
2. In the Brand step of a new brief, choose **Use my profile**. Edit the copy or remove it before submission. The studio receives the submitted copy. Later edits to the profile leave existing briefs and productions unchanged.
3. Use timecoded revision notes on a preview. Earlier versions remain in the project's feedback history when recorded. Historical notes that were never saved cannot be reconstructed.
4. Rate an approved delivery from one to five. Choose whether to copy exclusions to the reusable profile. Removing a rating and clearing the reusable profile are separate actions.

Suggestions use up to 20 recent approved deliveries. They can propose a successful voice and look, a highly rated story structure, or a pacing change supported by general revision notes. Conflicting pace requests suppress that suggestion. Suggestions require the buyer's choice. Raw feedback never becomes a new generation prompt automatically, and narration preferences do not select a new provider or clone a voice.

Clients can export their profile, ratings and revision records. The owner dashboard reports aggregate scores. Account closure clears profile, feedback and revision details in the billing records. Follow the [account closure procedure](PREPAID_STUDIO.md) for separate media, production data and backup retention.
