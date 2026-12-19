# Studio economics

Open **Command centre → Economics** at `/economics` as the owner of a customer studio with test billing. The page reads a snapshot from `GET /api/billing/economics`. **Try example** loads invented figures. **Import receipt JSON** analyses a local ledger in this tab. Switching sources resets assumptions. Download the assumptions before leaving if you want to reuse them with the CLI.

The model never adjusts quotes, billing, spending caps, production slots, the personal workspace or release permissions. It has no connection to provider balances or bank accounts. The existing order and spending controls remain authoritative.

## Run a rehearsal

Use an isolated checkout with the workspace dependencies installed. Run from the repository root and use absolute paths. The CLI writes JSON to standard output.

```sh
work="$(mktemp -d)"
pnpm --silent studio:economics demo > "$work/demo.json"
pnpm --silent studio:economics scenario > "$work/scenario.json"
pnpm --silent studio:economics analyse "$work/demo.json" "$work/scenario.json" > "$work/report.json"
pnpm --silent studio:economics template > "$work/blank.json"
```

The demo asks whether a US$399 episode or a US$1,499 plan with four episodes survives full use. It assumes a 35% contribution margin target, one revision, a 20% reserve, 3% plus US$0.30 processing per sale and zero available balances. All are editable examples. The model's demo minimum is US$419.53 per episode. Replace the assumptions and evidence before drawing conclusions about an actual offer.

## What the results mean

- **Costs** groups generation charges by provider and stage. A retry appears once in spend and also in the repeat breakdown. Cancellation, repeat and revision categories can overlap. Outstanding authorisations use their full maximum as exposure, shown separately from recorded spend. Finished-minute figures use delivered runtime once per approved master, including delivered samples. Missing finished duration makes those rates unknown.
- **History** adds up closed orders by account. Revenue requires a verified delivery and deducts credits and attributable refunds. Contribution subtracts generation, outstanding exposure, operator cost, overhead and known processing fees. A cancellation contributes its costs with no sale. Open work stays outside closed contribution. Personal work consumes resources and earns no customer revenue. Treat incomplete rows as provisional. This measures the supplied history only.
- **Pricing** uses delivered episodes only. It takes the highest first-cut cost per finished second and the highest cost per second of any single repair round, scaled to the proposed length. Each included revision costs that repair rate. Without repair evidence it budgets another full first cut. It adds the highest recorded per-episode operating cost and a reserve. The minimum is the first whole cent covering those costs, processing fees and the target margin. The plan assumes every included episode is used with one processing charge for the plan.
- **Capacity** budgets the slowest observed production rate, one additional full cycle per allowed revision and the time reserve. It protects two 30-minute personal episodes each week before allocating customer slots. Available time, pooled provider credit and operating cash each limit throughput. The funding window is the longer of seven days or the assumed payout delay. Expected receipts never replenish the balances. Check individual provider limits separately.

## Prepare evidence

Use the blank template and demo for the strict `studio.economics.v1` format. Supply anonymous, unique order and charge IDs. Maximum input is 16 MiB, 2,000 orders and 50,000 charges. All currency is USD. Values ending in `Cents` are integer cents, `Micros` are millionths of a dollar, and `Bps` are basis points where 100 means 1%. Version 1 is the first cut. Give every attempted charge its own row. Use `null` for unknown fees, refunds and repeat status. Keep `complete` false until the inventory is reconciled.

The studio snapshot uses the approved master's duration rounded to seconds. It sums elapsed production start to QA pass for each version, excluding buyer waits between versions. Missing timing invalidates the time estimate. Settlement checks compare the buyer, hold, receipt and funding allocations. A shared wallet reversal leaves attribution unknown. Fees remain unknown when the ledger has no processor evidence. The configured overhead is an assumption. A sandbox or test payment stays labelled that way even if generation consumed credits.

Exported ledgers replace workspace identifiers. Keep files private because amounts, timing and charge patterns may still be sensitive. Only use `measured` for independently reconciled evidence. The application cannot authenticate local assertions. Follow [personal receipt preparation](STUDIO_PERSONAL_RECEIPTS.md) for a separate export of your own episodes. To combine a customer-only and a personal-only ledger, both must have the same source and distinct IDs.

```sh
pnpm --silent studio:economics combine "$work/customers.json" "$work/personal-ledger.json" > "$work/combined.json"
pnpm --silent studio:economics analyse "$work/combined.json" "$work/scenario.json"
```

## Review the pilot

After the [offline episode rehearsal](STUDIO_EPISODE.md), supply the two evidence files, not the media or a dashboard summary. For the built-in rehearsal, generate the fixture at `"$work/demo"` and run the following command.

```sh
pnpm --silent studio:economics review "$work/demo.json" "$work/scenario.json" \
  "$work/demo/evidence.json" "$work/demo/revision/evidence.json" story-3
```

The expected demo decision is `HOLD` even when the repaired cut passes. The pilot requires a measured 30-minute, five-story episode with independent observations and exactly one authorised change linked to its original cut. The financial checks require at least three measured episodes within 10% of the proposed runtime, two personal episodes near 30 minutes and two comparable paid episodes for a returning buyer. These groups may overlap. Missing evidence, unresolved charges, repeated spend, negative account contribution, insufficient margins or capacity can also hold the review.

`OWNER_REVIEW` only invites the owner to inspect the results. The decision compares two independent evidence sets and cannot prove that an exported receipt belongs to a particular cut. Neither outcome triggers an action. A valid `HOLD` report is successful CLI execution. Invalid input exits with an error.
