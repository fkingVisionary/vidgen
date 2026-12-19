# Check an editor handoff offline

The local checker compares a single-film export to its original assignment and runs the same MP4 inspection used by customer production. It never imports a file, starts a studio worker, reads a studio database, posts a verdict, settles a payment or publishes a video. A pass establishes technical compatibility only. Creative review and buyer approval still apply.

## Try the substitute editor

Use the repository's Node and pnpm versions with the workspace dependencies installed. FFmpeg with libx264 and AAC and FFprobe must be on the path. Run this command from the repository root.

```sh
pnpm --filter @docengine/api exec node --import tsx src/order-editor-check.ts --demo
```

The demo creates a one-minute, 1280 × 720 moving test pattern with a tone, verifies it, then removes its temporary files. It runs locally with no image or voice generation service. Success prints a short JSON result including the measured dimensions, runtime and `mediaQA` set to `passed`. Failures return a nonzero exit code.

To keep a synthetic example, pass `--fixture` with a new directory. Use an absolute path because pnpm runs from the API package.

```sh
bundle="$(mktemp -d)/example"
pnpm --filter @docengine/api exec node --import tsx src/order-editor-check.ts --fixture "$bundle"
pnpm --filter @docengine/api exec node --import tsx src/order-editor-check.ts \
  "$bundle/ticket.json" "$bundle/manifest.json" "$bundle/master.mp4"
```

## Compare a future export

Keep the studio's original ticket separately from the editor output. The editor receives a copy and returns its manifest and MP4. Pass the retained original, returned manifest and returned MP4 as three local paths in that order. Always use the current assignment for the first argument. A ticket supplied by the editor itself cannot establish that an export belongs to the correct order. JSON documents must be regular files up to 16 KiB. The checker takes no paths, commands or remote URLs from their contents.

The synthetic fixture illustrates the exact JSON structure of the versioned format in [order-editor-contract.ts](../apps/api/src/order-editor-contract.ts).

| Ticket field | Meaning |
| --- | --- |
| `schema` | Exactly `studio.editor.v1` |
| `workspaceId`, `channelSlug` | Customer workspace and assigned channel |
| `orderId`, `orderVersion`, `productionId` | Order and exact production attempt for this revision |
| `projectId`, `storyboardId`, `storyboardVersion` | Approved film and full storyboard |
| `renderId`, `assetId` | Assigned render and destination asset |
| `targetSeconds` | One to 120 whole minutes, expressed in seconds |

Each entity ID other than the workspace identifier is a UUID. Version numbers begin at one. The manifest has exactly six fields.

| Manifest field | Required value |
| --- | --- |
| `ticket` | An exact copy of the original ticket |
| `checksPassed` | Boolean `true` after the editor's checks |
| `contentType` | `video/mp4` |
| `sizeBytes` | Positive integer file length |
| `checksumSha256` | 64 lowercase hexadecimal characters from the final MP4 |
| `durationMs` | Positive integer within 150 ms of the measured duration |

The independent inspection streams the master into temporary storage, verifies the byte count and checksum, checks runtime and track synchronisation, then decodes through the last frame. It rejects sustained black screens, frozen video and missing or silent audio. Allow temporary disk space for a full copy. This checker has no route into the live editor or order queue.

## Test delivery and recovery

Follow the [disposable test database setup](PREPAID_STUDIO.md#verification-and-launch-gates) first. Integration tests reset their test database.

```sh
pnpm exec vitest run --project unit apps/api/src/order-editor.test.ts
pnpm exec vitest run --project integration --testTimeout=120000 --hookTimeout=120000 apps/api/src/order-editor.int.test.ts
```

The integration test starts at the QA checkpoint of a funded synthetic film. It uses local media, in-memory storage, scripted render and judgement records, real customer order QA and the private approval API. It checks that a changed upload blocks delivery, a verified replacement recovers the same cut, another buyer cannot access it, a stale approval fails and duplicate approvals settle once. This test does not run the upstream editor or evaluate creative quality.
