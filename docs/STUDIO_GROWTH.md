# Try customer acquisition and memberships

The storefront and membership service are off by default. They run only in a dedicated customer rehearsal with individual accounts, sandbox credit and a standard offer. An open storefront lets a signed-out visitor create a **client** account. Native rendering, real payments, payouts and publishing are unavailable here. [Client email](STUDIO_ACCOUNT_MAIL.md) is optional and off by default. The local launcher sends no email. Keep this test workspace separate from personal production. Use fictional details and a unique test password.

## Walk through a sale

After [building the local rehearsal](STUDIO_REHEARSAL.md), run `pnpm studio:rehearsal`. The launcher creates a disposable database and prints an owner login, a funded buyer and a signed-out storefront URL. Use separate browser profiles. Cookies can be shared across loopback ports.

1. As the owner, open **More → Growth → Campaigns**. Choose a landing page, add a source, campaign slug and optional referral code. Copy the link to a signed-out test browser. The three audience pages are `/start/creators`, `/start/channels` and `/start/agencies`. A sample path is `/start/channels?utm_source=newsletter&utm_campaign=pilot&ref=studio`.
2. Explore the three original concept reels and compare the script with the illustrated scenes. These are local illustrations. The browser voice preview illustrates pace and tone. A sample order in this environment produces a marked test clip with synthetic sound.
3. Set a channel, niche and first topic. Pick a frequency, visual direction and voice. The planner estimates four weeks using the studio's current standard duration and prices. Other durations require a separate custom quote. Saving a reminder request is optional. No emails leave the studio.
4. In open mode, create a new test account. Confirm the topic, brand and narration in the sample wizard. Registration saves a brief without ordering anything. The initial wallet is empty. Request a quote, fund the exact shortfall, confirm rights and explicitly reserve the amount. Quote submission and a top-up are separate from production approval.
5. Review the preview, approve delivery and request a full episode from the same sample. Review its topic, brand and one-time sample credit. In the launcher, the US$18 sample reduces the first eligible US$32 episode to US$14. The gross price stays the same when a buyer earns the credit.
6. In **Billing**, compare monthly plans, review usage and download test invoices. Try changing tiers, pausing, resuming and cancelling. A subscription funds a wallet. Every quote still requires individual approval. The four-week outline, referral link and reminder preference are also available in Billing.
7. As the owner, review **Growth**. Check conversion, campaign results, active memberships, held credit and recorded delivery contribution. The retention tab shows suggested actions and consented drafts. No transport is connected.
8. Stop the launcher with Ctrl+C. Temporary data and test media are deleted. Downloads remain in the browser's download folder.

## Check private beta access

After building the rehearsal, run `pnpm studio:rehearsal --check --beta` to verify duplicate approval, link replacement, single use, saved brief access and the sandbox purchase flow. For a manual check, start `pnpm studio:rehearsal --beta` instead.

1. In a signed-out mobile browser, submit a fictional application with a distinctive topic and brand. Check that the confirmation leaves out personal details. The sandbox sends no email.
2. Open **Growth → Access** in two owner tabs. Start approving the same application in both. Confirm in one tab and keep the private link there. Confirm in the older tab. It should report the change and refresh without invalidating the first link. The list shows the expiry and never returns the private link.
3. Open the link directly in the signed-out test browser within 48 hours. Choose a unique test password. Verify that the saved topic and brand appear in the sample wizard, with no order or reserved credit. To test recovery, block the first request to `/api/billing/onboarding`, unblock it and choose **Retry saved brief**.
4. With another fictional application, try **Replace link** and confirm the old link fails. Revoking the invitation in **Team** returns the application to the waiting list. Archiving in **Access** redacts the application and revokes its linked invitation. Ordinary team invitations do not open a saved brief.

## Open a limited beta

Apply the database migration `20261220020000_storefront_registration` before updating the API and workers. It keeps the current registration behaviour and starts with no client limit. The storefront stays closed by default. Keep the dedicated rehearsal private until the owner has set the intended limit. This release supports synthetic test videos and simulated funds only.

