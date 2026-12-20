# Private studio pilot

This branch adds an Operations page and direct MP4 delivery to the existing owner dashboard. Separate accounts, customer studios and dedicated preview capacity are opt-in. No part of setup provisions infrastructure or opens public sign-up.

## What the owner can use

- **Operations** shows worker and scheduler health separately from job progress, active and queued work, recorded checkpoints, approvals, budget holds and publication issues. Review the checkpoint before retrying anything. A worker can be alive while a job waits for a provider.
- **Cost reports** cover a rolling 30 days of real provider calls. Vendor amounts take precedence over estimates. An unpriced call is unknown. Failed work can cost money. The approved-minute calculation uses the latest approved cut per qualifying episode and lifetime project spend. The latest-three report uses lifetime episode costs, including associated jobs. Stage durations can overlap. Unassigned costs stay separate. Export the JSON after each release and reconcile it against vendor statements. It is not an invoice.
- **Browser alerts** are opt-in per browser and account. New incidents are deduplicated. Leave the dashboard open and able to poll. A suspended or closed browser cannot reliably deliver alerts. There is no remote push or email service.
- **More → Reviews & delivery** lets a team review finished full films and episode cuts. An owner can approve an eligible master for download independently of YouTube. A revision needs its own approval. The server rechecks the approved asset, verifies its size and checksum using temporary disk space and checks access again before delivery. Each API process handles one verified download at a time. Allow temporary space for the largest master. Withdrawal stops future downloads. It cannot recall a copy already delivered.

## The workspace boundary

Each studio gets a separate HTTPS origin, API process, PostgreSQL database and role, private object storage permissions, temp space, worker allocation and provider credentials. Several channels can share one studio. Use separate database users without access to other studios. Use independent provider accounts or quotas if one studio must never exhaust another's allowance. The app cannot reserve quota inside a shared vendor account.

A studio identifies itself from server configuration only. Its database binds to one studio ID and kind at first startup. The web app and workers check the binding before provider probes or job claims. The existing owner database keeps its projects, jobs, costs, writing examples, media IDs and storage paths. Customer mode refuses to adopt populated, unbound databases. Customer object keys gain the physical prefix `studios/<STUDIO_ID>/`. Grant access only to the customer's own bucket or prefix. Never give a customer service the owner's storage or publishing credentials.

### Default owner

Keep `STUDIO_KIND=owner`, `STUDIO_ID=owner`, `STUDIO_AUTH=legacy` and `WORKER_LANE=all` or omit them. Existing production Basic authentication still requires `DASHBOARD_PASSWORD`. The shared login has owner powers. Do not share it with a reviewer. No individual access or reviewer assignments are available until accounts are enabled.

### A clean second brand

1. Prepare an empty database, separate storage, hostname and dedicated worker resources. Build with `docker build --build-arg STUDIO_KIND=customer -t vidgen-customer .` using BuildKit. A customer image excludes owner drawings and style anchors. Use the same kind at runtime. Leave paid providers and publishing unset for the first rehearsal.
2. Set the following on the release process, API and its workers. Use a new stable ID of up to 63 lowercase letters, digits and hyphens, starting with a letter or digit. The ID `owner` is reserved.

   ```dotenv
   STUDIO_KIND=customer
   STUDIO_ID=sample-studio
   STUDIO_NAME="Sample Studio"
   STUDIO_AUTH=accounts
   STUDIO_BOOTSTRAP_EMAIL=first-owner@example.com
   ```

3. Generate a random secret with `openssl rand -hex 32` and set it privately as `STUDIO_BOOTSTRAP_TOKEN`. Do not put it in Git, logs, screenshots or a query string. Run migrations once before boot. The release script checks image kind before migrations and checks the database binding before seed data. A customer release skips the owner seeds.
4. Open `https://<studio-host>/#invite=<secret>` on a trusted device and set a name and password. Links are single-use and expire after 48 hours. If the first link expires, replace the bootstrap token across all processes before any account exists. Remove both bootstrap variables once the first owner is active. A restart cannot recreate a consumed invitation.
5. Create a channel with its own topic, audience and look. Choose the studio's own compatible voice profile. The starter is a manual single-film format at L0. In accounts mode, opening New video reads stored topic ideas. Select Fresh ideas to request new ones. Configure durable storage and separately budgeted credentials before real work. Use the normal guide editor to configure other formats.
6. Use **Team** to create invitations and share the links privately. Keep a second trusted owner for staff access recovery. Invitations are manual by default. A customer rehearsal can enable [client email and password recovery](STUDIO_ACCOUNT_MAIL.md). Staff invitations and recovery remain manual.

