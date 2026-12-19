# Automatic order production

Automatic production is off by default. Use a dedicated customer studio. Never enable it on the personal channel or point it at that channel's database, storage, provider accounts or workers. The only supported billing modes still use test funds.

| Mode | What follows an accepted standard quote | External generation |
| --- | --- | --- |
| `off` | The operator starts work and shares a master manually. | No automatic calls |
| `rehearsal` | A local renderer makes a marked test MP4 with the order's text, motion and synthetic sound. The worker checks it and sends a private preview. | None |
| `native` | The worker commissions a single film on the configured channel and runs the existing production stages and Judge before the media checks. | Can incur actual provider charges |

Custom briefs, staff-issued replacement quotes and previously accepted orders stay manual. The native channel sample tool uses fixed stories, so real 30-second samples stay manual too. Use a finished custom sample made by an editor. Anthology production and automatic uploads are outside this workflow.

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
5. Approve the current preview. Approval settles once and enables private repeat downloads. Verify that no upload, live charge or generation request occurred. Repeat with a fresh studio and a one-cent monthly limit to check that the worker stops before rendering.

The first enabled fulfillment mode binds to that database. Keep every API, worker and release process on the same build, mode and limits. Drain any older processes before enabling the feature. A worker with the wrong mode must refuse startup. Use the Orders pause switch to stop new requests. An already dispatched request may still complete and cost money. In-memory storage disappears on restart and is unsuitable for retaining deliveries or sharing files across processes.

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

Each automatic revision gets its own linked project, guide and research job. The standard quote authorizes the Judge to assess research. It does not bypass the assessment. The existing autopilot handles story selection, architecture, script, narration, storyboarding and animation. Only the current checked render with a non-advisory passing Judge decision qualifies. A failed or superseded verdict, wrong runtime, mock output or missing evidence blocks sharing.

The worker verifies size and SHA-256, inspects the MP4 tracks and decodes the entire file with FFmpeg. It requires at least 1280 × 720 in either orientation, one audio and one video track, timing within 150 ms, and no sustained black, frozen or silent intervals under the shared detection thresholds. Runtime tolerance is 25–35 seconds for a sample and 10% for episodes. Allow temporary storage for the largest master and CPU time for a full decode. Quality checks never authorize billing by themselves. The buyer reviews the private preview, can request quoted changes, and approves the exact file to release it. Available package sidecars follow the existing delivery rules.

## Spending controls

All configured amounts use US cents. The worker uses integer millionths of a US dollar internally and rounds up for the dashboard. It reserves a conservative maximum before each supported generation request. A database lock serializes reservations across workers in this studio. Every revision and recovery attempt shares the order's original cap.

| Setting | Effect |
| --- | --- |
| `STUDIO_CALL_CAP_CENTS` | Refuse a single provider authorization above this amount. |
| `STUDIO_ORDER_CAP_CENTS` | Lifetime generation ceiling for one order including retries and revisions. |
| `STUDIO_MIN_MARGIN_PERCENT` | Defaults to 50. Deduct this fraction from the price after sample credit before budgeting. |
| `STUDIO_OVERHEAD_CENTS` | Deduct fixed overhead and separately recorded operator costs from the remaining amount. |
| `STUDIO_MONTHLY_CAP_CENTS` | Per customer studio, counted by UTC authorization month, including pending requests from earlier months. |
| `STUDIO_ORDER_LIMIT` | Maximum simultaneous reserved or active orders, one by default. |

The smallest applicable limit wins. For example, US$320 less US$18 sample credit leaves US$302. At 50% with US$20 overhead and US$10 recorded operator cost, the generation ceiling is at most US$121. A lower order or video limit wins. Revisions do not create extra room. The minimum margin is a planning target. It cannot guarantee profit.

These controls bound app authorizations using the repository's supported rates. Check the rate cards and model identifiers against the actual account before any native test. Text generation reserves the full supported input window and requested output. A very low call cap may therefore block even a short prompt. Metered tokens and vendor-reported costs can reduce the reservation. Other successful calls conservatively consume their maximum. Unknown pricing, unsupported models, automatic batch submission and unguarded paid calls are blocked. If the vendor reports a cost above the bound the studio records the overage and pauses further production.

These limits do not control a vendor's invoice, account-wide charges from other tools, storage, bandwidth, taxes, compute or other isolated studios. Set separate vendor-side quotas and budget for non-generation costs. Monitor reserved provider spend separately from customer holds.

## Recovery

- On timeout, inspect the order and the provider statement. Unsettled requests retain their maximum and block blind retries. In Orders, confirm a request only after verifying its charge does not exceed that amount. Recording its full maximum leaves the order stopped. Escalate an unverifiable or excessive charge instead of confirming.
- A worker restart can reclaim an expired two-minute lease. Existing project and version links are reused. If the original provider result is missing, review it before retrying. Use **Retry production** for a held order after resolving its cause. A failed native job resumes from its last saved checkpoint when available. A retry can incur additional costs within the remaining cap.
- Clients can cancel before work starts. Owners can cancel until approval. Cancellation releases the client's hold, blocks new authorizations and prevents later delivery. Already incurred provider spend remains recorded. An overdue or held order never settles on a timer.
- A client deletion request blocks new paid work. Reconcile open orders and provider charges first. The separate production project contains creative briefs, revisions and media. Review the project, logs, vendor records and backup retention separately when closing accounts.
- For offline regression checks, follow the disposable database setup in the prepaid guide. Run `pnpm exec vitest run --project integration --testTimeout=120000 --hookTimeout=120000 apps/api/src/order-*.int.test.ts`. The fixtures use mock transports, synthetic media and scripted model decisions. Before processing real commissions, test a complete native film in isolation with a deliberately funded budget and reconcile every provider receipt.
