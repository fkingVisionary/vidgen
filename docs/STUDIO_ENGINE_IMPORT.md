# Import a storyboard into the owner studio

The owner can move a film outline or a named anthology into a private production channel. **Importing creates a draft and starts no generation, payment or publishing.** The two studios keep separate databases. An export carries no proof of order approval or permission to spend. Verify the submitted version and the rights to use its titles before importing.

## Move a plan

1. On the submitted storyboard, download **Engine plan .json**. Keep the file private. It carries the format, total minutes, ordered titles and seconds per part. Scripts, source notes, account details, prices and order IDs stay behind.
2. In the production studio, sign in as **Owner**. Choose **New video → Import engine plan → Choose plan file**. Select an active channel with a current guide matching the plan.
3. For an anthology, set an episode limit of US$1–1,000. Choose **Check plan**. Read the timings, destination, guide version and effective limit. The engine uses the lower of your limit and the channel budget scaled to the story count. Resolve an open pitch on that channel before importing another.
4. Confirm permission and choose **Create film idea** or **Create held pitch**. If the response is lost, check the same file on the same channel again. An existing import opens its original destination. Rechecking with another budget cannot change it.
5. **Open film** leaves the project at `IDEA` with an explicit target duration. **Open episode** shows the named stories at `PITCHING`. Only an owner can release the initial hold with **Start discovery**. Starting research or discovery can incur provider charges. Review the budget first. Normal review and publication gates still apply.

A five-story, 30-minute anthology can use five 360-second parts or an uneven split totaling 1,800 seconds. The guide must allow the count and total runtime. The pitch records the requested part lengths as guidance. Production determines final cuts. Chapters and countdowns stay in the planner.

## Operator checks

Use an [owner workspace with individual accounts](STUDIO_WORKSPACES.md), billing and fulfillment off, and the storefront closed. Apply migration `20261221020000_engine_plan_import`. Anthologies also require `EPISODES_ENABLED=true` and an independent `QA_MODEL`. The customer studio and shared Basic login have no import endpoints.

The dashboard posts the plan and destination to `/api/studio/engine-plan/preview`, then sends the same input, the returned digest and explicit confirmation to `/api/studio/engine-plan/import`. Both requests require an authenticated owner and matching member header. If the guide, titles, timing, owner or limit changes, check the plan again.

Import leaves the customer order, credits, approvals and delivery unchanged. The separate native customer worker still requires an accepted standard brief and rejects rehearsal boards. For a disposable local run, use the [engine rehearsal](STUDIO_REHEARSAL.md#write-an-episode-and-check-the-engine-handoff).
