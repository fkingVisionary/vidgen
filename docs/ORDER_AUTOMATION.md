# Automatic order production

Automatic production is off by default. Use a dedicated customer studio. Never enable it on the personal channel or point it at that channel's database, storage, provider accounts or workers. The only supported billing modes still use test funds.

| Mode | What follows an accepted standard quote | External generation |
| --- | --- | --- |
| `off` | The operator starts work and shares a master manually. | No automatic calls |
| `rehearsal` | A local renderer makes a marked test MP4 with the order's text, motion and synthetic sound. The worker checks it and sends a private preview. | None |
| `native` | The worker commissions a single film on the configured channel and runs production and Judge checks. Personalised samples have a separate opt-in and their own visual review. | Can incur actual provider charges |

Custom briefs and staff-issued replacement quotes stay manual. Existing orders keep the production mode assigned at quote time. The channel demo still uses fixed stories. Personalised samples never use that demo. Anthology production and automatic uploads are outside this workflow. An owner can separately [import a storyboard](STUDIO_ENGINE_IMPORT.md) as an idea or held pitch. That import leaves the customer order unchanged. Optional [client email](STUDIO_ACCOUNT_MAIL.md) can notify verified clients when a rehearsal delivery is approved.

For channel calendars, additional production guides, rights checks, support and load testing see [Series and capacity](STUDIO_SERIES.md).

## Client projects

Clients land in **Projects** after accepting an invitation. They can search by brief or brand, filter by status and open a private project link within their account. The four steps are Story, Brand, Voice and Review. A client can save one reusable kit with a name, audience, tone, illustration style, accent colour and narration preference. Each order stores its own copy. Changing or clearing the saved kit leaves previous briefs intact.

Topic prompts and editable outlines work offline. The optional AI drafting button uses an already available on-device model. Voice previews use a local browser voice to illustrate pace and tone. Availability depends on the device. The English sample renderer uses the studio's configured narrator and adjusts delivery. For episodes the channel guide and assigned voice remain authoritative. The submitted kit, draft and revision notes guide the production stages.

The project view shows the current production step and promised delivery date. After three comparable previews, the running project can also show a time estimate based on the upper quartile of the last 20 observed preview times for that mode, format and duration. It disappears when elapsed. The estimate excludes buyer review time.

On a reviewable version, pause at a scene, select **Request changes**, then **Mark current time**. Add up to 12 distinct notes within the ordered runtime and summarise the request. A new version consumes one included revision. The original customer hold and lifetime production budget still apply. Only the current version can be approved.

## Running the private beta

See [studio operations and creative profiles](STUDIO_OPERATIONS.md) for scheduling, recovery limits, cost anomaly rules, daily reports and customer preferences.

For a disposable test on one computer, use the [local studio rehearsal](STUDIO_REHEARSAL.md). The launcher sets up a fresh database, a buyer with test credit and an owner. It can also run the entire approval and download check unattended. The launcher has its own limits and a shorter episode than the manual setup below.

Open **Orders** as an owner to check intake, reserved slots, the monthly budget, worker status and billing. The page refreshes checks every 30 seconds while open. **Refresh checks** requests a new snapshot. The checks never invoke a generation provider, take payment or read stored video bytes.

| Control | Effect on new work | Effect on existing orders |
| --- | --- | --- |
| Close intake | Stops new briefs and acceptance of quotes. A buyer can still edit a draft. | Production, revisions, review, approval, cancellation and downloads continue. |
| Pause automation | Stops automatic dispatch and new spending authorizations. New native reservations stop. Rehearsal orders can still queue. | Work already sent to a provider can finish and incur cost. Inspect held orders before retrying. |
| Emergency stop | Closes intake and pauses new spending in one step. Review the incident, then resume and reopen separately. | Existing commitments and charges remain visible. The buyer can still approve a ready preview. |

Intake starts open. Reopening uses the version visible to the owner so a stale tab cannot override a newer decision. Quotes can expire while intake is closed. Ordinary pauses and intake changes are independent. An active spending stop locks both controls.

The client wizard can save an unfinished brief in this tab's session storage for up to 12 hours of inactivity. **Resume draft** restores it. Discarding, successfully sending or signing out clears the corresponding draft. Avoid shared profiles for confidential briefs. A browser that blocks storage cannot recover drafts across reloads. If the response to a submission is lost, retry the same draft without changing it. The same buyer and request ID resolve to the original order, even after intake closes. Check Projects before starting over. Changing the submitted brief creates a new request. Older API callers that omit the optional UUID `requestId` have no protection against duplicate brief creation.

### Reading the owner checks

