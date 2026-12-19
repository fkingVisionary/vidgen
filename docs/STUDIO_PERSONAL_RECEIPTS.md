# Measure personal episode costs offline

The personal receipt converter accepts an operator-prepared, sanitised JSON file and returns a USD ledger for the economics report. It runs locally without opening a studio database, reading media, contacting providers or starting a job. Personal episodes carry costs and consume time. They have no customer account and contribute no sales revenue.

## Try an invented five-story episode

Run from the repository root with local dependencies installed. The example has one frame project, five story projects, an episode-level review and a pickup in the third story. Its eight fictional charges total US$143.875 before operator costs and overhead. The 30-minute master contributes 1,800 seconds once.

```sh
folder="$(mktemp -d)"
pnpm --silent studio:economics personal-example > "$folder/personal.json"
pnpm --silent studio:economics personal "$folder/personal.json" > "$folder/ledger.json"
pnpm --silent studio:economics analyse "$folder/ledger.json"
```

The owner can also open **Studio economics** and import `ledger.json` locally. Keep the example marked `demo`. Test results cannot qualify the studio for paid launch.

## Prepare a measured file

Use a previously exported cost inventory. Keep any original raw data separate. Create a new `studio.personal.v1` file using the example for field names. Remove customer information, scripts, requests, responses, payment references, provider request IDs, media keys and URLs. Extra fields are rejected. Use short anonymous join keys containing letters, numbers, dots, underscores or hyphens. Keys are case-insensitive and are replaced with sequential labels in the output.

- Set `source` to `measured` only for real observations and `currency` to `USD`. Set `complete` to true only after comparing all episodes and their charges against the independent inventory. Completeness is an operator declaration. The converter cannot prove a missing episode exists.
- Include each episode once with its frame project and all related story projects, including unused work that incurred costs. A project may belong to only one episode. Use a null frame ID when no frame project exists. Record `expectedCalls` independently so an omitted call fails reconciliation.
- Use `APPROVED` or `PUBLISHED` with a unique anonymous `approvedCutId` and the runtime of that **one approved final master** in `approvedDurationMs`. Only whole seconds count toward the per-minute denominator. Never sum draft, story or language variant durations. Otherwise use `OPEN` or `CANCELLED` and leave both approved fields null.
- Supply target length in seconds, operator costs and overhead in cents, and total production time in whole minutes across all attempts, excluding idle customer review time. Use null when time is unknown. Record the number of correction rounds in `revisions`.
- Include a separate charge for every billed or unresolved attempt, including failures. A call requires one known `projectId` **or** one explicit `episodeId`, with the other value null. For job-only rows, resolve the project from the job inventory first. Keep unassigned channel expenditure separate and mark the export incomplete when attribution is uncertain.
- Use version 1 for initial work, 2 for the first correction round, and so on. Set `repeated` to true only with evidence of repeated work, false for known original attempts or null when uncertain. A second call to the same provider does not establish a duplicate.
- Use a provider label from `anthropic`, `elevenlabs`, `runware`, `tavily`, `s3`, `local`, `mock` or `other`. Set `kind` to the original provider kind. If the job inventory identifies its purpose, optionally set `stage` to `research`, `writing`, `voice`, `artwork`, `review` or `other`. Otherwise the report uses the provider kind and groups images under artwork.

## Reconcile charge amounts

Use nonnegative USD **decimal strings** with up to six fractional digits, for example `"0.000125"`. Use null for an absent amount. Numbers, exponents and values over US$100,000 per charge are rejected. Each call ID must be unique across the file.

| Source evidence | Ledger treatment |
| --- | --- |
| `VENDOR_REPORTED` | Uses the actual amount once, even if an estimate also exists. |
| `ESTIMATED` | Preserves the estimate and marks the evidence incomplete. |
| `UNPRICED`, missing cost basis, `PENDING` or `RUNNING` | Reserves a separately documented positive maximum. Rejects a missing maximum or a conflicting actual amount. |
| `MOCK` | Requires `isMock: true` in a demo file. Never accepted as measured. |

For settled calls, provide `maximumCostUsd` when available so an overrun can be flagged. If absent, the recorded amount also fills the ledger bound for that call and no historical overrun can be inferred. Do not replace an unknown charge with zero. Keep the source inventory and export together for reconciliation. Sequential output labels are local to each conversion. Do not combine separately numbered outputs without checking their identities and provenance.
