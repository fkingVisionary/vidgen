# Rehearse the customer studio locally

Try both sides of a video order on one computer. The launcher runs the built dashboard, API, embedded worker and a new local PostgreSQL cluster. All accounts, balances and media are temporary. The worker makes marked test clips with synthetic sound. This exercise checks fulfilment and billing behaviour. It cannot establish artistic quality, production costs or live payment readiness.

The launcher leaves [client email](STUDIO_ACCOUNT_MAIL.md) off. Local invitation links are for manual testing.

## Prepare the machine

Use a non-root account on Linux or macOS with the repository's Node and pnpm versions. Install PostgreSQL server tools, FFmpeg with libx264 and AAC, FFprobe and a system font. Put `initdb`, `postgres`, `ffmpeg` and `ffprobe` on `PATH`. If your PostgreSQL tools live in a versioned directory, run `export PATH="$(pg_config --bindir):$PATH"` in that shell.

Build the checkout once, and rebuild after changing the API or dashboard. Use a clean development checkout with no live credentials. These preparation steps use the normal repository build tools.

```sh
pnpm install --frozen-lockfile
pnpm build
```

## Try both roles

From the repository root, run the following command.

```sh
pnpm studio:rehearsal
```

1. Open the printed local Orders URL in two separate browser profiles. A regular window and a private window work. Login cookies on the loopback address can be shared across ports, so use profiles separate from any other local studios.
2. Sign in with the temporary owner and buyer credentials shown in the terminal. The launcher accepted both invitations locally and put US$50 of test credit in the buyer account. Use fictional briefs only.
3. As the buyer, choose **Start a project** and request a standard 30-second sample. Confirm rights to the supplied materials and the US$18 reservation. The buyer has US$32 available, with US$18 held until approval or cancellation.
4. As the owner, try **Close intake** after acceptance. Watch the production slot and budget while the accepted order continues. Choose **Reopen intake** before placing another order. The worker checks for orders every 15 seconds. Each sample cut records US$0.40 of simulated production cost.
5. In the buyer browser, pause preview v1 at 0:05. Choose **Request changes**, **Mark current time**, add a note and a summary, then choose **Send feedback**. If playback fails while editing, **Reload preview** should keep both fields in the open form. If the connection drops during submission, retry the same notes in that form. A confirmed request uses one revision and keeps the original US$18 reserved.
6. On preview v2, tap **0:05** in **Latest feedback** to pause at the marked moment. Check the note against the new cut. The local clip illustrates feedback on a test panel. It does not perform a creative edit.
7. Approve the final preview and download the package twice. Expect a single US$18 settlement. A standard two-minute episode costs US$32 before any eligible sample credit. These short formats and prices are examples for this rehearsal.
8. Stop the launcher with Ctrl+C. It shuts down the API and database and removes its temporary directory. Downloads saved by your browser remain on your computer. Start again for fresh accounts.

For the [storefront and membership walkthrough](STUDIO_GROWTH.md), open the printed storefront URL in a signed-out profile. Run `pnpm studio:rehearsal --beta` for owner-approved invitations instead of open test registration.

## Customise a customer brief

In Projects choose **New project** and start a 30-second sample. In Story select **After dark**. Brand should keep your channel name and colours, switch to the cinematic illustration and show your opening title over the artwork. Try changing the framing, lettering and music. **Play motion** previews the camera instruction on the illustration when reduced motion is off. Under Creative direction you can also change the story structure, pacing, characters and exclusions.

In Voice open **Plan your 30 seconds**. Fill out Opening, Turn and Ending. Each change should immediately update the timed script below. Switch steps or reload and resume the draft. Verify the selections and timings on Review, then change one choice and check that its earlier value is gone. The choices travel as normal creative notes, with no extra charges or changes to pricing controls. The rehearsal uses synthetic footage, so check the brief itself for your instructions.

## Direct a storyboard sample

Open **Projects → Open storyboard studio** as the buyer. This route requires a customer workspace with accounts, sandbox billing and rehearsal fulfilment. The standard brief wizard is still available. Choose **30 sec** in the storyboard studio for this walkthrough.