- **Available** is the remaining generation budget after this UTC month's authorizations, older unresolved calls at their maximum, and the unused lifetime ceilings of accepted automated orders. The calculation includes held orders and those awaiting a buyer decision. Prior-month settled costs reduce the remaining order commitment without increasing current-month usage.
- **Committed** falls as costs are posted. In a US$10 studio with US$2 already spent on finished work, a new US$6 commitment leaves US$2 free. After US$1 of that order renders, US$3 has been spent and US$5 remains committed. Approving at that point frees US$5. Cancelling releases unused room too. A pending provider request still counts.
- **Orders to review** shows one action per order, prioritising unresolved charges, production holds, missing records, delays and missed worker checks. It also identifies manual quotes, work due within a day and reviews waiting three days. This is an in-app list. It sends no external notifications.
- **Billing review** compares accepted terms, holds, settlement and release receipts, allocated credits, reversals, sample discounts and approved media records. A shortfall after a chargeback can be genuine debt. Review Billing before deciding whether to act. This read-only report keeps exact counts and shows at most 20 findings per list. It never repairs balances automatically.
- Native acceptance checks the current offer format, the production pause, local provider configuration, cached voice and storage startup checks and recent worker and scheduler heartbeats. Episodes also need an active L1 channel with a single-film guide. The checks cannot predict provider availability during a render. Keep all processes on matching settings.

## First run with no provider spend

Start with an empty test database and the account and sandbox settings in the [prepaid studio guide](PREPAID_STUDIO.md). Use a single API process with its embedded worker and all mock providers, including in-memory storage. Add these example test settings.

```dotenv
STUDIO_FULFILLMENT=rehearsal
STUDIO_STANDARD_OFFER='{"style":"Illustrated explainer","sampleCents":1800,"episodeCents":32000,"episodeMinutes":20,"revisionLimit":1,"deliveryDays":4}'
STUDIO_CALL_CAP_CENTS=1500
STUDIO_ORDER_CAP_CENTS=2000
STUDIO_MONTHLY_CAP_CENTS=10000
STUDIO_REHEARSAL_CENTS_PER_MINUTE=80
WORKER_ENABLED=true
WORKER_LANE=all
AUTOPILOT_ENABLED=false
```

1. As owner, invite a Client, credit US$50 in the sandbox and open Orders. Pause automation.
2. As the client in a separate browser profile, request a standard 30-second sample, inspect the US$18 quote and confirm the reservation. Expect US$32 available and US$18 held. A quote alone starts nothing.
3. Resume automation. The elected worker checks for orders every 15 seconds. Watch the queue, production, checks and review steps. The rehearsal renders a test file at the requested length. Its illustrated loop and test sound are for checking the workflow only.
4. Request a revision. Only the latest version remains reviewable. Each simulated 30-second production uses US$0.40 of the same US$9 internal budget. The buyer still has one US$18 hold.
5. Approve the current preview. Approval settles once and enables private repeat downloads. Verify that no upload, live charge or generation request occurred. Repeat with a fresh studio and a one-cent monthly limit to verify that acceptance fails and the buyer keeps their full balance. Lowering the limit after acceptance also stops the next operation that exceeds it.

The first enabled fulfillment mode binds to that database. Keep every API, worker and release process on the same build, mode and limits. Drain any older processes before enabling the feature. A worker with the wrong mode must refuse startup. Use **Pause automation** to stop new generation requests and **Close intake** to stop new orders. An already dispatched request may still complete and cost money. In-memory storage disappears on restart and is unsuitable for retaining deliveries or sharing files across processes.

## Native single-film pilot

Native generation is a separate, explicitly funded pilot. **A sandbox credit here can trigger real provider spend.** Only trust buyers you intend to fund. The owner issues those credits. Stripe test checkout cannot authorize native work. No live card processing is included.

Use another clean customer database with private durable S3 storage. Configure one active channel with a pinned single-film guide, an appropriate style, voice, models and L1 autonomy. Use the channel slug for `STUDIO_ORDER_CHANNEL`. Include a standard offer that matches this guide. Supply the supported providers and credentials privately. Select Anthropic, Tavily with an API key, ElevenLabs voice and supported Runware artwork. Configure the Judge and animation look check explicitly. Keep YouTube credentials absent. Set the following alongside your reviewed limits.

```dotenv
STUDIO_FULFILLMENT=native
STUDIO_BILLING=sandbox
AUTOPILOT_ENABLED=true
IDEAS_AUTOGENERATE=false
EPISODES_ENABLED=false
AI_BATCH=off
WORKER_LANE=all
```

