# Selling the studio as a service: design and options

Date: 2026-12-18. Status: SAAS-0, a design only. Nothing in it is built, bought or changed on production. The owner
asked (2026-12-18): "I think this system is also going to end up being a SAAS subscription service aswell where
people can pay us the credits plus a % or a flat rate or something per video and a monthly subscription". The
decisions it needs are in §8. Figures marked *measured* come from the ledger (`provider_calls`) and the render logs;
the rest are estimates and say so.

## 1. What a customer would buy

A finished, researched story video for their own YouTube channel. They give a topic. The system researches it and
cites its sources. It writes the script, narrates it, and draws an original cartoon cast and sets in the channel's
look. It stages and animates every shot, adds music, sound effects and captions, and makes the thumbnail and
description. The customer approves the video before it is published to their channel. Everything the pilot does for
Say What?, sold to other channels.

That is not what the cheap tools sell. Their entry plans are about US$17–49 a month, and they work out at roughly
US$0.30–2 a video. They mostly cut AI pictures or stock clips to a voice-over, often as shorts (sources at the end;
vendor pages and comparison sites, checked 2026-12-18). At our cost per video (§2) we cannot compete on price with
them. We would sell on what they do not do: research with sources, an original animated cast, a narrator, and a
video checked shot by shot by the system itself.

## 2. What a video costs us

| | US$ | Basis |
|---|---|---|
| Research, story, script, storyboard (story 1) | ≈ 14.60 | *measured* (COSTS.md Part 4), before batch mode; research reads are now half price |
| Narration | ≈ 0.60 of plan credits | 7,315 characters; on the paid voice plan this comes out of its monthly credits |
| Render, story 1's fourth | 23.80 | *measured*; Opus called directly for US$8.80 of it, as the batch route was down |
| Render, story 1's fifth (running now) | to come | measured when it ends; drawings so far about US$0.035 a picture |
| **One 8-minute story, today** | **≈ 25–35** | **about US$3–4.50 a finished minute** |

Fixed monthly costs on top: the server (Railway; to measure from its bill), the voice plan (ElevenLabs Creator:
US$22 a month for 121,000 credits, about 15 stories' narration; more customers need a larger plan), storage, and card
fees (about 3% a payment).

Time is a cost too. A render takes about 5 hours today, most of it drawing one picture at a time, and the server runs
one job at a time (`WORKER_CONCURRENCY` 1). That is about 4–5 videos a day on today's set-up.

## 3. What the system already has

- **A ledger of every paid call** (`provider_calls`), with the vendor's own charge where the vendor gives one. This
  is what usage billing needs: a customer's bill can be built from their videos' rows.
- **Spending ceilings checked before every paid call**: each render's ceiling and each episode's cap. These become
  holds on a customer's credit, so no video can cost more than its customer has paid for.
- **Channels as separate brands**, each with its own guide, cast, voice, music and YouTube connection.
- **Approval gates** (autonomy levels, Gate 1 and Gate 2). A customer would approve their own topics and videos.
- **A job queue that can run on more workers** (rows taken with `FOR UPDATE SKIP LOCKED`).

## 4. What must be built before taking anyone's money

| # | Gap | Size | Today |
|---|---|---|---|
| 1 | Accounts and workspaces: sign-up and log-in, a workspace that owns its channels, every page, query and file kept to its workspace, tests that no one sees another's work | large | one shared password for the whole app (`apps/api/src/auth.ts`) |
| 2 | Billing: Stripe customers and subscriptions, a credit ledger (hold the ceiling when a job starts, charge what it spent, give back the rest), receipts, tax (GST, VAT), credit returned automatically when a render fails for our reasons | large | none |
| 3 | Self-serve channel set-up: a choice of ready-made looks, narrators and voices, the customer's own name and logo, with checks that no one copies another channel's characters | large | Say What?'s look, mascot and guide were made by hand and approved by the owner |
| 4 | Capacity: a fair queue across customers, drawing several pictures at once (KI-687) with the ceiling still safe, more render workers | medium to large | one job at a time; about 5 hours a video |
| 5 | YouTube for outside users: Google's app verification for the upload permission before customers connect their channels; uploads have their own allowance of 100 a day for the whole app, and more needs Google's compliance audit | medium | each channel already connects its own YouTube account |
| 6 | Customer pages: what each video cost, what is left of their credit, failure alerts, deleting their data | medium | the owner's dashboard only |
| 7 | Legal and business (the owner, with a lawyer): terms of service, privacy policy, who answers for what a video says, the AI disclosure YouTube asks for, a company and GST | owner | none |
| 8 | Suppliers' terms for serving other people: ElevenLabs (commercial use comes with paid plans; serving many customers likely needs a larger plan), Runware and Seedream, Anthropic, Tavily, and the music (Lud and Schlatt's tracks carry CC BY, which allows this with the credit, KI-621) | owner, checked by me | checked for the owner's own channel only |