1. In **Autopilot**, enter three fictional sentences in **Video brief**. Try “The ferry leaves before dawn. Fog hides the island. A lighthouse brings the captain home.” The local template uses up to three sentences and fills missing beats with prompts. Review the narration and edit it to fit. Source notes remain in the submitted order, separate from spoken lines. There is no web research or fact checking.
2. Pick YouTube for landscape, or Shorts, TikTok or Instagram Reels for portrait. In **Storyboard**, change one shot and the caption. In **Artwork**, try another illustration, change the accent and add a named host. Switch off that host for the middle shot. Check the player at 0, 10 and 20 seconds.
3. Use **Save as before**, change the host or title, then **Compare**. Seek across the transition and switch views. In **Voice**, try an accent, pace, music level and effect. Auditions use locally installed English speech and synthesised sounds. If the requested voice is unavailable, check the fallback notice. In **Editing**, test the opening and closing lines, type, captions and transitions.
4. In **Channel identities**, save a named identity and reapply it to another draft. Check the thumbnail, confirm an update and delete a spare entry. The account can hold eight identities. They omit scenes, titles, scripts, research and approvals. Reloading the same tab restores the separate draft for up to 12 hours if session storage is enabled. Signing out clears these drafts.
5. In **Director**, approve all seven stages in sequence. Change the script and check that script and later approvals reopen. Changing review mode or applying a different identity restarts the review. Approvals record creative choices only. They never reserve credit, authorise generation or replace media QA.
6. From **Final QA**, get the quote. On the order page, open **Submitted storyboard** and verify the chosen scene. **Remix this board** starts an independent draft. Confirm that the wallet changes only after the separate reservation step. An owner re-quote must retain rehearsal fulfilment. Follow the preview, revision and private delivery steps above.

The browser player illustrates the direction with preset art. The local worker produces a 30-second watermarked MP4 using simpler vector scenery, timed text, selected camera moves, transitions and synthetic test tones. Timestamped revisions get a marker. Private note text stays out of the clip. The worker does not synthesise the selected voice or apply free-form edit instructions.

## Plan an episode

Open **Projects → Open storyboard studio**. Choose **30 min**, then **Anthology**. The full outline is a silent timing preview. The **Trailer** tab keeps a separate 30-second, three-shot reference with device audio. The trailer does not set the price, order kind or length of the episode.

1. Under **Video length**, choose a preset or use **Other** for 1–120 whole minutes. **One story** uses the entire runtime. **Anthology** groups independent stories, **Chapters** divides one subject and **Countdown** counts down to the top entry.
2. Select 2–10 parts for a collection. Each part needs at least 10 seconds, so one minute holds at most six parts. A five-story, 30-minute anthology starts with six minutes per story. For an initial outline, put one title per line in the brief and optionally follow each with a vertical bar and synopsis.
3. Change a title, move a story and adjust its seconds. The other parts rebalance to keep the exact runtime. Skim at 60×, jump to a story and check the timestamp. Switch to one story and back to check that the earlier anthology survives. Only the active running order goes to the studio.
4. Save a comparison, change the duration and verify the timing changes. In Director mode, a changed running order reopens approvals. **Review episode** shows the running order separately from the trailer.
5. The local standard episode is two minutes. It uses the server's standard quote and eligibility checks. A different duration creates an unpriced request for studio review. It cannot reserve credit, occupy a production slot or start rendering. Current caps can prevent an owner from quoting a longer cut. **Remix this board** to request a separate shorter version without altering the first order.
6. A funded local episode uses timed, watermarked title cards and synthetic tones in the selected aspect ratio. The part titles appear in the film. Synopses, source notes and revision text stay out of the cards. Review the private clip before approving delivery.

### Write an episode and check the engine handoff

Use fictional titles and scripts. **Open episode script** edits each part independently. Change its illustration, reading pace or presenter and click a narration cue to seek the outline. **Balance timing** moves only spare seconds from other parts, respecting their own estimated reads and ten-second minimums. If the script needs more time overall, change the length explicitly or trim it. The shared limit is 120,000 UTF-16 code units.

**Chapters**, **Script**, **Captions** and **WebVTT** download local drafts. **Review episode** has a separate opt-in for including estimated SRT and WebVTT files with approved private delivery. A remix requires fresh consent. Missing narration produces no cues. The delivery packager withholds the track if it detects private instructions in the submitted text. Review your own narration for sensitive details before opting in. The files use the renderer’s caption tools with estimated word timings. The watermarked rehearsal still plays tones.

For a single story or a valid named anthology, download **Engine plan .json**. It contains format, duration, ordered titles and seconds only. Treat titles as private. To save a real draft in a separate production studio, follow the [owner import steps](STUDIO_ENGINE_IMPORT.md). For a disposable local check, use a synthetic export and run the following command after building.

~~~sh
pnpm studio:rehearsal --engine-plan < engine-plan.json
~~~

