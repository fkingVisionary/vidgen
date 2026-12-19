# Owner command centre

Sign in as the owner of a dedicated **customer studio** with account authentication and test billing. Open **More → Command centre** or visit `/command`. **Benchmark** opens the [offline judge comparison](STUDIO_BENCHMARK.md). Clients and production staff cannot open either tool. The personal studio has no access to customer data and the command centre never connects to a personal database.

For a disposable sandbox, build the API and web app, then follow [Local rehearsal](STUDIO_REHEARSAL.md). Use the owner login. The rehearsal database is temporary. Use invented titles and customer details. **Native generation can spend real credits even with test billing.** No native provider is needed for the dashboard or benchmark.

## Read the morning report

The top card covers today, the current week starting Monday and the current calendar month. The report uses `STUDIO_REPORT_TIMEZONE` (default `Australia/Brisbane`). The morning summary covers 6 pm yesterday through 8 am today, shortened to the current time before 8 am. It counts delivery, preview, hold and scheduled recovery activity. It stays available throughout the day. No message is sent.

- **Verified revenue** counts net delivered order value backed by a matching settled reservation and receipt. Pending orders, prepaid deposits and membership grants do not create delivery revenue. All money is in USD, in sandbox or Stripe test mode.
- **Estimated contribution** subtracts generation charges across revisions, cancelled work, unresolved maximums, operator costs and configured overhead on closed orders. Late receipts can change earlier totals. Check the coverage warning before relying on it. Open work, taxes, marketing and unrecorded expenses are excluded. Refunds and chargebacks reverse account credit and appear separately. This is not audited net profit.
- **Customers** counts enabled client accounts without blocks or pending closure. This includes accounts with no sales. Active subscriptions need an unexpired active period and no reversal debt. The storefront applicant count excludes plan waitlists.
- **Capacity** includes accepted orders awaiting customer review and held work. The preview forecast uses a single serial worker. The generation budget uses the existing UTC spending month and includes outstanding authorisations and open commitments. A missing cap makes the budget unavailable. Check [spending safeguards](STUDIO_OPERATIONS.md) before accepting more orders.
- **Production** shows the next 20 deadlines and the first 20 current holds. Open an order to inspect it. An unavailable order link never selects a different customer's project.

The overview refreshes every minute in the foreground. The action queue refreshes every 30 seconds. They use separate consistent database snapshots. **Refresh** updates both. The queue prioritises new urgent findings and returns at most 50 items at once.

## Handle the action queue

| Signal | Behaviour | Owner response |
| --- | --- | --- |
| Abnormal cost or breached ceiling | Existing spending interlocks stop intake and new generation. | Check the receipt and outstanding requests in Orders. |
| Failed voice or storage recheck | With `STUDIO_PROVIDER_STOP=true`, a failed native readiness recheck holds the current version and stops new customer production and intake. | Verify recovery before clearing the stop. |
| Other provider unavailable | **Report a provider outage** requires a service choice and confirmation. It stops the entire customer studio. | Use this for image or language services, or an outage confirmed outside the app. |
| No free order slots | The enabled public storefront takes waitlist applications. New plan purchases and additional allocations show full. Existing monthly allocations keep their usual renewal checks. New orders cannot reserve funds. | Capacity is recalculated when an application or sale is submitted. No one is automatically charged or promoted. |
| Late or endangered preview | A missed deadline, a forecast past the deadline, or a hold or pause within 24 hours prepares a copyable update. | Review the linked order and timing. Copy only when appropriate. |
| Three or more revisions in 30 days | A scope check is suggested for that customer. | Check the included rounds and the clarity of the original brief. |
| Negative recorded contribution | A pricing review is suggested if all-time recorded costs on closed orders exceed the customer's net delivered order value. | Reconcile the ledger and margin before issuing new quotes. |
| Personal episode approaching | The calendar reduces available customer slots during the protected window. | Resolve any overlap with accepted work. |

**Mark reviewed** acknowledges a specific version of a delivery or account warning. A changed revision count, a different loss or a newly overdue order can raise a fresh warning. Reviews cannot dismiss an emergency, adjust a quote, block an account, grant credit, refund money, contact a customer or resume generation.

`STUDIO_PROVIDER_STOP` defaults to `false`. It reuses the existing voice and storage preflight and makes no extra requests. It does not monitor arbitrary vendors or interpret every transient error as a service outage. With the option off, the existing bounded retry policy applies. A stop blocks future authorisations. Calls already in flight may still cost money. Clear the incident in **Orders** only after investigation. Resuming production, opening intake and retrying held work remain separate owner decisions.

## Reserve time for a personal series

Enter one deadline per planned episode in **Personal channel**, using the device clock. For two 30-minute episodes a week, enter the two due dates and leave the runtime at 30 minutes. Give the entries short planning titles suitable for the customer studio's owners. Up to 52 open entries are supported within the next 365 days. Mark an episode finished or remove its deadline after a change of plan.

From 48 hours before a deadline until 24 hours after it, each overlapping deadline needs one planning slot. The reserved count is the larger of this number and `STUDIO_RESERVED_SLOTS`, capped at `STUDIO_ORDER_LIMIT`. For example, with four total slots and one fixed reservation, one upcoming episode leaves three customer slots. Two overlapping episodes leave two. With one total slot and a protected episode, new sales wait.

Existing commitments always retain their place. The dashboard warns about conflicts. Planning slots do not allocate hardware, change spend limits or start a personal project. Finishing or removing a deadline releases any extra reservation. After the window expires, an unfinished entry stays visible as overdue until closed.

## Integration notes

The additive studio command migration records deadlines, versioned advisory acknowledgements and an optional outage category on safety events. It leaves existing jobs, providers and media unchanged. All owner views use the existing private session. `GET /api/billing/command` reads the overview. `GET /api/billing/command/guard` reads current advisories and the calendar. A write to the latter endpoint requires both the existing action header and the signed-in owner ID. Slot changes are serialised with order acceptance.

Use isolated databases for integration tests. The restore rehearsal includes the planning and acknowledgement tables. No scheduled publishing, notification transport, external billing or production deployment is enabled by these changes.
