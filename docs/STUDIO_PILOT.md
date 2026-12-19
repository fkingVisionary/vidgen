# Production readiness

Open **Command centre → Production readiness** at `/readiness` as the owner of an isolated customer studio using test billing. The page works with local JSON and performs no production actions. Its two tabs answer separate questions.

- **Episode check** compares two exports and checks the recorded cost of that specific revision. Use the offline inspector for actual MP4 verification.
- **Customer rehearsal** simulates 20 order scenarios, including a five-story repair, a 50-order burst and a customer revision. Each scenario starts from a fresh synthetic order. Loading a real episode in the other tab never feeds it into the simulator.

The page cannot place orders, change prices, move money, open intake, consume provider credit or publish. Leave native generation disabled during rehearsals. Sandbox credit alone does not prevent native spending.

## Try the offline example

From a separate checkout with the workspace dependencies, follow the [media prerequisites](STUDIO_ANTHOLOGY_MEDIA.md). The CLI has no network or studio database dependency. Run from the repository root with absolute paths.

```sh
work="$(mktemp -d)"
p="$work/pilot"
pnpm --silent studio:pilot fixture "$p"
pnpm --silent studio:pilot verify "$p/baseline.json" "$p/candidate.json" \
  "$p/inventory.json" "$p/ledger.json" "$p/revision/master.mp4" "$p/original/master.mp4"
```

1. The two looping test videos last 30 minutes and 30 minutes 15 seconds. In story 3, the original has a deliberately wrong coat. The repair corrects it and adds 15 seconds. The other 11 segments should keep their decoded fingerprints, including the five that move later.
2. Import `baseline.json`, `candidate.json`, `inventory.json` and `ledger.json` together in **Episode check**. Import resets the delivery fingerprint. Compare the original and revision, filter **Changed** and **Shifted**, and inspect the repair costs.
3. For the demonstration, obtain a SHA-256 digest of the actual file intended for delivery using a separate check such as `sha256sum "$p/revision/master.mp4"`. Enter the 64 hexadecimal characters. The browser compares a supplied value with the records. The CLI reopens and decodes the two masters and recalculates their measurements. A file change, missing original, stale history or missing charge withholds contribution.
4. The expected example is `FAIL` on the original, `PASS` on the revision and `MATCH` on all 11 fictional calls. The overall decision is still `HOLD`. A summary download omits names, file fingerprints and notes. It is unsuitable as an input for another verification.

## Check an independent delivery

Use the [anthology inspection workflow](STUDIO_ANTHOLOGY_MEDIA.md) to prepare separate plans and obtain independent observations. Keep completed copies of the original and revision. The pilot supports five or six stories over 25–36 minutes, a title flash, presenter introduction, one bridge per adjacent pair and a conclusion. Keep checkpoint times relative to each segment. Title and presenter share the Intro chapter at zero.

Audio and video timing, chapter metadata and decoded fingerprints are measured. Character identity, appearance labels, observed cut boundaries and the meaning of paired cues require independent observations. Missing observations can require review. A pass cannot establish what happened outside the reviewed checkpoints. Changing encoding or frame alignment can require manual review even when edits look similar.

Use a [separately retained production history and receipts](STUDIO_CUT_LEDGER.md) for the same episode. For personal episodes use the [personal ledger conversion](STUDIO_PERSONAL_RECEIPTS.md) and consistently mapped anonymous identifiers. Verify the recorded operator approval independently. For customer financial reconciliation use a closed, verified order with actual attributable costs and fees. The audit is retrospective. It cannot itself approve a buyer's payment or prove the authenticity or completeness of a manually supplied inventory.

The CLI returns `HOLD` or, for matching measured evidence, `OWNER_REVIEW`. A successful process exit means a report was produced. Check the decision and findings. Neither decision releases a master. The [older five-story exercise](STUDIO_EPISODE.md) and [pricing model](STUDIO_ECONOMICS.md) remain available for their original formats. Use this pilot when verifying exactly which file incurred the costs.

## Exercise spending and delivery

The following commands require no media. Use **Edit rehearsal settings** in the browser or edit a local copy of the settings. The CLI uses integer USD cents. The browser accepts dollars for money fields. Unknown fields, fractions of a cent and out-of-range inputs are rejected.

```sh
pnpm --silent studio:pilot settings > "$work/settings.json"
pnpm --silent studio:pilot rehearse "$work/settings.json" > "$work/rehearsal.json"
```

The defaults illustrate a US$399 episode with US$240 per-order, US$40 per-call and US$1,500 monthly generation ceilings. Available time is 2,400 minutes. Each episode uses 270 minutes, including review, and two personal episodes take priority. Personal time is shared, personal spending remains separate. The 50-request simulation serialises reservations against this week's time and a fresh monthly balance. Six fit both constraints. Each reservation takes the full order cap. This is an adjustable illustration, independent of the live queue or actual available balances.

| Exercise | What to look for |
| --- | --- |
| Normal production, restart, duplicate payment or approval | One repaired delivery, all attempts counted once and one settlement |
| Buyer change and excess revisions | An included change is separate from an internal QA fix. Additional work needs new terms |
| Image outage, lost response, budget stops | No dispatch beyond the limit. A lost response retains its full maximum across the restart |
| Cancellation | Buyer credit is released and generation costs remain recorded |
| QA failure or extra bridge edit | One internal repair round, then a hold if the defect persists or another segment changes |
| Swapped master, missing expense, foreign buyer or stale approval | No delivery, settlement or displayed contribution |
| Burst and protected deadlines | Funded slots reserved once and remaining orders waitlisted |

Try a US$154.49 order ceiling. The paid failed repair costs US$1.50 after the US$145.50 first cut. The retry needs US$7.50 of headroom. Its authorisation must stop one cent short, even though the simulated final generation bill would be US$153.50. Raising the ceiling to US$154.50 permits the normal repair. If an earlier hold prevents a later check from being exercised, the dashboard reports that scenario as failed. A passing default suite establishes rehearsal behaviour only.

## Verify the application boundary

The browser simulator runs in memory. Two additional integration tests use the HTTP app, test accounts, mock storage and PostgreSQL. Only run them against a fresh disposable local test database as described in [verification and launch gates](PREPAID_STUDIO.md#verification-and-launch-gates). The tests reset their database.

```sh
pnpm exec vitest run --project integration \
  apps/api/src/order-anthology-drill.int.test.ts apps/api/src/order-restart-drill.int.test.ts \
  --testTimeout=240000 --hookTimeout=120000
```

The concurrency drill uses 52 distinct buyers and a second race for one freed slot. It inspects two synthetic HD cuts before substituting the corrected output for the test renderer. The application then checks private preview access, byte substitution, duplicate approvals, one settlement and an identical download. Its rehearsal charge is the existing test rate. The detailed 11-call expense model belongs to the independent simulator. The restart drill interrupts a worker at media review and constructs a fresh application and connection pool. It does not kill any real process. These tests leave the native editor and live customer production paths unchanged.