Set positive call, order and monthly caps. They default to zero. The existing studio, channel and render limits also apply. The native studio restricts billable providers to authorized jobs and Judge decisions. Staff cannot run unrelated generation in this deployment. Select an eligible existing master or use a separate editing workflow for manual work.

Each automatic episode revision gets its own linked project, guide and research job. The standard quote authorizes the Judge to assess research. It does not bypass the assessment. The existing autopilot handles story selection, architecture, script, narration, storyboarding and animation. Only the current checked render with a non-advisory passing Judge decision qualifies. A failed or superseded verdict, wrong runtime, mock output or missing evidence blocks sharing.

The worker verifies size and SHA-256, inspects the MP4 tracks and decodes the entire file with FFmpeg. It requires at least 1280 × 720 in either orientation, one audio and one video track, timing within 150 ms, and no sustained black, frozen or silent intervals under the shared detection thresholds. Runtime tolerance is 25–35 seconds for a sample and 10% for episodes. Allow temporary storage for the largest master and CPU time for a full decode. Quality checks never authorize billing by themselves. The buyer reviews the private preview, can request quoted changes, and approves the exact file to release it. Available package sidecars follow the existing delivery rules.

## Personalised sample pilot

Samples stay manual by default. To activate the paid sample path in an isolated native studio, set `STUDIO_NATIVE_SAMPLES=true`, a supported `ELEVENLABS_VOICE_ID`, and a priced `ANIMATION_QA_MODEL` different from the planning models. Use a standard sample quote submitted with the creative settings. Test checkout funds cannot be used. A legacy request without creative settings stays manual.

The worker plans three ten-second beats, narrates them with word timing, and animates original illustrations. A separate model reviews six frames decoded from the assembled MP4 against the brief and narration. A single isolated artwork defect can trigger one redraw and a new review under the same limits. Ambiguous or repeated failures require studio review. The full file still has to pass the media checks.

Timestamped sample revisions reuse verified clips outside the affected ten-second intervals. A general request without timestamps rebuilds all three scenes. The sample renderer stores private checkpoints for the plan, soundtrack, artwork, clips, QA and master. Missing or inconsistent evidence stops recovery. Full episode revisions still run the episode pipeline from the beginning.

The optional `STUDIO_SAMPLE_MODEL` allows a less expensive studio-approved planner for short first drafts. Selection compares the supported input, output and cache rates. Revisions and complex briefs use the main model. The cheaper planner never replaces the visual reviewer or the episode Judge.

Approved automatic orders include the verified MP4, PNG cover, description, chapters and metadata. Captions and source credits are included when the master has the required timing or citation evidence. The thumbnail uses a frame from the approved cut. Rehearsals use a neutral test cover. Preview access ends when a new version is requested. Approval pins the download package to the exact version.

## Pricing and owner reporting

`STUDIO_PRICING=fixed` preserves existing offers and shows estimates privately. `adaptive` raises a standard quote when the expected cost would miss the target margin. The studio reviews custom quotes. No price changes after approval.

1. The initial configurable cost floor is `STUDIO_COST_PER_MINUTE_CENTS=667`, based on an illustrative US$200 production for 30 minutes rounded up. Set it from your own receipts. Rehearsals use only their simulated rate.
2. The estimator looks at up to 30 recent delivered native orders with the same kind and style, between half and double the target runtime. It excludes unresolved and simulated expenses. It uses the higher of the floor and the 75th percentile cost per second scaled to the ordered runtime. Historical spending proportions split the estimate across stages. Without observations the amount stays under Other.
3. Add `STUDIO_REVISION_BUFFER_PERCENT=20` by default, fixed overhead and recorded operator costs. Divide by the fraction left after the target margin, rounding up to whole cents. The revision allowance is a forecast. It grants no additional spending authority.
4. Standard episodes include the same standard sample allowance in the minimum gross quote for all customers. Apply the higher of that minimum and the advertised base price. Then deduct the buyer's eligible credit. A customer's sample purchase cannot increase their gross quote. A custom credit too large to sustain the margin requires a new quote.
5. Acceptance checks credit eligibility, current costs and order limits again. If the approved amount is insufficient the client must review new terms. A quote never buys media or reserves funds.

At US$6.67 per minute a 30-minute episode forecasts US$200.10 before overhead. A 20% buffer brings it to US$240.12. A 50% margin needs US$480.24 after credit. With a US$18 sample allowance the common gross floor is US$498.24. A lower spending cap can block this hypothetical order.

In **Orders**, owners can compare forecast and recorded charges per stage, inspect cancelled work and pending maximums, and group results by order, customer and current plan. Subscription-period reporting uses only settled credit allocations to attribute the funded share of each delivery and its costs. A mixed top-up and monthly payment is split proportionately. Deposits and unused balances never count as delivered revenue. Current plan status alone does not establish how an order was funded.