### Moving the existing owner to accounts

Retain the owner ID, image, database and original object keys. Follow the account steps above with `STUDIO_KIND=owner`. Preserve the existing `TOKEN_ENCRYPTION_KEY` or the original `DASHBOARD_PASSWORD` if it is used to protect existing YouTube tokens. New customer studios that connect YouTube need a unique 32-byte base64 `TOKEN_ENCRYPTION_KEY`. Publishing credentials are optional.

Drain old binaries before enabling accounts. Old binaries do not enforce the new binding. Once accounts are active, the new app refuses to downgrade the database to shared login. Sessions expire after 12 hours. A role change or deactivation revokes current sessions, invitations issued by that member and that member's review assignments. Invite acceptance, sign-in and app writes use the same-origin dashboard. The login throttle is per process.

| Role | Access |
| --- | --- |
| Owner | Manage members, assign reviews, run production, change caps and automation, approve delivery, connect and publish. Platform diagnostics and model trials are excluded from customer instances. |
| Producer | Run production within the workspace, incur provider costs, read Operations, assign reviews and download approved masters. No owner controls, publication or export approval. |
| Reviewer | Watch assigned versions and leave timecoded notes. No production board, raw media library or spend controls. A review stream can be copied by someone able to view it. |
| Client | In a customer studio with test billing enabled, manage their own quotes, orders, approved files, balance and account. Only the owner can operate the client desk. |

## Worker layout and recovery

The default embedded worker continues to handle the whole studio. For a separate process set `WORKER_ENABLED=false` on the API and run `node apps/api/dist/worker.js` with the same studio, database, feature flags and provider configuration. A standalone process always runs its worker. Concurrency is per process, so count replicas when sizing a studio.

- A production worker renews scheduler leadership every 15 seconds. A standby can take over after a 45-second lease expires. The scheduler handles periodic tasks, including publishing and idea generation when enabled. The job runner still uses job-specific heartbeats and its own lock timeout.
- For dedicated channel samples set `WORKER_LANE=production` on the API and **every** regular worker. Start a separate standalone worker with `WORKER_LANE=preview` and `WORKER_CONCURRENCY=1`. Both need the same durable storage and rendering configuration. Drain all old `all` workers first. No default worker may remain in a split studio. Preview workers do not lead scheduling. The lane is for channel sample renders. Other work such as sound previews stays on the production path.
- On a stall check Operations, the last progress event, the job attempt, provider receipts and any stored chunks before retrying. Stale workers must still own the same attempt to settle it. An external request accepted just before a crash may still be charged. Check YouTube for an existing upload when the final response is uncertain.

## Rehearsal and rollback

1. Back up the database and media inventory. Restore to an isolated test environment. Block outbound providers, publishing and scheduling credentials, including any inherited secrets. Never use a live database for tests. Test setup truncates tables.
2. Apply the additive migration on the copy. Compare project, job, media and cost totals, sample storage keys and in-flight checkpoints. Confirm that the owner binding keeps existing IDs. Rehearse a restore before changing production.
3. With two separate test studios, create the same channel handle, warm the boards and queue concurrent mock work. Check that sessions, IDs, notes, spending, media and worker claims stay in their own studio. Verify role changes and withdrawal with an already-open browser.
4. Run the manual **Mock episode rehearsal** workflow once available on the default branch, or run the following locally with a disposable PostgreSQL `TEST_DATABASE_URL` whose database name includes `test`. Set `DATABASE_URL` to the same test database. Install Node, pnpm and FFmpeg first.

   ```sh
   pnpm install --frozen-lockfile
   pnpm db:generate
   pnpm exec vitest run --project integration apps/api/src/episode-director-e2e.int.test.ts apps/api/src/background.int.test.ts apps/api/src/studio-*.int.test.ts
   pnpm exec vitest run --project integration modules/animation/src/render.int.test.ts -t 'resumes a render interrupted'
   ```

   Set `REMOTION_BROWSER_EXECUTABLE` to a local compatible Chromium binary for the last test. The mock rehearsal uses a scripted publishing client. No release is triggered by this workflow.
5. For rollback stop all affected services, preserve changes since backup and restore the matching database, storage and configuration in isolation. Confirm ownership, media, costs and pending publications before restarting one scheduler. Do not point an older shared-login build at an accounts database.

Before a paid pilot, verify a real second-brand delivery, reserved provider quota and end-to-end recovery outside production. Reconcile the next three actual episode reports. Follow the [prepaid studio guide](PREPAID_STUDIO.md) to rehearse orders and refunds with test funds. Live payments, automated studio provisioning and closed-browser push are separate work.