The local check starts a separate disposable PostgreSQL cluster and calls the existing project or episode service. A film stops at **IDEA**. An anthology stops at **PITCHING** under a fictional channel guide, five or six stories over 25–35 minutes, with a US$5 test ceiling and US$1 per story. The engine pitch receives ordered titles and the total runtime. Individual part timings guide the rehearsal timeline. They do not override the production guide. Chapters and countdown remain rehearsal formats. The check requires zero jobs and provider calls and discards the cluster. A successful check grants no approval, reservation or spending authority.

Only separately accepted standard single-film briefs can use the native customer worker under its existing requirements. That worker rejects rehearsal boards. This check does not enable customer anthology production or change the creator studio.

### Check the camera, budget and opening frames

1. Open the episode script. Pick a framing and camera movement on one part. Compare it with a part left at the default. Rehearsals apply the selected crop and motion to the illustration layer, keeping the labels readable. The still shows the starting frame. Check movement during playback.
2. Look under the preview for the sandbox estimate. The request sends the duration, structure and part timings only. The server checks the active rehearsal offer, quote limits and available credit. Where a shorter standard offer fits, compare it and apply its timing. Titles and narration survive. Recheck any overrun warning. An estimate reserves nothing and the server checks the actual quote again at acceptance.
3. In **Review episode**, choose a part and **Preview opening frame**. The private renderer gets that title, timing and visual settings. It gets no script, other titles or presenter name. Approve each opening before final QA in Director mode. Autopilot permits optional checks. A title edit reopens that part. Changing the timing reopens the timeline. Checks stay in the draft tab and confer no spending authority. On an uncertain quote response retry the unchanged request.
4. On the saved episode order, use **Check production inputs** as its buyer or the owner. Compare the framing, movement, presenter and read times with the script. Try a second buyer and confirm access is refused. The report omits titles, raw narration, private instructions and model prompts.

The connected rehearsal prepares one opening of up to six seconds per part with the animation engine’s shot and scene schemas, its director review prompt and the first available caption cue. This validates the handoff without asking a model to judge the scene. The watermarked video uses rehearsal illustrations and tones. The separate static demo can show pre-rendered example frames only.

After building, run the episode browser check below. For a quicker offline regression check use the following command.

~~~sh
pnpm test apps/web/src/studio-preflight.test.ts apps/api/src/studio-opening.test.ts apps/api/src/order-studio-proof.test.ts
~~~

### Revise one part of a checked episode

Use a multi-part episode in the connected rehearsal sandbox with at least one included revision. Choose **Request changes → Change one part**, select a part and jump to its opening. Each submission below uses one included revision. A retry with the same request ID and identical settings returns the current order. Keep or explicitly discard any other unsent drafts before sending.

- **Artwork and camera** lets you select an illustration style, framing and movement. **Preview opening frame** shows the proposed picture without using a revision. Changing the selection clears the still. Send the change and check the result at the same cut. The rehearsal uses preset illustrations and the native opening planner.
- **Edit narration** loads the authorised script and pace for the current version. Edit the text or pace. The estimated read must fit the existing part, and the episode retains its 120,000-character limit. Check the opening cues. Voice audition needs an installed local English voice. The private MP4 has synthetic tones, with short chimes near estimated cue starts for revised parts. Very close cues can share a chime. It contains no spoken script.
- **Show private script** follows the matching video and starts hidden on each new version. Seek with **First cue**, **Previous cue** and **Next cue**. Check a gap for stale text. Caption files still require the original opt-in and privacy checks. Previous feedback, research and synopsis text are screened before captions are packaged. Reviewers can see the full script only through the authenticated order. Compact project polls omit narration.

The worker replays the buyer’s revisions on a copy of the quoted board. It verifies the previous private master against its order, version, run, asset, size and checksum. A visual edit copies the picture loops for unaffected parts and refreshes the selected card and version label. A script change copies the entire video stream. Cards show the last visual revision, and the MP4 title identifies the timing guide version. The guide uses the same caption clock as review and delivery. Every assembled episode passes through full media QA and a fresh buyer approval. Previous previews close when feedback is accepted. The original credit reservation stays in place until approval or cancellation.

The owner sees the revision type, duration and simulated cost. Each change uses the part duration times the rehearsal rate, rounded up once to a whole cent. At US$0.80 per minute, a 60-second rehearsal plus two edits of the same 22-second part costs US$1.40 in total. A missing or corrupted source stops production. Pending amounts continue to count against the limits. No paid voice or image provider runs.