1. Start in `STUDIO_STOREFRONT=beta`. In **Growth → Access**, select **Edit limit**. Set the total number of client accounts to admit, including any existing clients. For example, a limit of 10 with six clients and two open invitations leaves two places. A disabled client still counts until their account is closed. When mail is enabled, new accounts awaiting verification release their places after 24 hours. Staff are excluded.
2. Check **Orders** for production readiness. On a production host, the API, render worker and scheduler need a working S3 connection with the same endpoint, region and bucket. Each process checks storage on startup and every five minutes. The scheduler reports its result on its next heartbeat. A standby or preview worker cannot qualify an unavailable scheduler. A new API waits for the updated scheduler during an upgrade.
3. Test the signed-out link with a fictional applicant. In **Access**, approve the request and privately share the single-use link. Every unexpired client link, including one from **Team**, reserves a place. Replacing a live link keeps its place. Expired links release their places automatically. A place gives account access only. Orders have separate capacity and budget checks.
4. Select **Pause registration** to stop new accounts and invitations while continuing to take applications. Previously issued links still work. Revoke a specific link in **Team** or archive its application to withdraw that offer. Lowering the limit keeps existing clients and links. Use **Close intake** separately to pause new sales.
5. To expand, review the occupied places and change the limit. Clearing the field removes the limit. **Resume registration** requires confirmation and keeps a beta invitation-only. Switching to `open` is a separate deployment choice. An outdated owner tab must refresh before saving another change.

The owner sees why immediate signup is unavailable. Visitors see availability and offer terms only. When a service, production slot or sample budget is unavailable, the planner can still collect applications. An invalid standard price stops the planner until corrected. The planner asks for another review if displayed terms change before submission. Identical application retries within the original 24-hour visit return the same acknowledgement without creating a second request.

For a local check, run `pnpm studio:rehearsal --check --beta --browser` with the browser dependencies in [the rehearsal guide](STUDIO_REHEARSAL.md). The test sets a one-client limit, pauses and resumes registration, fills the place by invitation and accepts that link during a second pause. It then exercises the existing quote, revision and delivery flow.

## Funding and capacity

| Offer | Monthly wallet credit | Terms |
| --- | --- | --- |
| Individual order | None | One-off credit covers the exact shortfall for a current quote. |
| Creator | 2 × standard episode price | A new funded period starts on confirmation. |
| Growth | 4 × standard episode price | A change to an existing plan takes effect at renewal. |
| Studio | 8 × standard episode price | Full plans can be waitlisted without collecting credit. |

Plans use the standard unit price without volume discounts. The episode count is an illustration at today's price. Custom quotes, samples and credits can change how many episodes the balance covers. Joining a waitlist never starts a subscription. The buyer must review and confirm an available offer.

The studio rechecks the plan version, quoted amount, account status, price, capacity and spending limits inside the transaction. It counts the larger of the current and next commitments during a tier change. One-off work, prior-period jobs, protected production and recovery headroom reduce availability. The budget check also limits sales by the remaining monthly production allowance. The sales estimate is deliberately conservative. Queue admission, the buyer's channel budget, remaining funds, capacity and deadlines are still checked at acceptance. Sales capacity represents planned episode units, separate from concurrent render slots.

The configured commercial cost per minute and the simulated production cost both matter. Standard prices must cover the higher estimate, revision buffer, overhead and target margin. Episode pricing also allows for the standard sample credit. Adaptive prices increase when necessary. Unaffordable fixed offers are withheld. Issued quotes cannot be silently repriced. Test provider charges remain based on the local rehearsal rate. Measure real costs and throughput before offering any commercial terms.

The elected scheduler checks due memberships every minute. Funding a period issues a single monthly credit lot. Unused monthly funds expire at the end of that period plus the configured grace window. A reserved amount remains valid for its original order. Releasing an expired hold cannot restore spendable credit. One-time top-ups keep the existing non-expiring rules. No automatic overages are collected.

- A pause or cancellation ends renewal at the paid boundary. Customers can reverse the decision before the boundary without paying again.
- On a simulated decline, no new credit is issued. The customer can retry from Billing. One automatic retry is scheduled after 24 hours.
- Changed pricing, blocked accounts or insufficient capacity suspend renewal. The buyer must review the new terms.
- Refunds remain owner decisions. Refunding the current membership payment stops renewal. A previous month's refund cannot cancel a later period.
- Keep the storefront enabled while managing active plans. Use **Close intake** or the emergency controls to pause new sales. Disabling the storefront removes its management UI and stops its scheduler.

