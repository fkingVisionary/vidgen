# Match one anthology to its production costs

Use the retained production history to check that the two inspected cuts, the actual delivery file and a closed order all refer to the same episode. The audit is read-only. It cannot settle an order or authorise release.

## Local rehearsal

Use an isolated checkout with workspace dependencies and the [offline media tools](STUDIO_ANTHOLOGY_MEDIA.md). Set `pilot` to the absolute path of the synthetic fixture folder. From the repository root run

```sh
pnpm --silent studio:pilot verify "$pilot/baseline.json" "$pilot/candidate.json" \
  "$pilot/inventory.json" "$pilot/ledger.json" \
  "$pilot/revision/master.mp4" "$pilot/original/master.mp4"
```

The five-story example has 11 fictional charges. The initial cut costs US$145.50. A failed repair, its retry and another review add US$8.00. The US$399 sale leaves US$208.23 after generation, labour, overhead and processing. Reconciled demo receipts can show `MATCH`. The overall demonstration stays on `HOLD`.

## Prepare an independent history

Keep the approved assignment, change requests, call inventory, approvals, measured receipts and original exported files separate. Use anonymous IDs that are stable across those records. Keep charge IDs unique across the ledger, even between unrelated orders. Never use names, raw provider request IDs, asset locations, credentials or payment details. Reconcile identifiers against a private crosswalk if an export has renumbered them.

Use the generated `inventory.json` as a field reference. Its `studio.cut-inventory.v1` contract accepts up to 16 MiB, 101 versions and 50,000 attempts. All currency is USD. Values ending in `Micros` are millionths of a dollar. One cent is 10,000 micros.

| Retained information | What to supply |
| --- | --- |
| Assignment | Use `source` of `measured` only for real evidence. Include the approved `episodeId`, economic `orderId`, `account`, `targetSeconds` and generation `budgetMicros`. Use null for a personal account. |
| Repair and release | List the exact authorised segment IDs in `allowed` for the latest correction. Keep the independently approved final master fingerprint in `approvedSha256`. Leave it null before approval. |
| Terms | Record original price, credit, attributable refund, processing fee, labour, overhead and production minutes in `terms`. Unknown fees or refunds on a customer sale hold the review. |
| Versions | Start with the original cut, followed by every repair in order. Each record contains `version`, `sha256`, `previousSha256`, `durationMs` and `approval`. The first parent is null. Superseded cuts are `REVISED`. The final cut requires `APPROVED`. |
| Segments | Each version retains the ordered `id`, `kind`, `durationMs` and decoded `sha256` of each section. The final two entries must agree with the separate inspection files. Earlier history checks the chain and cost coverage without replaying earlier media. |
| Attempts | For each version, obtain `expectedCalls` independently from the complete call inventory. Include every attempt, billable failure and retry. Each needs a unique `callId`, a `receiptId` matching one ledger charge, a `segmentId` or null for whole-episode work, and an `outcome` of `succeeded`, `failed` or `pending`. |
| Cost evidence | Retain the provider, stage, repeat flag, cost basis, authorised maximum and settled amount independently. Match them to the charge in that version. Use null spend for pending charges. A pending call holds the review and retains maximum exposure. |

The [economic ledger](STUDIO_ECONOMICS.md) can contain several orders. Only the matching delivered episode contributes to this report. Its finished seconds are the final master duration rounded down once. The first cut needs completed work for the episode and every story. Each changed segment needs completed work in the corresponding revision. Unchanged segments that merely moved require no new charges.

Set both `complete` flags only after checking the source inventories. A failed match withholds the contribution calculation. A measured match can be presented for owner review after verification of both actual files and QA. Independently check provenance and approvals. The software detects disagreement between the supplied records but cannot authenticate an operator, detect a completely omitted source or distinguish two substitutions with identical recorded fields.