With a disposable loopback TEST_DATABASE_URL and mock providers, verify both edit orders, cost limits and recovery using the integration and browser checks.

~~~sh
pnpm test apps/api/src/order-cue-audio.test.ts apps/web/src/studio-creator.test.ts apps/web/src/studio-review-script.test.ts
pnpm test:int apps/api/src/order-part-revision.int.test.ts
~~~

## Run the hands-off check

```sh
pnpm studio:rehearsal --check
```

The automated check exercises the same local studio and exits without printing credentials.

- Confirm the provider settings, worker, owner diagnostics and opening balance.
- Save a creative profile, copy it to a brief, submit that brief twice, verify a single order and reserve the buyer’s funds.
- Close intake. Check that the next brief is blocked while the accepted sample reaches media QA and review.
- Submit two simultaneous copies of the same timestamped request. Reject changed feedback under the same request ID, retire the first preview and verify that the second cut brings simulated production cost to US$0.80.
- Retry the original feedback after v2 arrives. Verify the latest version comes back, stale approval and extra revisions fail, and the same reservation and production slot remain in use.
- Approve v2 twice, compare both downloads with the revised preview byte for byte and check that the charge settled once.
- Rate the delivery, save an exclusion and verify that the original brief stays unchanged. Check client updates and daily owner totals.
- Confirm that billing checks are clear, the slot and unused budget are available again, then reopen intake.
- Approve a two-episode calendar, replay its approval and verify the sample credit without reserving more money. Open and resolve a rights request.
- Create a separate client through the storefront, verify its campaign and channel plan, start and cancel a membership, and check that a repeated request only funds the wallet once.
- Trigger the emergency stop, reject a stale resume and verify that clearing the stop leaves both controls paused.

## Check an invite-only beta

After building the app, run the complete journey without signing in manually.

```sh
pnpm studio:rehearsal --check --beta
```

This starts a separate temporary customer studio. The automated buyer enters through the storefront with no account and no credit. The interactive `--beta` demo still includes a funded buyer for exploring the dashboard.

1. Submit a channel plan twice. Verify one waitlisted application, no contact opt-in and no access to orders before approval.
2. Have the owner issue and replace the local invitation. Confirm the old link fails, the replacement works once and the client receives the original plan with no access to the owner’s application list.
3. Quote a US$18 test sample. Reject an incorrect amount and an outdated quote version. Send two concurrent copies of the same top-up. Check that the wallet contains exactly US$18 and the order is still awaiting acceptance with no funds reserved.
4. Exercise the same rights, reservation, media QA, approval, delivery and support checks as the open rehearsal. The beta buyer ends with no remaining balance. The signed-out visitor cannot read the preview.
5. Admit a second client through the same beta process. Confirm their account cannot read the first client’s order, preview or final file. Exercise the membership, attribution and emergency stop checks.

Look for a single test settlement, removal of the temporary studio and a zero exit status. Both flag orders are supported. No invites are sent. The generated links, passwords and customer data stay within the local run.

Run `node --test scripts/studio-rehearsal.test.mjs` to cover both modes, isolation, invalid options and shutdown.

## Check the mobile buyer journey

After building, run the browser rehearsal separately from the API checks. It needs Python 3 with Playwright available in isolated mode (tested with 1.62.0) and an installed Chrome or Chromium with H.264 and AAC playback. The runner looks for `chromium` or `google-chrome` on PATH. For a different installation, set `STUDIO_REHEARSAL_CHROMIUM` to the absolute path of the trusted local executable. No browser download runs during the check.

```sh
python3 -I -c 'from playwright.sync_api import sync_playwright'
pnpm studio:rehearsal --check --beta --browser
```

Run the Director variant to test portrait framing, saved identity reuse, comparison, reopened approvals, draft recovery and the submitted storyboard through both cuts and delivery.

```sh
STUDIO_REHEARSAL_BOARD=1 pnpm studio:rehearsal --check --beta --browser
```