Treat contribution as an operational estimate. Coverage varies for manual orders and old imports. Counts include conservative provider maxima and current configured overhead. Fees, refunds, taxes and infrastructure costs need separate reconciliation. Customer responses and account exports omit forecasts, stage costs and margin data.

## Spending controls

All configured amounts use US cents. The worker uses integer millionths of a US dollar internally and rounds up for the dashboard. It reserves a conservative maximum before each supported generation request. A database lock serializes reservations across workers in this studio. Every revision and recovery attempt shares the order's original cap.

| Setting | Effect |
| --- | --- |
| `STUDIO_CALL_CAP_CENTS` | Refuse a single provider authorization above this amount. |
| `STUDIO_ORDER_CAP_CENTS` | Lifetime generation ceiling for one order including retries and revisions. |
| `STUDIO_MIN_MARGIN_PERCENT` | Defaults to 50. Deduct this fraction from the price after sample credit before budgeting. |
| `STUDIO_OVERHEAD_CENTS` | Deduct fixed overhead and separately recorded operator costs from the remaining amount. |
| `STUDIO_MONTHLY_CAP_CENTS` | Per customer studio, counted by UTC authorization month, including pending requests from earlier months. |
| `STUDIO_ORDER_LIMIT` | Total slots, one by default. Subtract `STUDIO_RESERVED_SLOTS` for the customer order limit. |
| `STUDIO_MAX_ORDER_CALLS` | Stops after 4,000 authorised operations by default across all attempts and revisions. |
| `STUDIO_MAX_STAGE_CALLS` | Stops a stage after 2,000 authorisations by default, even for inexpensive calls. |

On acceptance, a single database transaction checks the shared generation budget, reserves buyer funds, assigns a slot and queues the first production. If the order's remaining ceiling cannot fit alongside existing commitments, the whole transaction rolls back. Simultaneous buyers cannot claim the same room. The ceiling is counted once across revisions. This conservative rule can turn away an order whose expected cost is lower than its ceiling.

The smallest applicable limit wins. For example, US$320 less US$18 sample credit leaves US$302. At 50% with US$20 overhead and US$10 recorded operator cost, the generation ceiling is at most US$121. A lower order or video limit wins. Revisions do not create extra room. The minimum margin is a planning target. It cannot guarantee profit.

These controls bound app authorizations using the repository's supported rates. Check the rate cards and model identifiers against the actual account before any native test. Text generation reserves the full supported input window and requested output. A very low call cap may therefore block even a short prompt. Metered tokens and vendor-reported costs can reduce the reservation. Other successful calls conservatively consume their maximum. Unknown pricing, unsupported models, automatic batch submission and unguarded paid calls are blocked. If the vendor reports a cost above the bound the studio records the overage and pauses further production. This also applies to a late overage after a maximum was recorded or an order was cancelled. A lower late report never restores funds automatically.

These limits do not control a vendor's invoice, account-wide charges from other tools, storage, bandwidth, taxes, compute or other isolated studios. Set separate vendor-side quotas and budget for non-generation costs. Monitor reserved provider spend separately from customer holds.

## Recovery

- On timeout, inspect the order and the provider statement. Unsettled requests retain their maximum and block blind retries. In Orders, confirm a request only after verifying its charge does not exceed that amount. Recording its full maximum leaves the order stopped. A separate owner retry can then authorise a replacement for a missing sample result. Both attempts count against the limits. Escalate an unverifiable or excessive charge instead of confirming.
- A worker restart can reclaim an expired two-minute lease. Existing project and version links are reused. If the original provider result is missing, review it before retrying. Use **Retry production** for a held order after resolving its cause. A failed native job resumes from its last saved checkpoint when available. A retry can incur additional costs within the remaining cap.
- Clients can cancel before work starts. Owners can cancel until approval. Cancellation releases the client's hold, blocks new authorizations and prevents later delivery. Already incurred provider spend remains recorded. An overdue or held order never settles on a timer.
- A client deletion request blocks new paid work. Reconcile open orders and provider charges first. The separate production project contains creative briefs, revisions and media. Review the project, logs, vendor records and backup retention separately when closing accounts.
- For offline regression checks, follow the disposable database setup in the prepaid guide. Run `pnpm exec vitest run --project integration --testTimeout=120000 --hookTimeout=120000 apps/api/src/order-*.int.test.ts`. The fixtures use mock transports, synthetic media and scripted model decisions. Before processing real commissions, test a complete native film in isolation with a deliberately funded budget and reconcile every provider receipt.
