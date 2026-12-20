# Client account email

Account email is off by default. Enabling it sends real email, even though videos and funds in the customer rehearsal are simulated. Use a private customer workspace and a controlled recipient for the first delivery check. The local rehearsal launcher leaves mail off.

## Set up the customer studio

1. Apply migration `20261221010000_studio_transactional_mail` before starting the new API and workers. Keep the storefront private during setup. Check that the [customer workspace](STUDIO_WORKSPACES.md) uses accounts, sandbox billing, rehearsal fulfilment and a standard offer. Start with `STUDIO_STOREFRONT=beta` and set a client limit in **Growth → Access**.
2. Configure the same settings on the API and scheduler using the host's secret store. Use a dedicated sender, disable email link tracking and avoid recording request bodies, URL fragments or cookies. Verify access to the sender domain and check the sender's spending and rate limits.
3. Confirm the scheduler is active. Approve a test application for an address you control. Check that the invitation arrives and opens on the exact studio origin. Accept, confirm the separate verification email and choose a password. Sign in again and check the saved brief. Use **Forgot your password?** in another browser and confirm that an old session no longer has access. Check the provider's activity for rejects or bounces. A successful queue handoff alone cannot establish inbox delivery.
4. Test an approved sandbox order. The notice opens **Orders** and requires sign-in. It contains no customer brief, media attachment or download credential. Marketing drafts, staff invitations, owner recovery and publication stay manual.

| Setting | Value |
| --- | --- |
| `STUDIO_PUBLIC_URL` | Exact HTTPS origin without a trailing slash, path, credentials or query |
| `STUDIO_MAIL_FROM` | Sender email address on the configured domain |
| `STUDIO_MAIL_API_KEY` | Server-only Resend sending key |
| `STUDIO_MAIL_LINK_SECRET` | Independent random secret for this workspace. Generate with `openssl rand -hex 32` and store it privately. Use 43–128 base64url characters. |

Leave the three mail settings unset to keep mail off. A partial setup prevents startup. Enabling mail also gates existing clients until they verify. A client returning to an existing session can request a link. Their next password login queues one if needed. Existing staff and client places remain intact.

## Access and capacity

- Invitations work once for up to 48 hours. Approval in **Growth → Access** and client invitations from **Team** queue email. The owner also gets a private link to share directly. Replacement invalidates the previous link.
- A new client has 24 hours to confirm before their place becomes available again. After that, verification and password recovery both check registration capacity and pause status. No funds are reserved for signup.
- Verification links last 30 minutes. Password recovery links last 20 minutes. Requests for the same purpose within a minute share the existing request. A replacement voids the previous link for that purpose. Opening a link alone makes no account changes.
- Confirming either link sets the password, verifies the address, invalidates both kinds of link and revokes previous sessions. The client signs in again. Expired, disabled and closed accounts cannot use the mail queue to regain access.

## Monitor and recover

Open **Growth → Access** as an owner. Pending counts unsent, unexpired messages. Delayed counts those waiting at least two minutes. Unconfirmed counts messages that have exhausted five attempts. Both are subsets of pending and can overlap. Expired records clear on the next mail sweep. These counters measure the queue, not inbox delivery.

The scheduler checks every 15 seconds and processes up to ten messages per sweep. Each attempt rechecks the recipient and current link or delivery state. Retries reuse the same message identifier and back off for 30, 60, 120 and 240 seconds. Delivery notices expire after 12 hours. The queue stores identifiers and a token digest. Addresses and message bodies stay out of the queue.

If pending messages accumulate, pause registration and check the scheduler, sender configuration, outbound HTTPS and provider activity. Repair the sender before requesting replacement links. A delivered file remains available in **Orders** if its notice fails. Rotating the secret or changing the origin invalidates verification and reset links. Revoke and reissue outstanding invitations separately. If mail is disabled, accounts created pending verification remain locked until email verification is restored. Keep an independent owner login available.

For offline regression coverage, run the mail transport unit suite and the studio access integration suite against a disposable test database. Both use local substitutes for delivery.