Run the episode variant separately to verify a five-story, 30-minute proposal on mobile. It checks the first story boundary at six minutes and confirms that an over-budget owner quote fails with no hold or capacity change. It tests private script recovery, downloads the engine plan and remixes the order into a two-minute rehearsal. A 60-word relaxed read moves the first cut from 24 to 33 seconds. Check **Before cut**, **At cut** and **After cut** on the actual player at 32.5, 33 and 33.5 seconds. The server uses the renderer’s frame sampling positions. These are human review aids. They do not certify continuity. The disposable episode offer includes two revisions for this check. Change part two to a botanical close-up and jump to 0:33 in preview v2. Try an overlong rewrite, then send a shorter one. In v3, check the new lines and the previous and next cue buttons. The buyer keeps a single US$32 test hold, and the owner sees US$0.30 for each 22-second edit. After approval the check verifies the matching chapter, both updated caption files and denial on sign-out. It also pitches the original synthetic running order through the native episode service in a separate disposable cluster.

```sh
STUDIO_REHEARSAL_EPISODE=1 pnpm studio:rehearsal --check --beta --browser
```

The launcher creates a fresh loopback studio with the usual mock providers and spending caps. The browser uses separate temporary owner and customer profiles at 360 and 320 CSS pixels. It receives a disposable login through a private pipe. It accepts no target URL and reports only the failed stage on error.

1. Check the owner home opens the command centre. Open the account menu, return focus with Escape and navigate to Orders. Apply, approve in Access and recover the saved brief after one interrupted request. Check that the customer cannot read Growth.
2. Close intake while the top-up confirmation is open. Confirm that the server refuses funding, the wallet stays empty and no production slot is taken. Reopen intake, fund the exact shortfall and confirm rights before reserving US$18.
3. Mark a scene, reload the preview after a playback error and retry feedback after a connection failure. Check that the notes survive, the retry uses the same request ID and the next preview consumes one revision.
4. Approve v2, compare two downloads and verify one settlement, zero remaining holds and US$0.80 of simulated production cost.
5. Sign out from a second customer tab. Both tabs must remove private delivery links and return to sign-in. A fresh download request must fail while the separate owner profile stays signed in.

Expect a mobile verification message, removal of the temporary studio and a zero exit status. This checks Chromium at mobile widths. Physical devices and other browser engines still need separate testing. Browsers without BroadcastChannel fall back to the existing visibility and periodic session checks.

## Isolation and limits

- The launcher chooses fresh ports on `127.0.0.1`, generates database credentials and applies migrations to its own cluster. It accepts no existing database URL or provider configuration. It runs the API from an empty working directory and uses a temporary Prisma configuration to avoid loading a checkout's `.env`.
- All nine providers are mocks, including storage and publishing. There is no external checkout or video upload. Per-request, per-order and monthly simulated ceilings are US$2, US$5 and US$20. One accepted order can be active at a time.
- Use the runner locally on a trusted development computer. Keep the terminal private. The service runs over loopback HTTP. Avoid forwarding its ports or sharing the test credentials.
- A forced kill or machine crash can interrupt cleanup. If that happens, identify the rehearsal's own processes and temporary directory under the operating system's temp folder before removing anything. Each run creates its own directory beginning with `studio-rehearsal-`.
- See [order automation](ORDER_AUTOMATION.md) for the distinction between rehearsal and native generation. Enabling native generation elsewhere can incur real charges even with test funds.

## Inspect the technical master report

Each newly checked automatic cut now carries a versioned technical QA receipt
in its existing production row. On the private preview or final delivery open
**Technical master check**. It shows the measured dimensions, runtime, decoded
frame count, track timing difference, codec, audio channels/sample rate, LUFS
and true peak. The receipt refers to the same checksum and size as the private
delivery; neither the checksum nor any storage locator is returned in the
report. Other buyers, signed-out visitors and superseded preview versions do
not have access. Older cuts without this receipt show that no detailed check
is available; a missing report never creates a new approval.

The independent media gate still verifies the complete saved MP4, scans
picture and audio, and blocks sustained black video, frozen footage, silent
audio, track mismatch and corrupt masters. It also refuses non-H.264 8-bit
4:2:0 picture, non-AAC audio and more than two audio channels: an MP4 that
decodes on the worker does not necessarily play on a buyer's phone. Blocking
timed findings include the first detected position in the private studio hold
reason. The player offers up to the first twelve shorter picture/audio notes
in timestamp order; **Inspect moment** pauses half a second before the note.
The owner and buyer can check such moments in context without a new render.
The report also highlights the existing −14 LUFS and −1 dBTP warning targets;
these level notices and short spans are review notes, not extra hard gates.

This is a technical check from the original decoding pass, not a claim of
visual continuity, narration accuracy, content sync, or creative quality.
The buyer's own approval and the real engine's independent production gates
are unchanged. In rehearsal the report describes the local marked test film,
not generated artwork or speech. No additional paid provider call is needed.