## Verify a prevented renewal

Run `pnpm studio:rehearsal --check --beta` after rebuilding the API and dashboard. Check that the buyer sees US$18 held until approval and zero held after delivery. Growth should then show US$0.80 spent and US$19.20 uncommitted under the US$20 production cap. Customer credit and simulated production costs have separate totals.

For the renewal boundary, use a fresh disposable loopback test database with the repository’s integration setup. The test harness clears its tables.

```sh
pnpm exec vitest run --project integration apps/api/src/studio-plans.int.test.ts
```

The fixtures advance only test plans to their due dates. They cover a blocked switch from Creator to Growth with an open order, duplicate scheduler runs, changed terms, missing cost records and concurrent resume requests.

- In **Billing → Monthly plans**, a prevented renewal shows the attempted tier, date, reason, available credit and amount held for orders. There is no automatic retry. **Check availability** reads current terms without funding anything. A failed switch leaves the prior tier paused. **Resume plan** asks for confirmation at its current price.
- In **Growth → Overview**, compare the production budget with membership commitments. The budget includes pending costs at their maximums. A missing cost ceiling closes availability. A single spare episode slot cannot fund even the smallest plan.
- The 30-day breakdown counts each automatically prevented renewal once, including a blocked retry. It excludes requested pauses, cancellations and simulated declines. Earlier generic pauses have no recorded cause and are excluded. Later resumption clears the buyer notice and preserves the historical count.

## Rehearsal settings

The local launcher sets the values below in its private process. Do not copy them to the owner studio.

| Setting | Default | Meaning |
| --- | --- | --- |
| `STUDIO_STOREFRONT` | `closed` | `beta` accepts applications. `open` permits client registration once an owner exists and intake is open. |
| `STUDIO_PLAN_CAPACITY` | 0 | Maximum monthly episode commitments. Zero prevents new membership sales. |
| `STUDIO_PLAN_PROTECTED` | 0 | Episode capacity kept outside subscriptions for personal or internal work. |
| `STUDIO_PLAN_RECOVERY` | 0 | Episode capacity held back for revisions and recovery. |
| `STUDIO_PLAN_GRACE_DAYS` | 7 | Extra lifetime of each monthly lot, from 0 to 31 days. |

The launcher uses 12 monthly episode units, two protected and two for recovery. The existing US$20 monthly simulated production cap can make fewer units available. This deliberately exercises the waitlist. Billing mode must be `sandbox` with `STUDIO_FULFILLMENT=rehearsal`. The [existing Stripe test flow](PREPAID_STUDIO.md) remains separate with its pinned one-time and monthly prices. The new tiers do not use a live payment processor.

## Reading the dashboard

- Visits are attributed to the first campaign on a visit to each audience page. A different browser or segment can create another visit. Campaign links and client referral codes are tracking labels only. They do not establish entitlement to rewards.
- Enter total campaign spend in USD. The acquisition report uses delivered sales and their recorded contribution. Missing cost or conversion data can leave a metric unavailable. No ad account is connected.
- Monthly recurring revenue counts active renewing plans. Annualised recurring revenue is twelve times that amount. Neither wallet deposits nor reserved funds count as delivered revenue.
- Cash projections over 30, 60 and 90 days use scheduled renewals, recent recorded costs and outstanding exposure. The 24-month subscriber value estimate uses editable assumptions. All results are rehearsal estimates.
- Contact permission is optional and revocable. Drafts are prepared from the current report snapshot. Refresh before reviewing. Abandoned plans can qualify only after an explicit reminder request. No mailing list, external analytics library or outbound job is active.
- A visit token expires after 24 hours. The daily cleanup redacts unattended ordinary drafts after a day and saved reminders or inactive applications after 30 days. Redacted visit records expire after a further 90 days. Joined accounts retain their channel plan until account closure. Account export includes the plan, attribution and membership history. Closure clears the channel plan, contact information and cancellation feedback while retaining transaction history.

## Verification

Run `pnpm studio:rehearsal --check` after building. It exercises sample delivery, referral attribution, registration, a repeated membership purchase, the capacity waitlist, cancellation and emergency controls. The [restore drill](STUDIO_RESTORE.md) also verifies campaign, client and membership records. Run integration tests only on a fresh disposable test database. The test harness clears its tables.