## 5. Ways to charge

Take a video's cost as about US$30 (§2) and card fees as about 3%.

- **A. Our cost plus a percentage, plus a monthly fee.** The customer pays what their video cost us, plus, say, 50 to
  100%, plus a platform fee. We never lose money on a video and the ledger already has the numbers. But no customer
  knows the price before they start, and a video that needed many redraws costs them more.
- **B. A flat price per video (or per finished minute).** Simple to sell. We carry the risk of a costly video, so
  video length is capped and the render ceiling stays on.
- **C. A monthly plan with videos included, and extra videos at a flat price** (what most of the market, ElevenLabs
  included, does). Steady monthly income, a price the customer knows, and the ceilings make sure an included video
  never costs us more than we set. Unused videos expire or roll over for one month.
- **D. Customers bring their own supplier keys and pay a monthly fee.** No spending risk for us, but hard for a
  non-technical customer to set up, and we lose control of quality (a cheaper picture model, a free voice plan).

What it takes to keep a healthy margin (illustration, not proposed prices): at US$30 a video, keeping 60% after costs
needs about US$75 a video. So a plan with two videos a month would sit around US$150, and one with five around
US$350. These prices are far above the slideshow tools, so the product must be sold as premium. They are also why
cutting the cost of a video (COST-3) matters: at US$20 a video the same margin needs US$50.

**Recommended: C.** Videos included in a monthly plan, extra videos at a flat price. Credits are counted in videos of
a set length, not in dollars, so a customer never sees our supplier costs. The ceiling machinery is already built,
and it gives the most predictable income.

## 6. How it would be built

- **Workspace** (new table) owns channels; a `User` belongs to one or more workspaces with a role (owner, editor).
  Most rows already reach a channel (cast, ideas, episodes, media; projects through `channelId`, which can be
  empty today, so a project with no channel gets a workspace of its own), so few tables need a new column. Each
  service scopes by the channel's workspace in one place, not route by route.
- **Log-in**: email with a magic link or password, sessions in a cookie; the owner's shared password retired after.
- **Credit ledger** (new, append-only): grant (a subscription period or a top-up), hold (a job's ceiling), settle
  (the ledger's actual spend), release (the rest), refund (a failed render). A workspace's balance is the sum. The
  episode cap and render ceiling read the balance, never more.
- **Stripe** for subscriptions, top-ups and tax. Its webhooks grant credits, and no card details ever reach our
  server.
- **Media storage** under a workspace prefix, and media links checked against the viewer's workspace.
- **The owner's own channels** move into the owner's workspace with nothing else changed, so Say What? keeps working
  throughout.

## 7. In what order

1. **Now (no spend, no change to production):** this design; the owner picks how to charge; render 5 measured for the
   real cost of a video; cost cuts that keep quality (COST-3).
2. **After the pilot is finished and published:** accounts and workspaces, invite-only; 2 or 3 friendly testers on
   ready-made looks, invoiced by hand. This changes the architecture, so it needs the owner's approval first.
3. **Then:** Stripe billing with credits, self-serve sign-up, a small set of ready-made looks. Needs the owner's
   Stripe account and the legal pages.
4. **Then:** capacity (several pictures at once, more workers), Google's verification and audit, a public launch.

The pilot comes first. It is the proof of the quality customers would pay for, and building both at once would slow
it down.

## 8. Decisions for the owner

1. **How to charge**: A, B, C or D (§5). Recommended: C.
2. **When**: start building accounts after the pilot is published (recommended), or now alongside it.
3. **Business and legal** (§4, row 7): theirs, with a lawyer, before the first paying customer.

## Sources

- Faceless video tools' prices (vendor-run or comparison pages; read 2026-12-18; to check on each vendor's own page
  before setting prices):
  - https://reelforgeai.io/compare/faceless-video-generators
  - https://faceless.so/use-cases/cheap-ai-video-generator
  - https://techyorker.com/how-much-do-ai-video-generators-cost-for-youtube-creators-pricing-compared-november/
  - https://creatify.ai/blog/invideo-pricing-(2026)-plans-credits-and-what-you-ll-actually-pay
- YouTube uploads: https://developers.google.com/youtube/v3/determine_quota_cost (videos.insert: its own allowance of
  100 a day per project, 1 unit each) and https://developers.google.com/youtube/v3/guides/quota_and_compliance_audits
  (more than the default needs an audit; uploads from unverified projects are not held private). Read 2026-12-18.
- ElevenLabs plans and licence: KI-633 (https://elevenlabs.io/pricing).
