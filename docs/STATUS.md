# Status: what exists, honestly

Last updated: 2026-12-11 06:27 (UTC). KI-774 is live at `ec383ae` (deployed 06:25 UTC while nothing was rendering; no database change, the channel's guide versions unchanged, the media self-test passed). Nothing in the episode changes until the next render.

Before that, 2026-12-11 06:22 (UTC). KI-774 is fixed in code on staging, for the next deploy. A person's spot in a room was set in their first shot there, before anyone knew who would join them later, so a later shot where others walked on beside them could have to shuffle them over at the cut; and when a shot had no room for everyone, nobody was spaced at all, so people stood inside each other (render 4's SH044: the phone analyst and two masked men). Now the system builds the story, notes whoever a later shot had to move, and builds it again with those people standing in the right place from their first shot. When a shot truly has no room, everyone is squeezed evenly a little past the usual limit, and the shot says by how much. On render 4 (no spend): nine people in seven shots now start where they are needed; SH044's overlaps went from 4.9% and 10.4% of the frame to 0.9% each; a masked man's jump at one cut went from 7.0% to 2.2%, and the pilot's 1.7% jump is gone. One trade-off, logged as KI-775: in SH043 the narrator's presenter beat needs the left of the frame, so the analyst stands right of it, and in SH044 he must move over to fit the two masked men. He now moves at that cut, as the narrator leaves. An overlap reads worse than a move at a cut, so the move is kept. The continuity count stays at 21.

Before that, 2026-12-11 05:46 (UTC). KI-771 and KI-772 are live at `5ba8539` (deployed 05:42 UTC while nothing was rendering; no database change, the channel's guide versions unchanged, the media self-test passed). Nothing in the episode changes until the next render.

Before that, 2026-12-11 05:40 (UTC). KI-772 is fixed in code on staging, for the next deploy. When someone has to leave before a cut, the system picks the side they walk off by, but it picked it before the spacing moved people, so some walked off straight through one or two others (render 4's newspaper reader walked through both robbers in SH064; two people in SH022 walked through each other). Now the side is picked where everyone finally stands, and two people leaving together go one each way. On render 4 (no spend) all eight such walk-offs now cross no one; nothing else changed apart from one camera move of 1.3% of the frame. The reader in SH064 now leaves past the narrator's corner instead.

Before that, 2026-12-11 05:30 (UTC). KI-771 is fixed in code on staging, for the next deploy. The spacing used to treat everyone in a shot as if they were all on stage at once, so a shot where two robbers leave the vault before a member of staff comes in looked too crowded to space at all, and a robber was left standing 9.3% of the frame into the member of staff beside them (render 4's SH058). Now only people who are on stage at the same time are kept apart. On render 4 (no spend) that overlap is gone, the robbers stand a little further right in the vault's later shots, and the continuity faults went from 20 to 21 (a copy of a masked man whose head moves 1.6% at one cut). Found and logged: a walk-off side is chosen before the spacing moves people, so someone can walk off through others (KI-772, next), and keeping people in frame measures a standing figure rather than the drawing (KI-773).

Before that, 2026-12-11 04:59 (UTC). KI-769 is fixed and LIVE at `27a23f5` (deployed 04:56 UTC while nothing rendered; no migration, the seed left the guide versions as they were, the media self-test passed). Whenever something had to be cleared from the narrator's corner, the system also re-spread everyone in the shot by a standard figure's width, which undid the careful spacing and nudged people who were nowhere near the corner, sometimes into the person beside them. Now only whoever is moved out of the corner pushes the next person along, no closer than they stood, and no one else moves. On render 4 (no spend) five shots no longer nudge anyone (by up to 0.7% of the frame), the continuity faults are unchanged at 20 and all 107 corners stay clear. Found and logged: the spacing allows a hair more overlap for a pose drawn leaning toward its neighbour (KI-770; 0.3% in SH068).

Before that, 2026-12-11 04:41 (UTC). KI-768 is fixed and LIVE at `94c0727` (deployed 04:40 UTC while nothing rendered; no migration, the seed left the guide versions as they were, the media self-test passed). When someone turns round, the drawing used to swing sideways under their head to keep the head still, which could push it into the person beside them: render 4's officer in SH103 reached 1.2% of the frame into the newspaper reader. Now a turn keeps the head still only as far as the people beside allow, and otherwise lets the drawing turn about its middle; where neither is clear of everyone, it takes the fairest point between the two, never worse than either. Render 4 rebuilt (no spend): the officer's overlap is gone, one pair in the crowded SH044 went from 8.9% to 4.9%, and the continuity faults are unchanged at 20. Found and logged: clearing the narrator's corner spreads everyone by a standing figure's width rather than their own, which moved a member of the depot's staff in SH068 0.7% of the frame for no reason (KI-769).

Before that, 2026-12-11 04:13 (UTC). KI-767 is fixed and LIVE at `e152eea` (deployed 04:11 UTC while nothing rendered; no migration, the seed left the guide versions as they were, the media self-test passed): people drawn from one drawing in a shot (two robbers, two of the depot's staff) now each keep their own spot, pose and facing at a cut within one place. The system remembered a place's people by their drawing, so two of them stood on one spot (render 4's pilot and two masked men on the roof, two staff in the vault) or were forgotten. Now each is remembered by where they stand and matched across the cut. The spacing also changed: it never moves someone already standing there to give a newcomer room to breathe, and where a wider pose to come leaves no room for everyone, the shot is spaced by its own poses rather than leaving people on top of each other. On story 1's render 4 (no spend) the continuity faults at cuts within one place went from 138 to 20; the two jumps left among people the check can tell apart are 1.7% and 1.4% of the frame, where they were 18.5% and 11.4%. Found and logged: a turn added after the spacing can widen a drawing slightly into its neighbour (KI-768).

Before that, 2026-12-11 03:16 (UTC). KI-760 is fixed and LIVE at `247c698` (deployed 03:14 UTC while nothing rendered; no migration, the seed left the guide versions as they were, the media self-test passed): the narrator's presenter beats no longer move anyone at a cut within one place. A beat sets him beside the action, so its shot had to be staged to make room for him, and its people and camera jumped at its cuts to the shots of the same place around it. Now, where a beat needs that room, the scenes are built again with the room kept clear through the beat's visit to the place (the shots of it before the beat, cutaways of up to two shots between), so the people already stand where the beat needs them. On story 1's render 4 with its 5 beats (no spend), the faults among people the continuity check can tell apart went from 8 to 4 and its camera jumps from 4 to none: the same as with no beats at all. A note that said a camera was eased when it had not moved is fixed too. Two more were found and logged while checking: a place's light can change at a straight cut within it (KI-765), and props are not followed across such a cut (KI-766).

Before that, 2026-12-11 02:35 (UTC). KI-761 to KI-764 are fixed and KI-760 narrowed, LIVE at `9e368ee` (deployed 02:34 UTC while nothing rendered; no migration, the seed left the guide versions as they were, the media self-test passed): a cut within one place now keeps the picture and its people as they were. Story 1's render 4, rebuilt with the narrator's corner, still jumped at such cuts: the camera moved where his corner or keeping everyone in the frame eased it (22 cuts), people moved where his corner or a wider pose in a later shot pushed them (10), and people came on at another size (15: the choreographer sets each shot's heights on its own) or in another pose (43); and 45 shots opened with a frame or a few of another framing before their first beat. Now every stage shot is built with his corner clear, whether or not he is on screen in it, so his coming and going moves no one; a cut whose framing a later step eased is joined (the shot opens on the last one's framing and moves on, or the last one ends on this one's, or both meet between the two or wider), each way kept only if it holds everyone as before, with nothing new in his corner or under the captions; a shot opens on its first camera beat and its people's first poses; whoever is already there comes on in the pose they were last seen in there and at their size there; and a place's people are spaced once, with room for the poses they take in its later shots. The continuity check also names a change of size or pose. On render 4 rebuilt with his corner, its faults among people the check can tell apart went from 91 to 4, all in shots that draw one person twice (243 to 138 counting those), and its 107 corners stay clear. A shot he steps aside for no longer plays as staged: its people stand right of his corner too. Left: his presenter beats (KI-760), and heads that move less than 1.25% of the frame at three cuts (KI-764). Checked: typecheck clean; 288 unit files, 5,148 tests passed, 5 skipped (27 new); twelve integration files passed (the narrator job, the sound effects, the Say What? look bench, the stage render, the animation render, the look bench with its anchors, cast defects and never-blank checks, the narrator's judge, and the narrator's and the sets' frame renders).

Before that, 2026-12-11 01:10 (UTC). KI-740 and KI-736 are LIVE at `89459db` (deployed 00:59 UTC while nothing rendered; no migration, the seed left the guide versions as they were, the media self-test passed): no one vanishes, moves or turns round at a straight cut within one place. Story 1's render 4 cut 19 times from a room with someone in it to the same room without them, popped everyone in again at each cut, and turned people round where someone new came on beside them. Now whoever the next shot of a place does not open on walks off before the cut, out the side with fewer people in the way (standing up first if seated or kneeling); whoever is still there keeps their spot and the way they faced, and the newcomers make room; and everyone faces the action, turning round where that changes (walking on facing the way they walk and turning to the group as they arrive). An exit timed too late to be over by such a cut is brought forward (KI-729, narrowed). A new 'continuity' check, information only, measures what is left on the scenes as rendered and says so on each scene's row: on render 4 rebuilt from its own drawings without the narrator, the faults among people it can tell apart went from 73 to 10 (all of them: 156 to 90, most of what is left being two people drawn from one drawing in a shot). With the narrator on, his corner still moves people and the camera at such cuts (33 faults; KI-760, next). Checked: typecheck clean; 287 unit files, 5,121 tests passed, 5 skipped (32 new); eight integration files passed (the narrator job, the sound effects, the Say What? look bench, the stage render, the animation render, the look bench, the narrator's judge and the narrator's frame render).

Before that, 2026-12-10 23:26 (UTC). KI-735 is LIVE at `fb34f52` (deployed 23:26 UTC while nothing rendered; no migration, the seed left the guide versions as they were, the media self-test passed): a person's head now stays where it was when their pose changes within a shot. The picture model puts the head in a different place across each pose's picture (an arm flung out, a sack swung aboard), and the stage stood every pose on the person's one spot, so the head slid sideways at each change (story 1's hand-made cut fixed this by padding 26 of its drawings by hand). The render now measures where each drawing's head is and moves each later pose sideways by the difference, so the head stays put and the body moves under it; a cut back to the same place opens with the head where the last shot left it. On story 1's three worst pose changes, drawn by the real renderer, the head moved 30 to 35 px of a 960-wide frame before and 0 after. Checked: typecheck clean; 286 unit files, 5,089 tests passed, 5 skipped (12 new); integration: the narrator job, the Say What? look bench and the two-shot render passed.

Before that, 2026-12-10 22:50 (UTC). KI-743 is LIVE at `76f35e8` (deployed 22:48 UTC while nothing rendered; no migration, the seed left the guide versions as they were, the media self-test passed): staging now keeps the sets' lines off the narrator's antennae and head, as story 1's hand-made cut did by hand. Once his time on screen is planned, every tenth frame he is on screen in is scored against the set's picture with his own outline; each run of one place's shots has its camera moved a little where that takes lines off him (never cutting someone more at the frame's edge, putting a head or hands under the captions, bringing anyone nearer him, or turning a cut within a place into a jump), and he stands a little higher, lower or to the right in his corner, per run of shots, where the lines touch him least. On story 1's round 10 cut, whose cameras were already moved by the cut's own solve, it moved 64 more shots' cameras, chose 47 places for him and took the score over its limits from 2,180 to 1,693, in 28 s for the story (the job's later builds of the same scenes take 0.1 s). Each moved shot's notes say what moved and why, and the render's narrator progress line gives the totals. What the cut also did by hand, shifting a set's picture apart from its people and painting a line out of a set, is not in the system (KI-759, open). Checked: typecheck clean; 285 unit files, 5,077 tests passed, 5 skipped (new: the score, his outline and the solver, 21 tests); integration: the narrator through the render job (the check ran in it and reported its totals), the Say What? seed and its modes, and the narrator's frame render, 62 tests passed. Nothing was spent.

Before that, 2026-12-10 21:35 (UTC). KI-739 is LIVE at `0c3448d` (deployed 21:26 UTC while nothing rendered; no migration, the seed left the guide versions as they were, the media self-test passed): nothing the story needs seen is left under the burned captions (KI-739). The choreographer is told where they are (x 0.25–0.75, y 0.71–0.93 for Say What?): objects rest on a table top or on the floor right of x 0.80 with the people to their left, and a seated, kneeling or crouching person sits there too. Once a scene is staged and its camera is final, code sets down a resting prop that is still under them at the nearest spot clear of them all through the shot (along its floor or onto a table top of its set; never in the narrator's corner, behind a person or on another prop; a short slide, or a drop from above the picture, moved whole along its own line). What is left is a new staging rule, `captions`: the shot is staged again once with the reason, and what still breaks it is in the render's checks and named to the owner by the Judge. On render 4's staging, offline, it found the 22 scenes the cut's own check found, and code moves 7 of their props clear; in the rest people stood where the object would go, which the new line prevents. Checked: typecheck clean; 282 unit files, 5,056 tests passed, 5 skipped; integration: 105 files passed (the animation, judge and episode-media modules and the whole API; the narrator's render once a dropped object that lands under the captions is moved by code, not re-staged). Nothing was spent.

Before that, 2026-12-10 20:05 (UTC). Story 1's round 10 cut was rendered again in full (7:54, its sound and burned captions, 720p for the phone), checked on frames of every fixed shot in the finished file, and sent to the owner at 19:42 UTC. KI-757 and KI-758 are LIVE at `c31848e` (deployed 19:59 UTC while nothing rendered; no migration, the seed left the guide versions as they were, the media self-test passed): the narrator never steps aside for one shot alone in the middle of a place (a step-aside he must take is held to the nearer change of place, within the profile's 15 s; one he may take is not taken), and a person coming in from a side settles on their place without sliding past it. Checked: typecheck clean; 281 unit files, 5,043 tests passed, 5 skipped; six integration files (the narrator, the stage and narrator renders, the narrator's frame render, the Say What? story through the render job, the render), 24 tests passed. Nothing was spent.

Before that, 2026-12-10 19:30 (UTC). KI-756 is LIVE at `77de7b3` (deployed 18:42 UTC while nothing rendered): the narrator's corner actions are never placed across a cut of the picture. Story 1's hand-made cut, round 10: four fresh reviewers looked at all 122 shots again. Fixed in the cut: three shots whose camera ran past the set at an edge (their end framings dropped), two robbers who stood at the frame's edge cut off at the knees (left out of that shot), a robber drawn inside the ladder he climbs (he stands higher on its rungs), a bag tossed onto the roof that landed on the narrator's head, a worker who jumped along the hangar door as he came in (he is at the door as the shot opens), a depot worker who ran across the counting room and was seated in the basement too soon after, within one shot (she leaves sooner), props and set lines on the narrator's head in five shots (the framing moves a little), an officer drawn too large, and a slow pan that brought a judge up against the narrator (the pan is shorter). Each fix was checked on stills of the shot, and the whole cut by three checks: no straight cut within a place is a jump (63 such cuts, none), no camera shows past the set (none), and continuity (14 notes, all judged in earlier rounds). Two findings were the system's and are open: the narrator stepped aside for exactly one shot between two shots of the same roof, which read as him missing (KI-757; the cut keeps him on), and a person's entrance from a side overshoots their place and comes back (KI-758). Background lines still touch the narrator's antennae or head in a number of shots (KI-738). The full cut was rendered again with its sound and captions. Nothing was spent.

Before that, 2026-12-10 18:45 (UTC). Story 1's hand-made cut, round 9: four fresh reviewers looked at all 122 shots and every finding was fixed in the cut: the hangar crew no longer stand idle beside the suspected bomb, a robber is kept clear of the door handles, the office push-in and a sack's landing are re-timed, a door's seam is off a bald head, the night roof is no longer pink (it read as dusk), officers no longer walk on the spot, a half-squat that sat on nothing is a standing pose, and shoes stay in frame. The cameras of 70 shots end a little wider, tighter or to one side to take background lines off the narrator's antennae and head (the cut's tangent score 207,733 to 143,793), checked so that no cut within a place became a jump. The full cut was rendered again with its sound and burned captions (7:54, 720p for the phone). One finding was the system's: the narrator hopped just as the picture cut, which read as a jolt. KI-756, fixed in code on staging (LIVE at `77de7b3` since 18:42 UTC): his corner actions are never placed across a cut of the picture, nor within 200 ms of one. Checked: typecheck clean; 281 unit files, 5,037 tests passed, 5 skipped; the narrator's three integration files, 17 tests passed. Round 10 of the independent review is running. Nothing was spent.

Before that, 2026-12-10 17:45 (UTC). 4K-1, CTA-1 and 4K-2 (SW-055, the owner's words: "4k scaling and telling people to subscribe somewhere throughout the video generally in the first 30% I guess but not to early maybe after the first story") and T2 are LIVE at `75e8640` (deployed 17:21 UTC while nothing rendered; the seed gave Say What? guide v17 and moved two projects and the pilot episode to it). The same deploy's notes showed that the thumbnails' twenty costume drawings were never in the server's image (KI-755, fixed in the next deploy: the seed then registers them, with the owner's approval of THUMB-1's eight; COSTUME-2's twelve wait for the owner on the channel page). Say What?'s finished episodes are made in 4K: the assembly scales the joined picture to 3840×2160 before it burns the captions, so they are drawn at 2160p, and encodes it under a peak rate that keeps the file within one 4.5 GB upload (about 16.6 Mb/s for a 35-minute episode). On the phone the owner watches a light 1080p copy made from the master's own picture (about 2.8 Mb/s, against 13 to 17 for the master), on Watch and approve and on the episode's page, with one line saying so; approving uploads the 4K master (KI-751 fixed). The presenter asks viewers to subscribe once, in his own words, at the start of the first transition, straight after the first story: about a quarter of the way into a four-story episode. The frame's checks fail a frame with no ask, two asks or an ask anywhere else, and the Judge reads the transitions with it. Nothing is shown on screen (Say What? draws no words). The deploy's seed gave production's channel both as one new guide version (v17) and moved story 1 and the pilot episode to it; every other channel is unchanged. T2: a render spec can give the narrator a slightly different spot in his corner from shot to shot (moving only at a cut, held inside his corner); story 1's hand-made cut uses it to keep background lines off his antennae and head, and production's specs set none, so nothing they render changes (KI-743). Checked: typecheck clean; 281 unit files, 5,036 tests passed, 5 skipped (one timed out while the typecheck ran beside it and passed on its own); the full integration suite: 156 files, 1,233 tests passed, 2 skipped (157 files, one skipped as before). Open: KI-752 to KI-754. Nothing was spent.

Before that, 2026-12-10 12:25 (UTC): The hand-made cut of story 1 is in its eighth round of fixes, ahead of a fresh independent review of all 122 shots. The young officer in the office now stays where he stood while the other officer turns his back on him with the tip (his quick exit had slid him behind the other man's legs, KI-749). The narrator's corner was cleared again: the camera nudges were re-solved over every frame (the scored contact halved again); the set picture alone was shifted in 29 shots where every person, what they hold and every bubble stays in place on screen; the cabinet on the hangar's back wall, whose top ran along his head, was painted out of the set picture for the whole video; and the set shifts that brought a sliver in at an edge or slid a set piece behind someone were dropped (KI-743, KI-750). Five dissolves that showed someone or something twice are gone: the crews and the two officers carry their pose across the cut and change it as any pose changes, and three cuts that mark time passing dip through black (KI-746). The automatic checks are as before: the captions band (2 flags, both judged before), overlaps (4, different floors of the depot) and continuity (every flag judged). Nothing in production changed and nothing was spent. KI-744 to KI-750 were added.

Before that, 2026-12-10 08:10 (UTC): CUT-5 (KI-734 fixed) is LIVE at `0d12962` (deployed 08:04 UTC while nothing rendered): a straight cut to the same place that would change the framing only a little (under 1.3 times in zoom and under a quarter of the frame in aim) now opens on the last shot's framing, and the shot's own camera moves carry on from there; a plain change of framing is kept. Checked: typecheck clean; 279 unit files, 4,999 tests passed, 5 skipped; the animation module's integration tests, 25 files and 161 tests, passed. The hand-made cut of story 1 is in its sixth round: the lead is fixing every note of round 5's four independent reviewers (a bag that slid along the roof on its own, two robbers' heads touching, both people changing pose at once on one framing, toolboxes too small to see, a helicopter flying backwards) and an automatic check keeps background lines off the narrator's antennae and head, before a final independent check and the full render.

Before that, 2026-12-10 (UTC): CUT-4 (SW-054; KI-719 to KI-724 fixed; KI-714 to KI-718 and KI-725 to KI-742 open) is LIVE at `6feeacf` (deployed 2026-12-10 while nothing rendered). It makes what the hand-made cut of story 1 had to fix by hand the system's rules: a person comes on and goes off at a side, never through the set above them or the floor (KI-719); a thing in a thought bubble appears once the bubble has opened, and the bubble stays while it holds it (KI-720); a set painted as a cutaway on blank paper is caught by a free pixel check and painted again, told to reach every edge (KI-721; story 1's cash depot was a quarter white paper); QA 1.12 fails an empty raised hand where a pose names a held thing and gore nobody asked for, and checks props and sets for their own defects (KI-722); a retry is never told the thing it would draw again (KI-723); and who stands in each place is kept across cutaways, so people do not pop in again when the story comes back after a shot somewhere else (KI-724: 57 of the cut's scenes keep their people at the cut, not 44). Checked: typecheck clean; 278 unit files, 4,992 tests passed, 5 skipped; integration tests: 154 files passed, 1 skipped (1,225 tests passed, 2 skipped). The hand-made cut of story 1 is now 122 scenes; this round the technical lead measured every scene again at full size and fixed the getaway and the court (a callout for the GPS and the zip ties left in the helicopter, one design of GPS throughout, the gavel judge sized to his other shots, the clerk the same size walking as standing, the push-in on the prosecutor no longer slicing the judge, the appeal judges spaced). Four fresh independent reviewers then went through all 122 scenes again; the lead is fixing every note they made (round 6), with a new automatic check that keeps background lines off the narrator mascot's antennae and head, before a final independent check and the full render. KI-714 to KI-718 and KI-725 to KI-742 hold what the cut still placed by hand and the system does not do yet.

Before that, 2026-12-09 03:20 (UTC): CUT-3 (SW-053; KI-704 and KI-705 fixed, KI-707, KI-708 and KI-711 narrowed, KI-706, KI-709, KI-710, KI-712 and KI-713 open) is LIVE at `73120ca` (deployed 03:13 UTC while nothing rendered; the animation integration tests pass, 24 files, 159 tests). The owner stopped CUT-1 at its first scene: the masked man setting down the fake bombs in front of two calm hangar crew, his body over theirs. The choreographer now stages only who is there at that moment (a crime done in secret has no onlookers) and the look judge marks someone who would not be there and one person covering another at 4 at most (KI-704); a face or a mask drawn as a racial caricature is a drawing defect in both drawing checks, so every approved drawing is checked again once before it is used (render 4 had drawn one robber's balaclava as a black face with pale lips, KI-705); a prop can be a piece of the set laid over it with no shadow, so a closed door, a roof without its painted helicopter or a counter's front can stand in front of people (KI-707, KI-708); a person already standing at the cut no longer pops in. The hand-made cut of story 1 was re-staged shot by shot for free (117 scenes): only the people who were there, the pilot never masked in public, the robbers drawn without the fake boxes where they no longer carry them, the clock in the basement moving with the timeline, the court with its judge and clerk only. It was checked by me on every scene and goes to fresh independent reviewers, who see only the pictures, before the owner sees it. Left for drawings (render 5, about US$20, the owner's call): the pilot is drawn masked in all his pictures (KI-706), most robber poses hold the fake boxes (KI-710), no chainsaw or weapons, café furniture under the depot's pyramid, floodlights on in daylight. The episode has spent US$76.68 of US$160.

Before that, at 22:35 (UTC): CUT-1 and CUT-2 (SW-052). The owner watched render 4 and named five faults: people sitting on air, a helicopter in the office, the story cutting back to a generic office with two officials who are not its protagonists, people moving between shots, and too little variety. CUT-1 re-directed story 1 by hand from render 4's own drawings, sets and props, with no new spend: 112 scenes over the same narration and music (7 min 54 s), each staged where its action happens (the hangar 20 scenes, the counting centre 23, the depot roof 16, the task force base 8, the map 7, the depot yard 6, the forest 5, the court 9, and three short places), the review office 10 times and only for the review, the robbers and the police pilots on stage in their own shots, blocking kept within a place, only poses whose seat is drawn. It was rendered locally and sent to the owner. CUT-2 makes what the cut kept the system's rule: one set per place of the action and the event staged with the story's own people (KI-697), no vehicle in a room or twice in a set (KI-698, code), a seat drawn under every seated pose and checked (KI-699; approved drawings re-checked once at the next render, about US$0.25), blocking kept in a place (KI-700, code), base drawings empty-handed (KI-701). With STAGE-1b (people spaced by their drawings' real widths and kept off painted vehicles, KI-696), it is LIVE at `61751bf` (deployed 22:40 UTC while nothing rendered; the animation integration tests pass, 24 files, 159 tests, after one STAGE-1b expectation was updated). Typecheck clean; 278 unit files, 4,976 tests passed, 5 skipped. Open: pose drawings that drift from their person (KI-702), the plan's set and a protagonist flag (KI-703), places at a person's scale (KI-694), people facing the camera (KI-695). STAGE-1 is LIVE at `b15573a`.

Before that, at 21:20 (UTC): STAGE-1 (SW-051; KI-690 to KI-693 fixed) is built on staging and ships while nothing renders. It answers what story 1's render 4 still showed once its drawings were right: the same crew member twice side by side (52 of 107 scenes; now played by the crew's other member or left out), seated, kneeling and crouching people drawn at the standing height with heads up to twice the size (each pose now measured against the standing drawing and drawn at its share: 41 of render 4's poses at 0.71 to 0.94), people lost in the night grade (they now take 45% of it), and 25 scenes opening on an empty set (the first person now comes on at the cut). Checked by drawing eight of render 4's scenes again locally, before and after. Typecheck clean; 276 unit files, 4,949 tests passed, 5 skipped. Next (STAGE-1b): people spaced by their drawings' real widths and kept beside a large object rather than in front of it (37 of render 4's 284 look notes were about something covered), held objects, places at a person's scale (KI-694 to KI-696). The pilot is not at the bar yet (KI-689); a look bench run (cents, started by the owner) should test the staging before another render (about US$20).

Before that, at 05:40 (UTC): Story 1's render 4 (the first on Seedream 5.5) finished at 05:17 UTC after 4 h 58 min, for US$23.80 of its US$25 (AI US$9.14, pictures US$14.66; estimate US$12.12): 257 new library items, 8 missing after their checks, every scene re-staged once; its look check failed (102 of 103 scenes under 8; means: style 7.0, legibility 6.3, composition 5.8, on brief 5.4), better than render 3 but far from the bar, the faults now staging rather than drawing (KI-689). The episode has spent US$76.68 of US$160. KI-684 to KI-689 logged.

Before that, at 00:10 (UTC): The owner approved the render limit and the episode budget: `ANIMATION_MAX_COST_USD` is 25 on production (set while nothing ran; story 1's estimate, US$12.12 with 117 redraws, is no longer blocked); the episode budget, US$88 to US$160, is the owner's to change on the episode page.

Before that, at 23:55 (UTC): MODEL-2 is LIVE at `39b1fc4` (SW-050; KI-679 and KI-680 fixed; deployed 23:53 UTC while nothing rendered; typecheck clean; 275 unit files, 4,935 tests passed, 5 skipped; the full integration suite, 153 files, 1,220 tests passed before the last three were fixed, then those and the 12 files that use the render estimate, 79 tests, passed). The owner chose Seedream 5.5 after MODEL-1 (it passed 10 of 10 of story 1's pictures, the model in use 6) and a higher look bar. Say What?'s guide is v16 on production: `bytedance:seedream@5.5` and the look's pass mark 8; the episode and story 1 moved to it. Every approved picture drawn with the earlier model is drawn again, with its check, the first time a render asks for it. Story 1's estimate now counts them: 206 new pictures of which 117 are redrawn for the model, US$12.12, above the US$12 limit per render, so its next render is refused until the owner raises `ANIMATION_MAX_COST_USD` (asked: US$25) and the episode budget (US$88; asked: US$160). Production did not otherwise move: the episode is at SCRIPTING, story 1 voiced, US$52.89 of US$88 spent.

Before that, at 22:40 (UTC): MODEL-1, the drawing model comparison, is LIVE at `06f4913` (deployed while nothing rendered; typecheck clean; 275 unit files, 4,933 tests passed, 5 skipped, before the Runware tests were extended to 18; the comparison's 5 new integration tests and 49 tests of the library, render, sample, channel settings and look bench passed). The owner does not want story 1 rendered again while small drawing mistakes remain, and agreed to a better drawing model and a higher pass mark. "Compare drawing models" on Say What?'s channel page draws four of story 1's people (the crew member drawn with helicopters among them; one pose each, all using their hands) and two of its places with FLUX.2 [klein] 4B (in use), FLUX 3 Klein, FLUX 3.1 and Seedream 5.5, the way the library draws, once each, with the drawing check's verdict on each picture, in one grid; nothing in the library changes. The owner starts it (up to US$5, about US$3 expected). Production did not move: the episode is at SCRIPTING, story 1 voiced, US$52.89 of US$88 spent. Next: the owner's pick, then MODEL-2 (the switch as a new guide version, the look pass mark at 8, the library drawn again with the new model, a render budget the owner approves; KI-679).

Before that, at 21:20 (UTC): FIX-AT-SOURCE (SW-049; KI-670 to KI-674 fixed, KI-675 narrowed) is LIVE at `6f24ec3` (deployed 21:20 UTC while nothing rendered; typecheck clean; 275 unit files, 4,929 tests passed, 5 skipped; 31 integration files of the judge, the episodes and the render, 384 tests passed, after 8 render and look files, 37 tests). The owner's rule after story 1's third render (crew drawn with helicopters beside their heads, a pose with a third arm, see-through boxes in its first ten seconds): fix each fault at the step that makes it and render the video once. A person is painted alone and its QA (1.9) fails anything else drawn, counts hands arm by arm and looks at a body close-up. Approved people are checked again alone before a render uses them: one that fails is drawn again on the spot, or left out. The look judge now sees stills of every scene before any video: a drawing defect it names is checked on the drawing and drawn again then, failing scenes are re-staged once and only the changed scenes looked at again, and the video is rendered once (no second render). A finished render is never rendered again on its own: what is left goes to the owner, shot by shot. At the episode's final check, a fix that would render a story or the presenter's parts again waits for the owner at Gate 2. Story 1's fourth render starts from scratch (new checkpoint versions); its third cost US$9.41 of the US$12 cap. Production did not move on deploy.

Before that, at 17:11 (UTC): The KI-658 fix (L0-RETRY, SW-046) is LIVE at `3bf64da` (deployed 17:09 UTC while nothing rendered; typecheck clean; 274 unit files, 4,904 tests passed, 5 skipped; 21 episode integration files, 263 tests passed). At L0 the story's Autopilot does not act, so a story whose own step failed was escalated by nothing: its lane said "A step failed" and the episode listed it nowhere. It now says "Failed: try its narration again" (or its script, its storyboard plan, its animation), and Needs you lists it with the step that stopped (never its error) and a button to the page where it was started, where that page's Retry or Generate tries it again; the stall watch keeps that wait as the owner's instead of holding the episode as stalled. A failed research stays the episode's, and above L0 nothing changes. Production did not move on deploy.

Before that, at 16:50 (UTC): The KI-659 fix (SW-046) is LIVE at `c11bd38` (deployed 16:46 UTC while nothing rendered; typecheck clean; 274 unit files, 4,902 tests passed, 5 skipped; 21 episode integration files, 262 tests passed). Once a new storyboard is approved, the storyboard before it is superseded, and a story's lane and the Director's stall watch no longer read a render made of it as the story's animation, as the Director's segment marks already did: the pilot's story 1, voiced and planned again after its third render, says "Waits for you: start its animation" with a button in Needs you instead of "The Judge is watching the animation", and the owner's time before they start the render is never counted as a stall. The card's video is still the newest finished render. Production did not move on deploy: the episode is at SCRIPTING, held for the owner to watch story 1 (render 3), US$52.89 of US$88 spent, and its page reads as before (render 3 is still the newest finished render on story 1's card). Next: the owner upgrades ElevenLabs, re-voices story 1, plans a new storyboard (about US$3) and renders it (render 4), then watches it at Stop 2; the episode's budget (140 for four stories or 115 for three) before "Make the rest".

Before that, at 16:45 (UTC): PILOT-FIX-6 (SW-048; KI-646 and KI-649 fixed) is LIVE at `d67b19c` (deployed 16:30 UTC while nothing rendered; typecheck clean; 274 unit files, 4,901 tests passed, 5 skipped; 21 animation integration files, 148 tests passed). It readies story 1's fourth render. An actor the choreographer gives a character nobody has (story 1's courtroom judges and clerk, KI-649) is no longer dropped in silence: the shot goes back to the choreographer, in the precheck and in the look round's re-staging, with the keys it gave, the cast keys it may use instead and the extra people the render has left, and what still breaks it fails the render's new `cast` check for the Judge; a render may add one extra person per 25 choreographed shots, 2 to 6 (story 1: 5, was 2), counted across the render. On Say What? a chart, an infographic, a diagram or a timeline is a stage scene with the story's people, never a template with words (KI-646; story 1 has none). The look judge is told the narrator's question mark is part of the narrator, never words. Every Say What? render now starts from scratch (new checkpoint versions); story 1's third cost US$9.41 of its US$12 cap. Left open: KI-663 to KI-669. Production did not move on deploy: the episode is at SCRIPTING, held for the owner to watch story 1 (render 3), US$52.89 of US$88 spent, and its page reads as before. Next: the owner upgrades ElevenLabs, re-voices story 1, plans a new storyboard (about US$3) and renders it (render 4), then watches it at Stop 2; the episode's budget (140 for four stories or 115 for three) before "Make the rest".

Before that, at 16:05 (UTC): L0-STORIES (SW-046; KI-656 fixed) is LIVE at `0c6d0a5` (deployed 15:59 UTC while nothing rendered; typecheck clean; 273 unit files, 4,872 tests passed, 5 skipped; 21 episode integration files, 261 tests passed). At L0 nothing but the owner moves the episode's stories on, and each story now says so: its lane says the step that waits for them ("Waits for you: approve its script", "have it voiced", "plan its storyboard", "start its animation"), the episode's Needs you lists one item per story with a button that opens the page and tab where the step is done, and the Director's stall watch keeps such a wait as in progress instead of holding the episode every few minutes as if nothing moved. The episode's planned waits stay (the running order, the running time check, one render at a time), except for the story made first; a story kept from a render is done, story 1 included, whose storyboard was approved as a preview (found in review, `b058e9f`). At L1 and above nothing changes. Left open: KI-657 to KI-662. Production did not move on deploy: the episode is at SCRIPTING, held for the owner to watch story 1 (render 3), US$52.89 of US$88 spent, and its page reads as before (the hold in Needs you; story 1's lane "Waits for you: the episode is on hold over it"). Next: PILOT-FIX-6 before story 1's fourth render. Waiting on the owner: the ElevenLabs upgrade and the episode's budget.

Before that, at 14:55 (UTC): L0-FRAME (SW-046; KI-640 fixed) is LIVE at `2f09163` (deployed 14:51 UTC while nothing rendered; typecheck clean; 273 unit files, 4,850 tests passed, 5 skipped; 22 episode integration files, 263 tests passed). At L0 nothing but the owner moves the episode's frame (the presenter's lines) on, and the episode now says so: in PRODUCING it holds for the owner's step on the frame's own page, with a button that opens it: read and approve the presenter's lines (once what their checks found is fixed), have them voiced, approve the narration. Each hold clears itself once its step is done there (an approval on any of the episode's pages wakes the Director at once), and the next step's hold follows; at L1 and above nothing changes. Production did not move on deploy: the episode is at SCRIPTING, held for the owner to watch story 1 (render 3), US$52.89 of US$88 spent. Left open: KI-651 to KI-655. Next, before story 1's fourth render: PILOT-FIX-6 (KI-649: people the re-staging invented in render 3's courtroom, SH090 to SH097, are sent back to the choreographer instead of dropped; the narrator's own question mark is not words; KI-646: charts and timelines staged as scenes on Say What?). Waiting on the owner: the ElevenLabs upgrade and the episode's budget.

Before that, at 14:45 (UTC): PILOT-FIX-5 (SW-048; KI-634, KI-635 and KI-636 fixed) is LIVE at `70c4a7f` (deployed 14:42 UTC while nothing rendered; typecheck clean; 272 unit files, 4,828 tests passed, 5 skipped; 21 animation integration files, 148 tests passed). It answers what story 1's third render showed. Vehicles and big furniture are sized by what they are against an adult (a car or a "vehicle" 0.8 of an adult's height, a van 1.1, a bus or lorry 1.6, a helicopter 1.5) under a cap of their own, on the floor behind the people (KI-636); the look judge checks scale (`SCALE:` issues) and reports a vehicle drawn as another kind; the cast review sees the props on a sheet of their own against their names, so a prop drawn as the wrong kind (the library's `the-abandoned-bell-206-jetranger` is a picture of a car) is redrawn before the render. On Say What? a map shot is a scene in a painted map set with no words on it, the shot's people pointing the places out, and a map set that cannot be shown makes that shot the plain map template instead of stopping the render (the `maps` step, KI-635). A person the asset QA finds in the style anchor's clothes instead of the brief's is painted once without the anchor as its reference, clothes first, and a character in 5 or more shots gets one attempt more (KI-634). The owner can ask for labelled maps back (SW-048). Production did not move on deploy: the episode is at SCRIPTING with the stop to watch story 1 (render 3), US$52.89 of US$88 spent. The fixes show on story 1's fourth render; what they leave is KI-642 to KI-650. Waiting on the owner: the ElevenLabs upgrade (story 1 is then voiced again and rendered a fourth time) and the episode's budget (US$140 for four stories, or US$115 for three). L0-FRAME (KI-640) is next.

Before that, at 13:35 (UTC): L0-EP (SW-046; KI-615, KI-639 and KI-641 fixed) and BUDGET-1 (SW-047, KI-637 fixed) are LIVE at `3cdbc59` (deployed 13:28 UTC while nothing rendered; typecheck clean; 270 unit files, 4,780 tests passed, 5 skipped; 22 episode integration files, 267 tests passed). L0-EP: at L0 (Say What?) the episode follows the owner's own decisions instead of waiting for the Judge. A story's research approved on its page moves the running order on: the pilot's episode, held at COMMISSIONING since the owner approved story 1's research on its page (KI-639), goes on to SCRIPTING. The first story's approved script holds the other stories until the owner has read it ("read it before anything is voiced"), and its finished render holds the episode for the owner to watch ("Watch story 1"), with the Judge's advice beside it; voicing story 1 again on its page clears that stop, and its next render brings it back. A render the owner keeps at L0 is logged with the Judge's advice, not as one "the Judge would not pass" (KI-641). BUDGET-1: the episode page's cost card has "Change budget": the owner types a new cap (US$1 to US$1,000, never under what is spent and committed), logged as an event on the episode. On deploy, production's episode went on to SCRIPTING with story 1 voiced, and the stop to watch story 1 came up at 13:27:55 UTC on render 3 (`78caa7b7`) with the Judge's advice (ESCALATE); nothing was spent (US$52.89 of US$88). Story 1 is to be voiced again on a paid ElevenLabs plan (KI-633) and rendered a fourth time, so "Make the rest" waits for render 4. Waiting on the owner: the ElevenLabs upgrade, and the episode's budget (US$140 for four stories, or US$115 for three). PILOT-FIX-5b (KI-634: a person the asset QA finds in the style anchor's clothes is painted once without the anchor as its reference) is reviewed and merges with PILOT-FIX-5a (KI-635, KI-636) before render 4. L0-FRAME (KI-640, the frame at L0 asking the owner) is next.

Before that, at 12:30 (UTC): BATCH-1 is LIVE at `86f71cd` (deployed 12:14 UTC while nothing rendered). Story 1's third render (`78caa7b7`, 10:01 to 12:11 UTC, US$9.41 of its US$12 cap; its first attempt stopped halfway through the Remotion render with "got no response" and the automatic retry took its checkpoint and chunks, KI-631): most of the owner's defects are gone (no extra limbs, and the look review flagged none; no text cards; 17 shots the look review calls EMPTY, 36 before; boxes on the floor; the music under the whole story at its levels), but the look review still scores 71 of 107 shots under 6 (85 after its first look; re-staging 83 shots took 38 minutes and lifted about 14, KI-632), and it shows defects of its own: toy-sized cars that the look review never mentions (KI-636), the two map shots drawn as the documentary's white schematic with a heading on a channel that draws no words (KI-635), and a courtroom (SH089 to SH097, about 45 s) with one figure, because five people were rejected for wearing the style anchor's clothes (KI-634). No sound effects were made: the ElevenLabs account is on the Free plan (10,000 credits a month), all used, which also stops the narration of stories 2 to 4; the Free plan's audio may be used non-commercially with attribution only, so story 1's narration is to be made again on a paid plan before anything is public (KI-633). The episode: US$52.89 spent of its US$88 cap, US$58.51 committed; stories 2 to 4 are expected at about US$20 to US$25 each with BATCH-1 and remaking story 1 at about US$13, so about US$130 to US$140 for four stories or about US$115 for three; and nothing can raise an episode's cap (KI-637). Story 1 runs 7.9 minutes against its 5.5-minute target (KI-638). Asked the owner (12:25 UTC): upgrade the voice plan (Creator recommended: US$11 the first month, then US$22 a month, 121,000 credits, commercial use) and choose the cap (140 for four stories, 115 for three). In progress: BUDGET-1 (the owner sets an episode's cap), PILOT-FIX-5a (vehicles at real scale and a look review that checks scale; map shots staged by the channel's rules) and PILOT-FIX-5b (people lost to the anchor's clothes). Before that, at 11:45 (UTC). BATCH-1 (SW-044, the owner's yes) is built on staging, not yet deployed: the research reads and the render's stagings (the first staging of its sections, the staging rules' re-staging and the look review's) go through the AI's batch service at half the price of every token. A batch not answered within 60 minutes is cancelled, and what it did not answer is asked at the normal price; a job that restarts while a batch is out finds its requests by their ids and takes the answers, never sending them again; the ledger records each answer at the batch price as the call it is (its task and tokens). A batch is sent only when all of it fits under the job's ceiling at that price, and the render's estimate prices the staging at it. `AI_BATCH=off` asks everything as before. No migration. The checks: typecheck clean, 4,757 unit tests (268 files) and all 147 integration files (1,196 tests; 1 file and 2 tests skipped by their own conditions) passed. Open: no real batch is measured yet, its waits or its saving (KI-624); its limits are KI-625 to KI-630. Next: the owner's NEW render of story 1, as before; BATCH-1 ships on a deploy while nothing renders. Before that, at 09:25 (UTC). PILOT-FIX-4, COST-2 and MUSIC-2 are LIVE at `fce78a2` (deployed 09:16 UTC while nothing rendered). The release seed gave Say What? its music as guide v15 and moved 2 projects and 1 episode in progress to it: story 1 and the pilot episode are on v15. Story 1's render estimate on production: US$9.26 (the AI's calls US$7.98, 109 new pictures US$0.15, the sound effects at most about US$1.13) under its US$12 cap, all 28 of the Emporium's tracks eligible (14 before). Before the deploy, the checks: typecheck clean, 4,746 unit tests and every integration file passed; the sfx render's test now gives its MOCK narration sound where its words are, since music under the whole story cannot be set against the MOCK's silence (`docs/design/SOUND_EFFECTS.md`, Measured: the music 22.0 dB under the voice under speech and 14.5 between, as heard). Next: the owner makes a NEW render of story 1 with the fixes and the new music. Before that, at 08:35 (UTC). MUSIC-2 (SW-045, the owner's words: "the lud and schlatt music is all copyright free ... the video didn't really have adequate sound effects or music either"): story 1's second render could play only the Emporium's classical pieces, changed track 33 times in eight minutes, held music to at most 60% of the story, set the music 21 to 24 dB under the voice and let the duck under his words take it about 10 dB further (the guide's own figures never reached the mixer, KI-623), and never made 32 of its sound effects once the cap was spent. Built, shipping with PILOT-FIX-4 and COST-2 while nothing renders: the Emporium's originals play with the classical pieces; one track is held through each section of the story, under the whole of it; the music's levels are set as heard, with no duck on it, never closer than 18 dB under the voice while he talks and 8 dB in his pauses (the bed about 22 and 14), and the sound effects are measured against it as heard; a render holds back US$1 of its cap for its sound effects (KI-617). The deploy gives production's channel this music as guide v15 and moves story 1 and the pilot episode to it. Two old integration tests still expected the pilot's frame before SW-033's opening; they now expect it (no code change). Open: the music credit's CC BY link and edit note before Gate 2 (KI-621). Next (then): deploy, then the owner makes a NEW render of story 1 (up to US$12) with the fixes and the new music. Before that, at 07:10 (UTC). COST-2: story 1's US$43.10 measured (`docs/design/COSTS.md` Part 4): about US$27 made the video, about US$16 paid for repeats whose causes are fixed; the AI's calls are 90% of it, pictures 4%. A shot left with nobody because its people could not be drawn is no longer re-staged (KI-616; on story 1, 38 of 83 re-stagings). The owner chose batch mode for the research reads and the staging (SW-044, BATCH-1 next). Before that, at 06:30 (UTC): Story 1's second render (`0ab141bc`, 02:53 to 05:50 UTC) finished at its US$12 cap but failed its checks: a look score of about 4.1 of 10, 35 of its people rejected (lettered name cards and newspapers, group members drawn as crowds), and the look review called 36 shots EMPTY; two transitions played as text cards on black ("RECORD SCRATCH", "LET'S REWIND"); a car crossed the sky and boxes hung beside a hand; objects jumped from shot to shot. The owner watched it and asked that such defects be caught before the render, and that transitions play inside the scene. PILOT-FIX-4 answers it and ships with this commit while nothing renders: no lettered things on a person and one person per group member (KI-608, KI-609), no text cards on a channel that draws no words and transitions staged in the current scene (KI-610), a rejected person painted again once asked in other words (KI-611), a straight-moving prop on the floor or left out before the render (KI-612), an object set down kept in place from shot to shot and counted as the narration does (KI-613), and the picture check counting heads, arms, hands, legs and eyes (KI-614). Open: Stop 2 at L0 (KI-615), re-stages of empty shots (KI-616), look-alike members (KI-619), and story 1's spend: US$43.10 against a US$16 share, the episode at US$43.48 of US$88 (KI-620). Next: the owner makes a NEW render of story 1 (up to US$12). Before that, 2026-12-07 02:45 (UTC). MODERN-1 is LIVE since `48bb040`. The owner's first draw (US$0.04) kept 3 people; all 3 places were rejected for having a person in them (KI-607: a place was asked for in the look's figure words, with no reference). Fixed on staging, shipping now: a place sample is drawn as a story's set is (a style swatch of the set anchor, "nobody is in the place"). Next: the owner taps "Draw more samples", picks one person and one place (a one-time style sample for the channel, not a story's cast), then makes a NEW render of story 1 (not Retry, whose budget already holds the failed render's spend). Before that, 2026-12-07 02:00 (UTC). The pilot's story 1 render failed (2026-12-07 01:06 UTC, after about 1 h 40 min and about US$6): 44 of its 107 shots could not be shown, mostly because its 2009 sets were drawn against the channel's 17th-century anchors and came out as candlelit rooms (KI-437), and the art director's plan had been cut short (KI-598) so its sets were derived from the shots. PILOT-FIX-3's render part (KI-597 to KI-599) is LIVE since `32c4a55`, with `STORYBOARD_MAX_COST_USD` at 12. Built on staging, shipping next: MODERN-1 (SW-043, the owner's choice): a channel page block, "Modern look", draws people and places of today in the channel's style for cents; the owner picks one of each, which makes a new guide version that story 1 moves to; a story of the last 50 years is then drawn with them, every older story with the channel's anchors. With it: a style-only set's prompt says nobody and no lettering (KI-600) and the place check answers for plain backdrops (KI-601). Next: the owner picks the pair, then story 1 is rendered again (about US$8, about 2 hours). Before that, 2026-12-06 23:45 (UTC). The pilot's story 1 was rendering (script, narration and storyboard v3 approved by the owner). LIVE since `8254ef1`: PILOT-FIX-3's storyboard part (a long story's beats planned a section at a time, KI-594; one-tap "Fix the blocking findings" on the storyboard's QA tab, KI-595; spoken competing versions on Say What?, KI-596). On staging, shipping once the render ends: KI-597 (an over-long text field clipped, not a failed call), KI-598 (the art director's budget scales with the shots) and KI-599 (a hop given as { at } is read). `STORYBOARD_MAX_COST_USD` is set to 12 on production (the owner, 2026-12-06), in force from that deploy. Before that, LIVE since the 2026-12-06 deploy of staging `02a6cef`: ERA-1 (story eras, SW-036), COSTUME-2, RESUME-1 (a render resumes from its stored chunks, KI-23), LEARN-0 (owner decisions recorded, SW-037), LABEL-1 (no corner tag on Say What?, faces and clothes agree, SW-039; group members drawn before it are redrawn once, KI-455), PILOT-SAFE-1 (one story first, with two stops for the owner, SW-040), PILOT-FIX-1, CAPS-1 (one caption look readable on a phone, SW-041; Stop 2 plays a captioned preview), COST-1 (prompt caching; docs/design/COSTS.md) and NARR-2 (the narrator pops up from the bottom edge and takes part, the owner's option B, SW-042). The seed gives production's channel the eras, the spoken labels, the caption look and the narrator modes as new guide versions on top of v9. `ANIMATION_MAX_COST_USD` is 12 (the owner, 2026-12-06); the pilot's cap stays US$66. Before it, 2026-12-05 23:40 (UTC). LIVE since `5c99183` (22:41 UTC): NARR-1, SOUND-2, TITLE-1, INTRO-1 and INTEG-2, SOUND-3 and THUMB-1; the deploy gave Say What? guide v7 (sound: meaning-first effects, heard 20 dB under the voice), v8 (the title-flash opening, SW-033) and v9 (thumbnails, SW-035). On staging, not yet live: ERA-1 (story eras per channel, SW-036), which ships while no render runs. PILOT-FIX-2 is live since `14ed9c4`. PILOT-FIX is live since `ea4d237`. PILOT-DRY is live since `e85d788`. SCENE-2 (SW-032) is live since `056d573`. V4 is live since `d280da7`. SCENE-1 (SW-031) is live since `7438239`; the deploy gave Say What? guide v6. Since `b966229` production
gained A5b2 and A5b3 (the EpisodeDirector from the running order through narration, pictures, assembly, the
episode's final check and Gate 2 to the upload, with the pilot fixed private), SAMPLE-1 (a 30-second sample of a
channel's look and voice, made from its page) and SFX-1 (subtle sound effects in Say What?'s story mix, as guide
v5). Before that: PRES-3/5/6 (the narrator on screen, guide v4), OPS-1, PITCH-1, V3 and the before-Start warning.
Also live: TOPICS-1 (topic
ideas, generated per channel, in a dropdown on New video) and V5 (Watch and approve: Gate 2 for episodes, the pilot fixed private).
SCENE-1 (SW-031, guide v6) answers the owner's notes on the first real sample: people in every story shot, no
floating words, props on the floor or a table or held, a living and larger narrator partly off the frame edge,
livelier lip-sync on the voice's character timings, captions that keep punctuation and break at sentence ends and
cuts, and code checks before the render that send a failing shot back to restage. V4 makes an episode's page a
progress view the owner can watch from a phone (each story's step, spend and player, the presenter's parts, the
running order, runtime and cost against the cap), and stops Home offering an episode's story as a film (KI-377).
SCENE-2 (SW-032) makes the pilot match the sample: the lively mouth on the voice's character times in every Say
What? render including the cold open and presenter, one narrator size across the episode, and a staging check that
still fails after one re-render held for the owner rather than passed.
PILOT-DRY rehearsed the 3-story pilot from Find stories to Gate 2 through the real server, worker, Director and
renderer, on mocks and scripted content (the app's MOCK model cannot write a script good enough to pass). It found
six places the pilot would have stopped without telling the owner and fixed each with a test: a story's own
escalation, names left by the pronunciation pass, a render the Judge will not pass (KI-360), a story over its share
of the budget (now "Give it more"), the next story not starting after a render, and a stall hold that said "error".
Approve is refused in plain words on a server with no publishing client, and episode captions keep the narration's
punctuation. Run D took 2 h 03 min on 4 CPUs (about 6.5 to 7 h estimated on production, mostly model, voice and
picture work at concurrency 1) and recorded US$7.63 at list prices, a floor, not a forecast. It leaves KI-365 to
KI-372 open; scripts/rehearsal/ holds the kit.
PILOT-FIX closes what the owner would meet on the pilot's day: Resume offers "Resume at L1, as before the pause"
(the owner's choice; a pause still drops to L0), the episode page says when its channel is paused or at L0, New
video shows the expected cost before Start (about US$50 for 3 stories from the Autopilot's step estimates, labelled
an estimate; the cap stays US$66) and the page shows committed and expected while it runs, "Stop this episode"
cancels queued work and starts nothing more (running work finishes; refused from Gate 2), and a failed step is named
without its raw error. KI-365, KI-366, KI-367, KI-369, KI-371, KI-278 and KI-300 are fixed; KI-380 to KI-383 open.
PILOT-FIX-2 shows, beside each name the pronunciation pass leaves for the owner, the pass's own proposal, how sure it
was in words and a one-tap "Use this" (Needs you opens the names directly); a stopped episode's job that fails is
not tried again; a render never lists music as flagged when the channel has none; Gate 2's failed upload is said in
plain words; and the episode's QA warns when the captions end no sentence. KI-370, KI-380, KI-381 and KI-383 are
fixed; KI-384 and KI-385 open.
The Stage 1 audit (at `fe2d081`) wrote the first version.
Live since `5c99183`: Say What?'s opening (SW-033, INTRO-1) is a 3-5 s title flash that reads the
episode's title as its words animate in, with whooshes, impacts and a sting and a cast from the episode's stories
running off (TITLE-1, drawn by the frame render), then a 15-25 s intro that spoils no story; the narrator changes
face by a blink cut and pose by a squash, never a fade (NARR-1, SW-034); and the story mix has more sound-effect
flair in the narrator's pauses, never over a word (SOUND-2). On deploy the seed gives production's channel, at
guide v6, the flair as v7 and the opening as v8 (KI-387, fixed in INTEG-2); an episode pitched on an earlier
version keeps its teaser.

Related docs:
- [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md): the plan.
- [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md): readiness stage by stage.
- [KNOWN_ISSUES.md](KNOWN_ISSUES.md): bugs and risks.
- [DECISIONS.md](DECISIONS.md): decisions.
- [design/ANTHOLOGY_EPISODES.md](design/ANTHOLOGY_EPISODES.md): the anthology episode design (Stage 4).
- [design/STUDIO_DASHBOARD_AND_CHANNELS.md](design/STUDIO_DASHBOARD_AND_CHANNELS.md): the dashboard and
  many-channels design, with its eight audits.
- [channels/SAY_WHAT.md](channels/SAY_WHAT.md): the Say What? channel bible.

ARCHITECTURE.md has the Stage 2A channel-profile sections, but its header
still describes V1 (KNOWN_ISSUES KI-96).

## Where things stand (2026-12-05 UTC)

**Production.**
- Railway: one app service and PostgreSQL, behind Basic auth. It runs
  the SCENE-2 merge once deployed. `DISPLAY_FX_RATE=1.45` is set, so the dashboard shows "about
  A$X" beside each US-dollar amount.
- Episodes are on (`EPISODES_ENABLED` true since 2026-12-05 03:58 UTC, with
  `QA_MODEL` set to a model none of the creators use; `EPISODES_AUTOPITCH`
  stays off, SW-028). The New video button is on Home, Making and the
  channel page. Nothing spends until the owner taps Start. An episode started
  now is made end to end (researched, scripted, ordered, narrated, drawn,
  assembled and checked) and then waits for the owner's Approve (Gate 2).
  The screen for that tap is V5 (live). Approve cannot upload until YouTube is
  connected: publishing is MOCK on production until `TOKEN_ENCRYPTION_KEY`
  is set and the channel's account is connected.
- The sample (SAMPLE-1): Channels → a channel → "Make a 30-second sample"
  renders a fixed story with the real voice, pictures and renderer, about
  $1-4 and 5-15 minutes. The owner made the first one on 2026-12-05; their
  notes (empty scenes, floating words, a still mascot, lips not following
  the words, a small narrator) became SCENE-1 (SW-031, guide v6). The pilot
  waits for a new sample on guide v6.
- Sound effects (SFX-1, SW-030): Say What?'s story renders get an ambience
  bed per place and a few spot effects, well under the voice, generated per
  render (`SFX_REUSE_ACROSS_VIDEOS` stays off until the owner confirms reuse
  under the provider's terms, KI-322). Guide v5 carries the setting; Say
  What?'s new projects and its sample use it.
- The autopilot is on (`AUTOPILOT_ENABLED`, seen in the boot log), but it
  moves only channels above L0. Say What? is at L0 until the owner sets L1 on
  its page; New video says so before Start (the stories of an episode started
  at L0 would wait for the owner at every step).
- The production render probe (OPS-1, 2026-12-05 02:49 UTC): 32 CPUs and
  30.5 GB. A 5-minute story renders in about 5 minutes; the 3-story pilot's
  renders take about 21 minutes in all (16 to 29).
- Say What? is seeded (Stage 3). It has the cartoon look and the narrator on
  screen as guide v4; the earlier versions are kept.
- The fold is done (SW-026). History & Economics is archived and folded into
  Say What?: it was Say What?'s placeholder name at the very beginning
  (SW-015). The Tulip Mania film is archived and is no longer the test
  subject: the owner's first real video is the pilot episode. Nothing was
  deleted, and both can be brought back.
- The owner approved higher ceilings: `STUDIO_MAX_VIDEO_COST_USD` is 16 and
  `ANIMATION_MAX_COST_USD` is 12 (5 from 2026-12-04; 12 from 2026-12-06, the
  owner's "Raise the limits", after COST-1's KI-500: a story render's estimate
  is about $4.40–10.50, above 5). The pilot's cap stays US$66. `VOICE_MAX_CHARACTERS` is unchanged at
  12000.

**What the owner asked for on 2026-12-04 and 2026-12-05.**
- One start-to-finish path for a video (SW-028): picking the stories and
  tapping Start is the Gate 1 go-ahead; nothing starts on its own before the
  pilot is out; the pilot goes out private, and from episode 2 Approve means
  public ("for now").
- To make an episode of about 5 stories and 30 minutes, or 3 to 5 to start
  the channel, chosen when starting; and to REQUEST topics and exact stories,
  not hope for similar ones. Done in the engine (A5b1 step 3, live): the
  pitch takes `stories` (3 to the format's maximum, 6 on Say What?), a
  `topic` (the episode's theme), `named` stories (each checked as real and
  documented and pinned first in the owner's order, or the owner is asked:
  keep looking, drop or swap) and a length inside the window for that count.
  The screen to do it from the phone is V3 (building).

**Building now (2026-12-05).**
- V3, New video: the sheet (count, length, topic, named stories, brief, the
  cap with A$, the YouTube connection line, "Find stories"), the episode's
  page (pick the stories, Start = Gate 1, then the six-step rail and a lane
  per story), the episode on Making and Home, Needs-you cards for "ready to
  pick" and for holds, and the episode routes behind `EPISODES_ENABLED`.
- A5b2: the Director from ORDERING through NARRATING and PRODUCING (running
  order and its Judge, runtime checks, narration release, segments,
  catalogue, frame script and frame render) to ASSEMBLING.
- A5b3, in parallel: ASSEMBLING, QA, packaging, FINAL, AWAITING_APPROVAL and
  Gate 2's "Not this one" routing; its end-to-end test is enabled once A5b2
  merges.

**Health at `d6a081d`.** Run by hand; there is no CI and no lint.
- The serial typecheck is clean.
- 3854 unit tests pass, in 205 files (5 skipped).
- A5b1's integration files and their neighbours (21 files) pass, run one at
  a time. One scheduler test checked a second tick before the first tick's
  idea batch was written; the test was fixed (`c6956ca`).
- PRES-3's integration files are being run one at a time.
- The dashboard builds.
- The last full integration run was at the A6 merge (`4c8c910`). No clean
  full integration run is recorded since; files are run one at a time at
  each merge.

**Owner actions outstanding.** The owner will do these later:
- The YouTube client is on Railway as `YT_CLIENT_ID` and `YT_CLIENT_SECRET`
  (a Google app shared with another project). From `e361283` the app reads
  those names as well as `YOUTUBE_CLIENT_*`, as a pair, never mixed.
- In the Google app: add the redirect
  `https://vidgen-production-28f7.up.railway.app/api/oauth/youtube/callback`,
  enable the YouTube Data API v3 and the YouTube Analytics API, and set the
  consent screen to "In production" (in testing, Google's grant lapses
  after 7 days).
- Add `TOKEN_ENCRYPTION_KEY` before connecting, so the stored grant is
  encrypted.
- Connect: Channels, Say What?, "Connect the publishing account", and choose
  the YouTube channel. Each studio channel holds its own grant, so one
  Google app serves several channels and projects.
- Verify the YouTube channel, so it may upload videos longer than 15
  minutes.

Until then nothing can be uploaded. Nothing is ever published without the
owner: Gate 2 is theirs.

**Stages 2A and 2B are done: every stage reads the channel's profile.**
A channel's guide is versioned, and a project pins the version it was made
under (2A). In 2B each stage was wired to it:
- **Research, story and script.** Focus areas, framing, research lens and
  sizes come from the profile. The script has a curiosity-documentary style,
  and fiction devices can be forbidden. A flagged critical fact error now
  survives revisions until a fact check clears it, and an unavailable fact
  checker blocks the gate.
- **Voice.** The channel's own voice ranks before the library default, and a
  channel can require it before anything is narrated.
- **Ideas and packaging.** Six commissioning criteria with bands, honest
  titles, a "pays off" check against approved claims, three thumbnail
  variants, and per-channel caps under the platform ceilings.
- **The Judge.** It now advises on every finished render even with the
  autopilot off. Rubrics follow the channel's stage presence and format.
- **Visuals.** The look, image model, look bar, render style, captions and
  storyboard family all come from the profile. The presenter is never
  painted. Bebas Neue and Montserrat are bundled, with a fail-loud font
  check.

Each stream was built, reviewed by an agent that had not built it, and
fixed before merging. The History & Economics prompts are unchanged, and
golden tests hold them.

**The real chain for a single film is as the Stage 1 audit found it:**
- On the project status machine, the chain is real up to
  STORYBOARD_APPROVED.
- The only real MP4 comes from the ANIMATION_RENDER side job.
- After a render come the Judge, the Packager, Gate 2 and the Publisher, but
  the project's status stays at STORYBOARD_APPROVED (KI-13).
- Discovery: the Ideas agent pitches, and a person approves at Gate 1.

**Defaults that keep it manual:**
- `AUTOPILOT_ENABLED=false`.
- `EPISODES_ENABLED=false` (and `EPISODES_AUTOPITCH=false`: with episodes on, only
  the owner pitches one).
- Every channel starts at autonomy L0. A paused or archived channel is
  treated as L0.
- L2 and L3 run as L1.

**Ceilings.** `STUDIO_MAX_VIDEO_COST_USD` and `ANIMATION_MAX_COST_USD` are
platform ceilings: $15 a video and $3 a render by default in code, $16 and
$5 on production. A channel can set lower caps in its profile, never higher
ones. Say What?'s profile caps a story at $16 and a five-story episode at
$110, so a three-story pilot is capped at $66. Production's
`VOICE_MAX_CHARACTERS=12000` should fit a 4–7 minute story by estimate; that
is unmeasured (KI-60).

**Say What?:**
- Committed:
  - the owner-approved vector brand set in `brand/say-what/` (SW-013), with
    regression tests that fail on any accidental change; the talking mouths
    (SW-014);
  - the anthology episode design;
  - Stage 3: the channel's configuration in code
    (`modules/channel/src/channels/say-what.ts`, held to the bible by a unit
    test) and the seed that puts it in the database on every deploy, with
    its brand files registered, its own voice bound and its presenter
    imported from the vector master. **Seeded on Railway on 2026-12-04**:
    guide v1, 45 brand files registered and stored, its voice family bound,
    its presenter imported.
- **The look.**
  - The first live look test failed (run `20261204T185906Z-4a758d`, $0.05
    of a $3 cap; scores 4, 2, 2, 1 and 6 against a pass mark of 6). It was
    on a realistic "graphic novel" look (KI-97, KI-103 to KI-107).
  - The owner then chose the jovial cut-out cartoon of the old channel's
    test render (SW-021).
  - LOOK2 (merged) gives Say What? that look as guide v2 with the two
    approved anchors. The anchors give style only: a set is asked for as
    its own place and checked for it. The cast acts (poses, pops, the
    insert card for a lone object). No frame is ever blank: a rejected set
    is painted again with the reasons, then its shot fails loudly. A lone
    object lands at its planned size. Open: KI-180 to KI-186.
  - The cartoon look's second live bench run scored 7, 8, 6, 5 and 5
    against the bar of 6: two shots under.
  - LOOK3 (merged at `fc6b9b3`, live with `e361283`) fixes what that run
    showed: chunky limbs (the stick build, checked against the anchor's
    proportions), crops at the frame's edge (actors whole in frame on every
    channel), the night and dusk tints (time-of-day grades that keep the
    pops), a floating drum (props held in the hand), a thought bubble with
    no thinker, the honesty tag on labels, and small drawing defects such as
    two pupils in one eye, which the cast check and the look judge catch,
    with the face enlarged, and have painted again automatically (SW-025).
    Open: KI-187 to KI-189 and KI-195 to KI-199.
  - **The third live bench run passed** (run `20261204T231729Z-7cadc9`,
    fresh, $0.10 of a $1 cap): 6, 8, 6, 7 and 6 against the bar of 6, every
    shot at or above it. The whole cast was painted again; one pose with a
    drawing defect was rejected and left out. The judge's remaining notes
    (a floating question mark, loose thought-bubble dots, a weak dusk grade,
    two figures drawn in more detail than the anchor, a figure hidden by a
    stage edge) are polish, not failures.
- **Stage 4, the anthology.** Everything below is behind `EPISODES_ENABLED`,
  tested on mock providers and scripted fakes only. Single films are
  unchanged. Merged:
  - A1: the episode schema, the contracts and `EPISODES_ENABLED`.
  - A2: the frame project path. An episode's connective script is its own
    project (`EPISODE_FRAME`), which keeps to its script and narration.
  - A3: the commissioning core. Code decides the COMMISSION gate from the
    Judge's criterion scores; the Judge never sees the pitch writer's
    scores.
  - A4: the themed pitch (`EPISODE_PITCH`: a theme and 6–8 candidate
    stories, an existence probe per story), the theme guard, Gate 1 as
    service methods, and channel isolation.
  - A4b: the guard hardened twice (SW-018). An owner's strike is the
    owner's to lift. A rejection is lifted only by a source a search
    finds, dated after the decision, about the story and not already
    known; an encyclopedia page never counts. The owner's brief on a pitch
    names stories to consider first and changes no rule (SW-017). At Gate
    1 the owner may put stories first, and the Director commissions by that
    order (SW-023). Open: KI-140 to KI-149.
  - A5a: the Director's foundations, as pure rules. The running order
    (opener, closer, pairs kept apart, eras spread) and the reading of the
    Judge's proposed order. The runtime checks against the format (TIGHTEN,
    DROP, ESCALATE). The committed-cost episode budget, with grants and
    REOPEN. The cost report, frozen when an episode is published.
  - A6: the Autopilot's episode rules. A lease in the database while it
    advances a project. The COMMISSION gate acted on by code's outcome
    (commission, one budget-checked further research round, or archive).
    Holds for a member whose episode is not ready for it. A story's cap
    plus its grants. One story render per episode at a time. A story ends
    at its segment: no packaging and no Gate 2 of its own. Before a member
    is narrated, one call decides its names (the pronunciation pass); what
    is left is one owner card per episode. A story's script is checked for
    standing on its own. Every escalation carries a short code. A single
    film's actions are frozen in a snapshot, unchanged but for that code.
    Open: KI-121 to KI-129.
  - B1 and B2: the FFmpeg primitives that join story segments, and streamed
    storage. The episode media self-test and the streamed storage probe run
    at every deploy and passed on production.
  - B3: the presenter, drawn only from the vector files and animated by a
    rig, with the clip template, the lower third and the logo sting.
  - B4: the episode script writer. It writes the cold open, the intro, the
    transitions and the conclusion from the stories' evidence; code checks
    every number, date and name, and that no part gives a payoff away.
  - B5: episode media (`modules/episode-media`). The member render variant
    (no title card, a first-shot fade, nothing burned in). Presenter sets
    painted under a dollar ceiling. Three stages for the frame project:
    `EPISODE_FRAME_RENDER` (each connective segment, re-rendered only when
    its inputs change), `EPISODE_ASSEMBLE` (one cut's master, SRT and VTT
    captions and chapters, streamed through storage) and `EPISODE_QA`
    (black, freeze, silence, loudness, true peak and sync checks, then a
    frame review on `QA_MODEL`, held to a price, a dollar ceiling and a
    frame cap; a review that does not answer blocks).
  - B6: packaging and publishing behind Gate 2. A cut gets five titles and
    three thumbnail ideas from one call; code drops any that cites a claim
    the episode never says (SW-005). Chapters and a proposed date.
    `approveEpisode` is the episode's Gate 2: the owner approves one named
    cut, and the upload sends exactly that, streamed from disk, never twice
    by itself (SW-022, KI-110). Withdrawing is refused once an upload has
    started.
  - Fixes after the merges: a budget stop leaves a new presenter set a
    DRAFT again, and the test fakes answer the place check (`a2a950e`). A
    rewind between the Autopilot's look and its start no longer raises a
    false "could not start" (`3c5adba`).
- **What Stage 4 still lacks.** No Director drives an episode (A5b). No
  route, inbox card or page shows one (A7, dashboard S7). The container does
  not register the episode stages. So nothing of an episode runs, even with
  the flag on. Nothing nudges the Director yet (KI-122).
- **The narrator on screen** (SW-024, SW-027). The owner wants the presenter
  on screen most of the time. The design is done and its defaults are set
  (SW-027). PRES-2 (merged at `2053732`) makes the renderer draw him in his
  corner whenever a render carries a narrator (a render without one is
  pixel-identical to before), with the captions inset; PRES-3 (the planner)
  and PRES-4 (the Judge's checks) are building. PRES-1 (merged) adds the contracts: the channel's narrator
  settings, the render spec's narrator block with its windows, and the
  zone, coverage and timing rules, in core (the presenter's render parts
  moved to a leaf module to break an import cycle). Nothing draws him in a
  story yet. Today he is on screen 0% of a
  single film and about 8% of an anthology episode.
- **Building now:** A5b1 (the EpisodeDirector's skeleton, to ORDERING): built
  and independently reviewed; the review confirmed the owner's three pilot
  stories reach Gate 1 and are commissioned as asked, and found one
  must-fix (with episodes on, the scheduler would pitch its own 5-story
  episode and block the owner's pitch: an off-by-default auto-pitch flag).
  A fix round is running. PRES-2 (the renderer draws the narrator).
- **Planned:** A5b2, A5b3, A7 and J (the end-to-end test), then the
  three-story pilot (SW-017): the Hanoi rat bounty (1902), Diocletian's
  price edict (301 AD) and the Kipper- und Wipperzeit (1620s). PRES-2 to
  PRES-6. Dashboard wave 2.

**The dashboard** ([design](design/STUDIO_DASHBOARD_AND_CHANNELS.md),
SW-019). Wave 1 is merged:
- S1, the brand board: a read-only Brand section on each channel page (the
  logo set, the mascot and its faces, the talking mouths, the palette, the
  fonts, the tagline), from the brand registry. Open: KI-150 to KI-156.
- S2, channel lifecycle: pause, archive (with "fold into") and bring back a
  channel, and archive a film. The server enforces it on every route that
  starts or spends; a paused channel's queued jobs wait. The look bench's
  channels are internal and hidden. One additive migration
  (`20261213090000_channel_lifecycle`). Open: KI-160 to KI-167.
- S3, the progress model: one pure function says where a film is (16 steps
  in 5 phases), how far along, what it waits on, since when and what it
  cost. `GET /api/productions`, `GET /api/projects/:id/progress` and
  `GET /api/progress/durations`. Open: KI-170 to KI-179.
- S4, the phone shell: five tabs (Home, Making, Channels, Money, More), a
  bottom bar on a phone and a rail on a desk; the Making board; the
  project page's step strip in place of the nine-stage grid; every page
  loaded lazily (KI-95 closed). Money and More are first versions. Open:
  KI-190 to KI-194.
- Wave 2: S11 (media a phone can play: ranged reads, a streaming media
  route with HEAD, served captions, one player) is merged at `4b88f28`, with
  its review's fixes (a Range header that could stall the server; a client
  that hangs up now stops the storage read). S5 (Needs-you on Home and an
  Activity feed) is built and reviewed; its fix round is running (Retry
  must ask before it spends). Then S6 (the story bank and the pitch form), S7 (the
  episode page), S8 (Gate 2 and Published), S9 (stops and holds), S10
  (Money), S12 and S13.
- The owner found the system overwhelming and asked for one visual path
  from start to finish. A design with phone mockups is done (not built):
  Home, New video, the video's own page (six plain steps, a lane per story,
  one "now" sentence, the cost against its cap), one step-in card, watch and
  approve, and the Making board. Its build packages (V1 to V7) reorder
  wave 2; they wait for the owner's yes and three decisions.

**Not verified live:** apart from the look bench runs above (paid image and
vision calls inside a hard cap), nothing built after the storyboard preview
of 2026-10-08 has a live provider run recorded here (see *NOT YET VERIFIED
LIVE* below). The episode media self-test and the streamed storage probe
run on production at every deploy and use no paid provider. No part of an
anthology episode has run on production.

**Milestones, newest first** (details in the table below and in `git log`):

| Date | Milestone |
|---|---|
| 2026-12-06 | LIVE at the deploy of staging `02a6cef`: ERA-1, COSTUME-2, RESUME-1, LEARN-0, LABEL-1 (with the KI-455 redraw), PILOT-SAFE-1, PILOT-FIX-1, CAPS-1 (with Stop 2's captioned preview), COST-1 and NARR-2 (SW-042) merged and verified together; `ANIMATION_MAX_COST_USD` 12. The pilot can start |
| 2026-12-05 (night) | LIVE at `5c99183` (22:41 UTC), with SOUND-3 and THUMB-1: NARR-1 (blink cuts, SW-034), SOUND-2 (flair, guide v7), TITLE-1 (the title flash) and INTRO-1 (the opening, SW-033, guide v8) merged and verified together; the seed gives the opening after the flair (KI-387) |
| 2026-12-04 (night) | The cartoon look's third live bench run passed (6, 8, 6, 7, 6 against 6). S11 (phone media) and PRES-2 (the renderer draws the narrator) merged at `2053732`. The owner said yes to the journey (SW-028); V1 building |
| 2026-12-04 (night) | LOOK3 (the cartoon look polished, drawing defects caught and repainted), PRES-1 (the narrator's contracts) and the YouTube client alias merged at `e361283`. A5b1 reviewed. The simple start-to-finish journey designed as phone mockups for the owner |
| 2026-12-04 (late) | Stage 4's A4b, A5a, A6, B5 and B6, LOOK2 (the cut-out cartoon look) and dashboard S1 to S4 merged at `3c5adba`. The fold done on production; the owner raised two ceilings. The cartoon look's second live bench run (7, 8, 6, 5, 5; LOOK3 begun). The narrator-on-screen design and its defaults (SW-027) |
| 2026-12-04 | Stage 4's commissioning core (A3), pitch, guard and Gate 1 (A4) and the look bench merged and deployed at `5686021`. The first live look test (failed the bar; LOOK2 begun). The dashboard and many-channels design, with eight audits |
| 2026-12-04 | Stage 3: the Say What? channel seeded on Railway (brand registry, voice, presenter). The talking mouths approved (SW-014) and merged. Stage 4's frame project path (A2). A story script's section revision of an unchecked version now has the whole script fact-checked (KI-02 follow-up). Stage 4's episode script writer (B4), merged and deployed at `14ff851` |
| 2026-12-03 | Stages 2A and 2B: versioned channel profiles, pinned per project, read by every stage. The Say What? vector brand set approved. The anthology episode design. Stage 4 begun: the episode schema, the FFmpeg episode primitives, streamed storage and the presenter rig |
| 2026-12-01 | The studio: Ideas agent and Gate 1 Inbox, Packager, Publisher. Writing built for retention; the 8-minute floor |
| 2026-11-30 | The Animation Engine (cut-out cartoon render, cast and music libraries, quality system); the Judge and the L1 autopilot; channel script styles |
| 2026-10-07 to 10-10 | Storyboard Engine V1, with a live preview of Tulip's opening |
| 2026-10-05 to 10-06 | Voice Engine V1 and saved voice profiles |
| 2026-10-05 | Script Engine 1.0, narrative refinement, Script Quality Rules, Writing Engine 2 |
| 2026-10-04 to 10-05 | Story mining and architecture, Story Engine 2.0, the revision loop |
| 2026-10-04 | Research, with its first live run |

## IMPLEMENTED (real, tested)

| Area | What | Evidence |
|---|---|---|
| Monorepo | pnpm workspaces, TypeScript 7 strict typecheck, shared tsconfig, pnpm catalog for shared versions | `pnpm typecheck` |
| Domain model | Status machine (26 statuses incl. VOICE_REVIEW and the STORYBOARD_APPROVED milestone, 7 transition kinds), pipeline table, side jobs (STORY_ANGLES, STORYBOARD_PREVIEW; ANIMATION_RENDER, an artifact side job that never moves the project), stage derivation, progress, available actions | `packages/core/src/*.test.ts` |
| Contracts | zod schemas: API inputs, story candidates and architecture (StoryCharacter, MythThread, StoryScores, StoryPackContent, StoryArchitectureContent), VoiceSettings, QaFindings, InfographicSpec (mandatory source, finite numbers, approximate flags, reference checks); the storyboard's (NarrationSpine, ShotTiming, ShotSpec, VisualCostEstimate, CostRollup, StoryboardContent, the edit operations, the treatment × class matrix and the other provider-neutral tables), the visual profile and the visual catalog contracts (ShotDirection is deprecated: `shots.direction` holds the ShotSpec) | `contracts.test.ts`, `contracts/storyboard.test.ts` |
| Cost math | Usage × rate card in micro-dollars, unpriced-usage reporting, exact sums | `cost.test.ts` |
| Database | Prisma 7 schema (72 tables, 69 enums), 35 migrations. The first twelve: initial; research engine; job checkpoint; story mining; story engine 2; story revisions; script engine; voice engine; writing engine 2; voice production; voice saved profiles; storyboard engine. Since then: image and music providers; animation library, renders, quality, cast redraw, QA rejects, pose identity, set surfaces; Judge and autopilot; the ANIMATION gate; channel script style; studio ideas; channel length default; video packages; publisher; channel profiles; project target follows format; studio commissioning; package variants; idea guide version; anthology enum values; anthology episodes; channel lifecycle (dashboard S2, additive). Not all are additive: `story_mining` renames enum values and a column, `storyboard_engine` casts a column type in place, and five cast migrations (`animation_quality` to `cast_set_surfaces`) retire existing cast rows. Migration folder names are ordering numbers, not dates (KNOWN_ISSUES KI-91). Also: timestamptz, UUIDv7, cascade rules, enum parity test vs core | `enum-parity.test.ts`, integration tests (`storyboard-migration.int.test.ts`: every earlier row unchanged across the in-place status cast, no drift); `20261006120000_voice_saved_profiles` and `20261007090000_storyboard_engine` are applied in production |
| Project service | Create (with master language version), enqueue, retry, approve/reject/flag (artifact version linked: dossier, story architecture, script, voice assembly, storyboard; a stale `artifactId` refused at every gate), rewind, restart a phase (rewind + enqueue), editor changes to story candidates, revise an architecture, explore angles (a side job that never moves the project), the storyboard's phase job and preview side job (one storyboard job at a time) and the STORYBOARD gate re-opened by an edit; row-locked transactions; audit events; stale-job protection | `project-service.int.test.ts`, `runner.int.test.ts`, `storyboard-service.int.test.ts` |
| Job system | Postgres queue (`SKIP LOCKED`), runner with concurrency, heartbeat, exponential backoff, non-retryable errors, abandoned-job recovery, shutdown release, provider-call ledger | `runner.int.test.ts` |
| API | Fastify: health, projects (list/create/detail by id or slug), jobs (enqueue/get/retry), approvals, rewind; zod validation; error mapping; Basic auth; security headers; static dashboard + SPA fallback; graceful shutdown | `app.int.test.ts`, `env.test.ts`, manual SIGTERM test |
| Dashboard shell | Since dashboard S4: five tabs (Home, Making, Channels, Money, More), a bottom bar below 768 px and a rail above it; every page loaded lazily (KI-95 fixed); Home is the inbox; the Making board reads `GET /api/productions`; the projects table is at `/projects`; the project page shows the sixteen-step strip (in place of the nine-stage grid), next actions, approval gate with notes, rewind, jobs with retry and results, cost, approvals and activity; Money and More are first versions; More > System says real or mock for each provider slot (the MOCK banner is gone: KI-09's dashboard half); a home-screen manifest and icon; live polling | `apps/web/src/making-plan.test.ts`; `vite build`; the earlier browser E2E (Playwright/Chromium) click-through |
| Brand board (dashboard S1) | A read-only Brand section on each channel page, from the brand registry: logos, mascot, faces, poses, views, talking mouths, palette, fonts, tagline. `GET /api/channels/:ref/brand`; the media route serves brand vectors and fonts only for registry rows, with a locked-down SVG policy | `apps/api/src/routes/brand.int.test.ts`, `modules/channel/src/brand-view.test.ts`, `apps/web/src/brand-plan.test.ts` |
| Channel lifecycle (dashboard S2) | Pause, archive (optionally folded into another channel) and bring back a channel; archive and bring back a film. Enforced on the server on every route that starts or spends, with one sentence per refusal (`packages/pipeline/src/holds.ts`); the queue skips a held channel's jobs; pausing or archiving sets L0. Every change recorded (`channel_status_changes`). Internal channels (the look bench's) are hidden from the owner's lists | `apps/api/src/channel-lifecycle.int.test.ts`; `apps/web/src/lifecycle-plan.test.ts` |
| Progress model (dashboard S3) | `deriveProgress` (`packages/core/src/production-progress.ts`): 16 steps in 5 phases, a percentage of machine time, exactly one "waiting on" answer, health, time left from measured durations, cost against the cap. `GET /api/productions`, `GET /api/projects/:id/progress`, `GET /api/progress/durations` | `production-progress.test.ts` (golden file), `modules/judge/src/progress/*.test.ts`, `apps/api/src/routes/productions.int.test.ts` |
| Anthology episodes (Stage 4) | A1 to A4, A4b, A5a, A5b1, A6 and B1 to B6, behind `EPISODES_ENABLED`: see *Where things stand*. The EpisodeDirector drives an episode from Gate 1 through commissioning and scripting to ORDERING, where it waits for A5b2; no HTTP route yet (V3 adds them) | Unit and integration tests on mock providers and scripted fakes (`modules/judge/src/episodes/`, `modules/episode-media/`, `apps/api/src/autopilot-episode.int.test.ts`) |
| Seed | Idempotent *Tulip Mania* demo project (title, working title, category, style, 10–15 min, editorial brief); the *History & Economics* channel with its animation library and approved style anchors, Tulip placed in it (`apps/api/src/seed.ts`, `modules/animation/src/channel/seed.ts`). The *Say What?* channel, with durable storage only (`modules/animation/src/channel/say-what-seed.ts`): created at guide v1 and L0, then only filled in; the cartoon look written once as a new guide version with its two anchors (LOOK2, SW-021). An archived channel is left as it is | `app.int.test.ts`, run twice in container; `say-what-seed.int.test.ts` |
| Deployment | Multi-stage Dockerfile, release script (migrate + seed) as Railway pre-deploy command, non-root runtime, build-time check that bundled imports resolve. Railway: one app service + PostgreSQL, settings in DEPLOYMENT.md (`railway.json` is kept but no longer read by Railway) | **Live on Railway**: migrations, seed, health check, Basic auth (401 without password), auto-deploy on push |
| Local dev | `docker-compose.yml` (Postgres + test DB), `.env.example`, `pnpm dev` (API + Vite with proxy) | |
| **Tavily ResearchProvider** (M2) | Search (advanced depth, preferred/excluded domains, published dates, scores) and full-text extraction in batches; credits → estimated cost; keyless mode; retryable vs permanent errors | `tavily.test.ts` (fake HTTP) + **live** contract and discovery/retrieval runs against Tavily (keyless, $0) |
| **Anthropic AIProvider** (M2) | Streaming Messages API, structured outputs from zod (re-validated) with an automatic schema-in-instructions fallback when the API rejects a schema as too complex, adaptive thinking + effort, prompt caching, refusal fallback, token usage → estimated cost by served model, refusal/max-tokens/context errors | `anthropic.test.ts` with an injected client; **live** on Railway (plan, triage, 41 reads, synthesis, review) |
| **Research stage** (M2) | Plan → discover → triage → retrieve (+ open-access fallback, duplicate detection) → read (verbatim quote verification) → synthesise → deterministic verdict rules → coherence review → quality gate → versioned dossier; text cleaning (NUL/control characters); saved progress so retries resume instead of repeating paid steps; cost ceiling; progress events | `research.int.test.ts` (scripted fake providers, real Postgres, incl. resume after failures), unit tests. **Live run on Railway** (below) |
| **Dossier API + viewer** (M2) | `GET /api/projects/:id/research[?version=N]`; dashboard page with versions, gate, cost, approval panel, verdict summary, claims (filters, popular version, supporting/contradicting citations with quotes), sources, story material, questions & gaps, quality report | `app.int.test.ts`; Playwright screenshots of the viewer on a fake-provider dossier |
| **Cost accounting** (M2) | Ledger rows carry `cost_basis` (VENDOR_REPORTED / ESTIMATED / UNPRICED / MOCK), provider request id, cost note; failed calls keep reported usage; project cost card shows estimated vs reported, unpriced calls, per-provider totals | `context` / `app.int.test.ts` |
| `pnpm research:run` (M2) | CLI: run research for a project to completion and print the evidence report | Container run (refuses clearly without credentials) |
| **Story mining** (M3) | Mines the approved dossier for 15–30 story units (not facts): characters, desire, conflict, stakes, escalation, turning point, payoff, viewer question, myth thread. Deterministic evidence rules (dossier claims only; named people and figures must be in the evidence — the claim they come from is linked, otherwise the candidate is removed; MYTH claims only as a myth investigation; duplicates and editor-rejected look-alikes removed); a critic checks support and scores 8 appeal components; historical status and confidence computed from the claims' verdicts; rank = appeal × evidence factor; top-up pass when too few survive; AI-proposed selection of 5–10; mining gate; versioned pack. Another pass carries over approved/flagged candidates and excludes rejected ones | `mining.test.ts`, `text.test.ts`, `story.test.ts`, `story.int.test.ts` (scripted fake AI, real Postgres: gate failure, retry without new model calls, resume after a transient error, carry-over) |
| **Story architecture** (M3) | Builds premise, central question, narrative spine, resolution and sequences (hook, question, key events with claims, characters, conflict, escalation, reveal, ending beat, caveats, duration) from the editor's selection. Story evidence is the selected units' own claims only; other dossier claims appear only as labelled background (purpose, own sources) and may not add a story, person, event, figure, date or beat; sources, historical status and confidence derived per sequence; a fact-checking reviewer may return a corrected version (kept only if it has no more evidence problems); architecture gate (traceability, framing of disputed/myth claims, invented people, figures, HIGH-priority units, runtime, story vs list of facts); rework uses the editor's rejection notes | `architecture.test.ts`, `story.int.test.ts` |
| **Story mining 2.0** (SE2) | Each candidate also carries its human stakes (protagonist, could gain, could lose, immediate problem), a reveal, a central question, a visual environment, a cold open labelled with its information class (a second-person opening is relabelled RECONSTRUCTION; a "documented" one on non-established claims is relabelled UNCERTAIN), a narrative mode (15), a POV strategy and a reconstruction level. The critic scores STORY VALUE (9 dimensions, one reason each; myth/investigation potential only where it applies) and HISTORICAL VALUE (computed evidence quality + significance, relevance, uniqueness) separately; STORY APPEAL ranks the pack. Approved and flagged candidates carried from an engine-1 pack are scored by the engine-2 critic (one extra call) and kept whatever it says, its concerns as notes. Mining gate adds labelled cold opens (FAIL), human stories (WARN) and carried candidates scored (WARN) | `mining.test.ts` (6 SE2 tests), `story.test.ts`, `story.int.test.ts` (incl. carrying engine-1 candidates into an SE2 pass) |
| **Story architecture 2.0** (SE2) | Logline, central question (Q0), central human stakes, narrative mode(s), POV strategy, cast (real and fictional, declared), thesis, spine, resolution; sequences of beats labelled DOCUMENTED / RECONSTRUCTION / UNCERTAIN / FICTION with function, claims, cast present and planned speech; setting with its basis, visual thinking (environment, objects, actions, emotion, metaphor, must show with claims, must avoid, shot ideas), continuity (carries in/out, questions opened/resolved, time jumps), presentation instructions; reconstruction shares and level. Deterministic rules (≈ 45 finding kinds; ARCHITECTURE.md §13) enforce the classes, presentation (PROBABLE worded as a hedge), the fiction boundary, verified quotations, names/places/figures/dates, continuity, the editor's priorities and order. Story editor then fact checker, each revision kept only if it adds no evidence problems; warnings (reconstruction budget, fiction count, interiority, continuity threads) never fail the gate | `architecture.test.ts` (32 tests), `story.int.test.ts` (12 architecture tests) |
| **Content opportunities** (SE2) | After a passed gate: LONG_FORM / SHORT / BOTH opportunities traced to beat ids, claims only from those beats or their sequences, no new figures/people/names/quotations, presentation copied from the architecture, ranked by short-form potential, at most 12, never padded; stored with claim links; approved or rejected one by one; `GET|POST /api/projects/:id/content-package` resolves the approved documentary + top N approved shorts (read only, `generated: false`, languages recorded only) | `opportunities.test.ts` (8 tests), `story.int.test.ts`, `app.int.test.ts` |
| **Story API + dashboard 2.0** (SE2) | `PATCH /api/story-candidates/:id` also takes title / narrative mode / central question / POV (null restores the AI's), `PUT …/story/selection-order`, `PATCH /api/content-opportunities/:id`, content package; architecture job takes preferences. Story page: story value / historical value bars with reasons and the appeal formula, "why it is compelling", human stakes, labelled cold open, angle editor, selection order ▲▼, generation preferences, v2 architecture (cast with FICTIONAL badges, colour-coded beats, invented lines marked as fiction, setting, visual, continuity, presentation, reconstruction meter, the story editor's quality bar), Opportunities tab (filters, top N, approve/reject, traceability, package preview). Engine-1 packs and architectures still render | `app.int.test.ts` (2 SE2 tests incl. engine-1 records); Playwright at 412 px on fake-AI data: angle edit, reorder, architecture, opportunity approval, package preview, engine-1 pages — no horizontal overflow, no console errors |
| **Editorial revision loop** (REV) | *Reconsider / Revise Architecture*: a checklist (angle, POV, emotional centre, opening, structure, pacing, narrative strategy, central question, human stakes) and a required brief; any version of the current pack can be revised from selection, review, after approval or after a failed run. The architect revises the base (task `story.revise`) from the story pack only — the selection plus units the editor approved but did not select — with explicit permission to restructure substantially and a required change log (what, why, what was kept); the story editor and the fact checker run again with the brief; the same rules and gate apply, plus two warnings (`revision_explained`, `revision_brief`). Code measures the change against the base (units added/removed, reordered, merged, split; opening, question, mode, POV, logline, stakes, cast, runtime, beats). A revision is always a new version linked to its base; the base is never modified; a failed revision leaves the base's status as it was; approving supersedes an earlier approved version (kept, recorded) | `revision.test.ts` (6), `story.int.test.ts` (4: versions preserved byte-for-byte, both reviewers re-run with the brief, failed revision keeps the base, evidence boundary incl. the provider ledger), `app.int.test.ts` |
| **Alternative angles** (REV) | `POST …/story/angles` (2 or 3, optional brief, optionally as alternatives to a version): a STORY_ANGLES side job, one model call; rules keep only the pack's units, label the opening's information class, derive claims, historical status and confidence, remove angles with outside figures, years, people, unknown names or unverified quotations, flag HIGH-priority units left out, and remove an angle that is not materially different from another (or from the base architecture). Stored as versioned explorations; fewer than two surviving angles fail only the side job. *Develop this angle* builds on it (selection) or revises toward it (review/approved); the architecture records the angle | `angles.test.ts` (5), `story.int.test.ts` (4), `app.int.test.ts` |
| **Revision & angles dashboard** (REV) | Story page: the Reconsider / Revise panel (checklist, brief, preferences, toward an explored angle), the revision record (brief, the architect's change log, the measured changes, the reviewers' re-run), the version history (every version, its origin and angle), an Angles tab (explore, compare, removed angles with reasons, gate report, develop), the approval box names the version under review | Playwright at 412 px and 1280 px on fake-AI data: explore → develop → v1; revise v2 → v3 with v1/v2 kept; failed revision; no horizontal overflow, no console errors |
| **Research boundary** (SE2) | Story code never writes research tables (static guard over the story stages and story API) and does not use the research module; a full mining → architecture → approval → opportunity decision run leaves the research tables byte-for-byte equal; `modules/research` unchanged | `boundaries.test.ts`, `story.int.test.ts` |
| **Script Engine 1.0** (SCR) | Turns the approved Story Engine 2.0 architecture into a structured spoken script (ARCHITECTURE.md §15): planner (narrator, a plan and runtime share per sequence) → writer (sections of narration blocks: beats realised, information class incl. FRAMING, claim keys, speaker, visual intent) → rules → script editor (craft scores, issues, a targeted patch) → rules → fact checker (last word on facts, a patch) → rules → performance (pace, energy, emotion, semantic pauses with reasons, emphasis on words in the text, pronunciations — all flagged for review) → gate → a new version IN_REVIEW. A patch is kept only if it adds no blocking findings; issues follow blocks as they move. Timing from spoken words (150 wpm), pace and pauses against the project's target, with the variance. Checkpointed steps (a retry resumes), cost ceiling, per-step models from configuration | `script.int.test.ts` (8 tests: draft traced/timed/performed, research and story tables unchanged, five calls in the ledger; resume after a transient failure; an unavailable reviewer; a reviewer patch kept only when it helps; blocking findings reach review but stop approval), `draft.test.ts` (5), `script.test.ts` (4) |
| **Script rules and gate** (SCR) | ≈ 50 deterministic finding kinds: evidence (claims and beats outside the architecture, unsupported figures and years, people and names), classes (mismatch, DOCUMENTED on non-established claims, framing with facts, unplanned fiction), uncertainty wording (MYTH / DISPUTED / UNVERIFIED / PROBABLE), the fiction boundary (fiction in documented narration, interacting with real people, performing documented or dated acts, carrying facts), speech (real people only in verified recorded quotations, fabricated quotes), structure (missing sequences, the central question posed and answered, runtime), open critical fact issues; warnings for story shape, reconstruction budget, interiority, writing for the ear, pause/emphasis overuse, section balance, pronunciation, visual evidence. Blocking findings stop approval, not review | `rules.test.ts` (17, incl. the brief's safety cases: a fictional companion's fictional action passes; a fictional companion in a documented event fails; invented dialogue for a real person fails; an unsupported number fails; a myth stated as fact fails; a disputed claim worded as disputed passes) |
| **Script editing and versions** (SCR) | In SCRIPT_REVIEW, on the version under review only: edit a block (text, class, delivery, pauses, emphasis, visual intent; the generated text kept), reorder a section, approve / reject a section with notes — each change re-runs the rules (no model calls) and is logged with the before state. Regenerate chosen sections (others copied unchanged, no model calls for them), revise the whole script from a brief, restore an earlier version as a new one (no model calls); every version kept with its origin, base, brief, requester, change log, architecture version, models, cost; compare versions section by section. Approval at the SCRIPT gate refused while blocking findings or rejected sections remain; approving supersedes the earlier approved version | `script.int.test.ts`, `app.int.test.ts` (2: the full editor flow through the HTTP API; MOCK and no-architecture refusals) |
| **Voice rendering adapter** (SCR) | Provider-neutral `VoiceScriptAdapter`; `ElevenLabsScriptAdapter` is now a legacy character estimate for the Script page ("Voice estimate (legacy)"): the script's text as written, one segment per run of the same pace, neighbouring text, confirmed pronunciations, no markup (no `<break>`, no tags), the pauses, emphasis, energy and emotion it leaves out listed. `GET …/script/voice-plan` still returns it as a read-only summary; narration itself is the Voice Engine's (below) | `voice-render.test.ts` (2), `app.int.test.ts` |
| **Writing Engine 2** (WE2) | `modules/writing`: a versioned corpus of original house writing (positive, negative with the house rewrite, borderline, house voice; 13 categories; copyright-safe; bundled into the build; version = manifest semver + hash of the wording), the style bible, the rubric and the AI-pattern glossary generated from code; targeted, deterministic retrieval (8 models, 5 habits to avoid, 3 judgment calls at most, per need); AI-pattern fingerprint (18 patterns, HARD vs DENSITY with thresholds, 0–100 score), spoken-rhythm profile, ten-dimension read-aloud rubric (telemetry); historical money context from cited claims only (wage → income → household expense → asset → modern estimate only when the evidence gives one; weaker verdict; method recorded; "the surviving records don't give us a reliable equivalent" when there is none); name layers (historical, display, spoken, pronunciation; candidates flagged, no phonemes guessed); semantic layers and delivery marks; the change report (exact lineage for a narration pass, matched pairing otherwise). In the script stage: the `narrate` step between the writer and the script editor in every mode (`SCRIPT_NARRATION_MODES`), and the stand-alone narration pass on a version (`NARRATION` origin); edits to texts only, judged one by one against the evidence invariants and the pass's own (figures, names, hedges, kept lines, money only from the evidence, no new machine habit, a polish not a rewrite); settled blocks never touched (convergence); new rule kinds (`AI_PATTERN`, `VISUAL_IN_NARRATION`, `MONEY_WITHOUT_CONTEXT` warnings; `DIRECTION_IN_NARRATION` blocking). House-style candidates from approved scripts (`writing_examples`), in retrieval only once a person approves them with a reason. API: narrate, editorial view, corpus, candidates, decisions. Dashboard: Editorial tab (ORIGINAL → REVISED → WHY), narration-pass action, House style page | unit tests in `modules/writing` and `modules/script` (see counts below); `script.int.test.ts` (narration pass from a base, convergence against a narrator that edits every block, draft mode, failure); `tulip-opening.int.test.ts` (the Tulip opening end to end through the MOCK Voice Engine); `app.int.test.ts` (writing engine API); Playwright at 412 px and 1280 px (68 checks) |
| **Voice Engine V1** (VOICE, ElevenLabs) | Narration of an approved script version in voice runs (opening audition, a section, chosen blocks, a range, the whole script) and experiments of 2–8 variants in one job, each variant its own run and assembly with its own strategy, context and chunk size; the acceptance experiment in one job behind one confirmation (A plain, B restrained, C expressive, D over-directed, E no context, F ≈ 5–8 s and G ≈ 12–20 s chunks). Deterministic chunking by spoken words: 20–30 by default (≈ 8–12 s), up to ≈ 5–20 s to keep a thought whole, several sentences never past 50 words; reveal, impact, question and number pauses keep setup and payoff together, a change into or out of fiction is a cut (`PURPOSE`); plans show estimated seconds per chunk and flag those outside 5–20 s. Spoken forms for years, seasons, dates, amounts, numbers and fractions (never sent with a slash). Strategies PLAIN / RESTRAINED (house default) / EXPRESSIVE (the house style plus at most one deliberate expressive moment per chunk where the script turns) / DIRECTED (the over-directed reference); a director's directions laid over the house style; emphasis and intensity reported as not expressed, never dropped silently; audio tags and `[pause]`, no SSML (`<break>` refused for tag models), a slash warned. Up to twelve deterministic checks before sending. Word timings right whether or not the provider's alignment contains the tag characters. Takes IN_REVIEW when current, A/B takes GENERATED, nothing approved automatically; a take caught mid-request is closed and replaced, never re-sent; storage retried inside the job, a lost upload a FAILED take with `STORAGE_FAILED`; paid audio never bought twice; the assembly rebuilt even when a run stops, `ASSEMBLY_MISMATCH` blocking; a job refuses a script no longer approved. Ledger rows with script version, section, blocks, chunk, take, performance-text hash, attempts, the characters sent and the provider's own figures (raw). Regenerate one chunk, selected chunks, a section or every chunk (characters and cost shown); A/B of chosen chunks; use a previous take; plans pinned to their profile version. Startup connectivity checks (a storage round trip; the voice and model lookups) in `/api/health`. Structured logs per chunk, run, regeneration and experiment. The timeline and moment endpoints carry section, block, chunk, audio asset, start, end, word timings, performance and approval: the authoritative clock once real narration exists. Stale detection, pronunciation review, versioned profiles and the VOICE gate as before (ARCHITECTURE.md §16) | Unit: `chunking.test.ts` (18), `performance.test.ts` (12), `takes.test.ts` (14), `assembly.test.ts` (11), `alignment.test.ts` (6: with and without tag characters), `qa.test.ts` (6), `spoken.test.ts` (6), `summary.test.ts` (4), `contracts/voice.test.ts` (22), `voice-plan.test.ts` (12), `context.test.ts` (5). Integration (MOCK voice, real Postgres): `stage.int.test.ts` (13: takes to review, ledger fields, storage retried and lost, paid audio never bought twice, interrupted takes replaced, shutdown, fatal statuses, a script no longer approved, A/B, the acceptance experiment logged), `voice.int.test.ts` (11: audition end to end, the regeneration acceptance across one regeneration, stale audio, failures, comparisons, the VOICE gate, A/B, the acceptance experiment, refusals), `voice-acceptance.int.test.ts` (2: the acceptance path through the API — MOCK voice, and ElevenLabs on a fake endpoint with words timed without the tags), `health.int.test.ts` (6), `app.int.test.ts`, `projects.int.test.ts`. Browser QA `sh scripts/ui/voice-ui.sh` (MOCK): every check passed at 360, 412 and 1280 px. **Production wiring verified** (2026-10-06): bucket `media` referenced by the `S3_*` variables, `VOICE_PROVIDER=elevenlabs` with the configured model, `VOICE_MAX_CHARACTERS=12000`, the migration applied, `/api/health` storage ok and voice ok. **Live** (2026-10-06): the acceptance experiment, seven runs and 78 takes on the configured ElevenLabs model (VOICE ACCEPTANCE RUN, below); no full narration and no regeneration yet (NOT YET VERIFIED LIVE) |
| **Saved voice profiles** (Voice Engine V1, the final configuration layer) | A library of saved voice profiles (`voice_profile_families`), each a family of immutable versions, the newest current: create from the configured provider's defaults and the house default, edit as a new version (refused when made against a version no longer current, or when nothing changed; the history says what changed, and an earlier version is restored by editing from it), duplicate any version (another language allowed), rename and describe, archive and unarchive a family, make it the library default for its provider and language. A version stores provider, voice, model, language, output format, strategy, chunking, context, number style, its own pronunciation rules, performance rules and the provider's settings: one open record the provider describes (`VoiceProvider.settings`: ElevenLabs stability, similarity, style, speaker boost and speed, with the models each is sent to; the mock the same five), normalises (never clamps) and filters per model. A project chooses per language version (`voice_selections`: follow a profile's current version, pin a version, or the library default) and may override supported settings for itself without changing the profile; every change is revision-checked, and a plan made at another revision is refused ("plan again"). The project layer applies only to the production profile's own family, so an audition of another saved profile sounds as saved. Every run and take stores what it was made with (frozen, used verbatim, with provenance); runs and takes from before are read back reconstructed with the frozen earlier rules. Regeneration with the run's configuration, the production profile now, or a temporary override, each recorded and labelled on the take (`CONFIGURATION_DIFFERS` warning when the voice itself differs). A run's or a take's configuration saved as a profile and used for the project (its overrides cleared and shown); comparisons may narrate variants with other saved profiles, and the acceptance experiment with any chosen profile. Cost estimated from the characters sent, ElevenLabs' `character-cost` kept raw and never priced; earlier ledger rows re-estimated in views and logs. Term detection keeps a sentence's first word out of a name; replaced entries read as withdrawn. One additive migration with a backfill (House narrator becomes a family, the library default). API: library, history, edit, duplicate, save from a run, selection (ARCHITECTURE.md §16, *Saved voice profiles*). No global winner: the acceptance result becomes Tulip's profile through the product | Unit: `contracts/voice.test.ts` (reading earlier profiles, frozen earlier rules, strict overrides, inputs), `voice-settings.test.ts` and `elevenlabs/settings.test.ts` (descriptors, normalising, what each model is sent, a non-ElevenLabs fake), `elevenlabs.test.ts` and `context.test.ts` (the cost basis), `config.test.ts` (layers, provenance, snapshots used verbatim, the seven production runs reconstructed), `summary.test.ts`, `performance.test.ts`, `takes.test.ts`, `assembly.test.ts` (rules and the term fix), `qa.test.ts`. Integration: `voice-profiles-migration.int.test.ts` (the backfill on production-shaped rows, every earlier row unchanged, no drift), `profiles.int.test.ts` (library rules, adoption, selection revisions, save and use, the invariants byte for byte), `voice.int.test.ts` and `stage.int.test.ts` (snapshots, regeneration choices, old runs regenerated exactly), `voice-profiles.int.test.ts` (5: every endpoint with its 400 / 404 / 409, library logging, withdrawn terms, a reconstructed run; every field a profile keeps; the user's path end to end on MOCK — a run made with House narrator v1 as the migration leaves it read as made, saved as a profile, chosen with a project override and auditioned, the profile edited, the audition regenerated by default, with the run's configuration, the production profile and a temporary override, each take and log saying which, duplicate and archive, the characters sent beside the provider's raw figure, rules that cannot work together refused), `voice-acceptance.int.test.ts` (3: the cost from the characters sent with the reported figure raw, a pre-fix ledger row re-estimated, and §41: variant C saved as the project's profile and used, one chunk regenerated with it and one with an override, the profile edited with run C unchanged), `app.int.test.ts` (the voice block) |
| **ElevenLabs voice provider** (VOICE) | `/v1/text-to-speech/{voice}/with-timestamps`; the configured model (`ELEVENLABS_MODEL_ID`; audio tags, `[pause]`, no SSML — a text containing `<break>` is refused before sending; stability and similarity only), a model capability table (one entry per supported ElevenLabs model; an unknown model gets plain text, no fallback); previous/next text or request stitching; seed; language code where supported; pronunciation dictionaries from approved phoneme rules (found again by name or created, once per rule set); MP3/WAV/PCM output measured from the file; usage is the characters sent (the estimate's basis, an upper bound), the `character-cost` header kept raw beside it and never priced, request id and history item id from the headers; retries for 429/5xx/timeouts (Retry-After honoured; a served POST is never sent again), attempts recorded; a response that arrived but cannot be used keeps its usage; errors with ElevenLabs' code, message and HTTP status; `check()` looks up the configured voice and the model list without spending; every page of voices | `elevenlabs.test.ts` (32, fake endpoint: request shape, provider settings per model, cost, missing alignment, stitching, dictionaries, older, newer and unknown models, 401/429/503/timeouts/bodies cut off/malformed responses, `<break>` refused, refusals before calling, the connectivity check), `elevenlabs.contract.test.ts` (2: the vendor-neutral voice contract on a fake endpoint); **in production the startup check found the configured voice and model, and the acceptance experiment's 78 takes came back with timestamps and request ids** |
| **S3-compatible storage** (VOICE) | Put/get/head/delete/list/presign over HTTPS with Signature V4 (virtual-hosted or path style): Railway Storage Buckets, Cloudflare R2, AWS S3, MinIO; HTTP status on errors; a body cut off after the headers is a retryable error. `probeStorage`: one tiny object under `healthchecks/` written, read back, compared and deleted, then a 4 KB file streamed up and back (`putFile`/`getToFile`, Stage 4 B2) and deleted. Audio is streamed by the API with byte ranges behind the dashboard's auth | `s3.test.ts` (7: the four AWS worked signature examples reproduced exactly; a fake endpoint round trip; a body cut off), `storage-probe.test.ts` (4); **live**: the production startup probe wrote, read back and deleted an object in the `media` bucket in 730 ms; the acceptance experiment's 78 takes are stored there |
| **Audio tools** (VOICE) | MP3 frame parsing (ID3, Xing/Info skipped) for durations; joining MP3 clips frame by frame with silent frames for pauses, each gap rounded against the running clock (no clip drifts more than half a frame); WAV joining sample by sample; raw PCM wrapped as WAV — no transcoding | `audio.test.ts` (4), `assembly.test.ts` |
| **Script API + dashboard** (SCR) | `GET/POST /api/projects/:id/script`, `…/script/revise`, `…/script/restore`, `…/script/compare`, `…/script/voice-plan`, `PATCH /api/script-blocks/:id`, `PUT /api/script-sections/:id/order`, `PATCH /api/script-sections/:id`; approval through the SCRIPT gate. Script page: header (version, architecture version, runtime vs target with variance, words, status, gate, cost), sections with blocks coloured by class, claims, pause marks, emphasis, delivery chips, duration, visual intent, edit/reorder/approve/reject/note/regenerate controls; Quality gate, Pronunciation & voice, Versions (compare, restore) and Runs & cost tabs; linked from the overview, the Story page and the nav bar | `app.int.test.ts`; Playwright at 412 px and 1280 px on fake-AI data (see below) |
| **Narrative refinement** (REF) | *Refine the narration*: a new version (origin REFINEMENT) whose telling is rewritten for the ear — no planner, the base's plan and narrator kept; the house style built into the system prompt (voice, meta-narration, strong lines kept as `keptLines`, information through story, no purple prose, rhythm, silence, facts with consequences, an earned turning point, natural uncertainty, legend as discovery, the companion as a lens, cuts only of what is weak, transitions, sources as detective work, runtime following the story) ranked under non-overridable evidence and safety rules, above the architecture's constraints, the base's reviewer and rule feedback, and optional *director's instructions* (which may steer style only; the user prompt follows the same order, the director last); then the script editor (shown the base) answers a 13-question checklist, the fact checker is told it is a refinement, the performance is marked again, the gate decides. A skipped section is kept as it was. Comparison of any two versions: words, runtime, blocks, gate, cost, scores, words by class, sections changed, words removed and added, claims and figures added or dropped, change log, kept lines, checklist, block diff. The wording checks accept natural uncertainty phrasing | `script.int.test.ts` (3: refinement v1 → v2 with v1 unchanged byte for byte, four calls and no planner, same beats/claims/classes, checklist recorded, comparison in the job report; an empty director field gets the complete house style — the system prompt identical with or without instructions, which come last; a director asking for an unhedged claim and a new figure, with the model complying, is still stopped at the gate, a skipped section kept), `app.int.test.ts` (refine route with and without instructions, comparison), `prompts.test.ts` (4: the hierarchy and parts in rank order, no topic terms in any production prompt), `rules.test.ts`, `draft.test.ts`; Playwright at 412 px and 1280 px |
| **Script Quality Rules** (SQR) | Generic, deterministic checks of the craft of a told story, for any subject (ARCHITECTURE.md §15): retellings, recap sections and claims explained again; passenger facts, one-off authorities, name load; sections over their share and an ending that drags when the film runs long; page syntax, lists, strings of numbers, essay prose, monotonous rhythm; meta-narration (one framing line allowed in the opening); people introduced without their role, fictional devices unintroduced, relabelled or labelled several ways; a named real person with no claim about them (blocking) and sentences that say what an uncited claim says; refrains, callbacks and escalations recognised, protected and warned about when a refinement drops them; a ranked cut plan with protected blocks when a version runs over its maximum; a change log that misstates the length noted. The writer, rewrite, refinement and editor prompts carry the same rules (`script-1.3`); the refiner and the reviewers see the findings, the repetition to keep and, when long, the cut plan; the job log records a digest of the rules for the base, the versions replaced and the new version | `craft.test.ts` (18, synthetic films from business, science, military, biography and history, and a guard that the module names no documentary, person, place, date or claim), `script.int.test.ts` (the rules reach the refiner, the editor — with the cut plan — and the performance pass; digests v1 → v2 and v1 → v3 with v2 replaced; a misstated length noted), `prompts.test.ts` |
| **Granular review and the invariants** (GQF) | Each change the script editor and the fact checker propose (edit, removal, insertion — each with its reason) is judged on its own: tried on the script as it stands, kept if it adds no blocking finding and drops no claim link, rejected with the invariant and rule that refused it, skipped if it cannot apply; a final validation; the record of every change saved with the version and shown on the Quality tab. Blocking evidence checks for assertions without the claim behind them (a real person's action resting on an uncited claim), claim links lost by a kept sentence, and probability wording upgrading a myth, an unverified or disputed claim, a reconstruction or a framing line. Callbacks need an earlier section, a purpose and distinctive words (hedges, recurring names and terms excluded; recalls in new words recognised); passengers are judged by contribution and later dependency, as candidates. The performance pass gets a runtime budget and is held to the maximum (least valuable timing given up first, never sped up) unless the user allows otherwise. Reviewers see the version before, the change log, the lines removed on purpose and the changes already judged. The quality report keeps measurements apart from model judgments | `review.test.ts` (4: an investigation, a biography with a recorded quotation, a history with a fictional companion — each bad change rejected with its invariant, the good ones kept, unappliable ones skipped), `evidence.test.ts` (5: history, science, business), `craft.test.ts` (23, incl. the brief's three callback cases and passenger dependency), `performance.test.ts` (5: 14:40 + 35 s trimmed inside 15:00 with reveals kept; 14:10 + 20 s untouched; the user's permission), `prompts.test.ts` (6), `script.int.test.ts` (13: granular review through a job, the fact checker told what became of the editor's changes, performance timing given up over the maximum and recorded); Playwright at 412 px and 1280 px |
| **Script boundary** (SCR) | Script code never writes research or story tables (static guard over the stage, the API and the read models) and does not use the research module; a draft leaves the research and story records unchanged | `boundaries.test.ts` (script), `script.int.test.ts` |
| **Storyboard Engine V1** (STORYBOARD) | `modules/storyboard`: a preview (STORYBOARD_PREVIEW, a side job in VOICE_REVIEW / VOICE_COMPLETE, the project's status unchanged) or the phase job (VISUAL_PLAN, on the narration the VOICE gate approved) builds an immutable version from one pinned voice assembly: the narration spine (the takes each entry names, words mapped to blocks by character offset, silences, cut points by canonical id; a take without word timings cut only at its clip edges; cross-checked against the stored timeline), beats and shots as cut-point ranges that tile the clock by construction (every narrated word in exactly one shot; many shots per block, one shot across blocks; lead-in, tail-out and bridges by cut point; a person's nudge of ±2 s), shots as structured specs (treatment, method, composition, camera, movement, environment, subjects with role, action, interactions, likeness and speech, objects and details each with its basis, lighting, mood, transitions, continuity, must-show and must-avoid, overlays, uncertainty device, data), each linked to its words, blocks, claims (with roles), architecture beats and sources. Code derives every shot's information class (a model may only lower it) and depiction and enforces the treatment × class matrix and the rules: no generated records, uncertain material never as plain footage (a visible, realized device; NARRATOR_LED never covers a depicted uncertain claim), fiction never over documented narration and never touching real people, no invented characters, no generated likeness of a real person, figures, dates and places only from their claims. Continuity subjects with the reference asset each requires. A forecast per shot from the provider-neutral router and the visual catalog (list prices with sources and dates; UNPRICED never $0; MIXED rollups; frozen per version), cheaper alternatives (never applied automatically), approaches A/B/C costed and switchable. About 50 QA kinds (blocking and warnings) and rhythm statistics. Model calls bounded (beats, shots per section, at most one repair), checkpointed, under `STORYBOARD_MAX_COST_USD`; model output strict and every reference resolved by code (drops listed); a beat that cannot be planned gets a SHOT_UNPLANNED placeholder. Edits (12 operations), re-plans of chosen beats, approach switches, re-timing and restores each make a new version, the old one unchanged; shot decisions carry only to unchanged shots of about the same length; version decisions never carry; staleness (script, architecture, narration, verdicts, profile, prices) derived on read; version-level approval needs approved takes; the STORYBOARD gate needs a whole-script version on the VOICE-approved narration and leads to STORYBOARD_APPROVED, enqueuing nothing. A summary log line per saved version, read back from the database | Unit: 15 files in `modules/storyboard` (spine, timing, inherit, rules, rhythm, continuity, route, approaches, normalize, edits, stale, profiles, config, render, boundaries — no video, render, storage or voice provider, no upstream writes, no vendor names — on five synthetic films: history, science, business, biography, investigation, plus a Tulip-shaped scope). Integration: `stage.int.test.ts` (9), `flow.int.test.ts` (9), `profiles.int.test.ts` (4), `storyboard-service.int.test.ts` (21), `storyboard-migration.int.test.ts` (12), `apps/api/src/storyboard.int.test.ts` (7) and `storyboard-acceptance.int.test.ts` (the operator's path through the API on a Tulip-shaped project: preview in VOICE_REVIEW, timing, links, treatments, forecast, continuity, QA, the summary line, approval refused then allowed after the takes, an edit leaving v1 byte for byte, an approach switch re-planning only its beats, generation held) |
| **Visual catalog and pricing** (STORYBOARD) | `packages/providers/src/visual/`: provider cards with models (methods, aspect ratios, resolutions, clip lengths) and rates, each with a source, a check date and a confidence: the generated video and still models at the vendor's published list prices (checked 2026-10-06), in-house renderers at $0 (ASSUMPTION), archival, document and stock items unpriced; billing by the shot's real duration (clip rounding, several clips billed least, image-to-video's source still); the user's prices from `VISUAL_PRICE_OVERRIDES` and `ARCHIVAL_USD_PER_ITEM`, refused at startup when wrong; a versioned catalog (`2026-10-06.2`) pinned by a digest test; no client, no credentials, never called | `catalog.test.ts`, `neutrality.test.ts` (vendor names only in `packages/providers`), the visual catalog contract suite, `env.test.ts` |
| **Visual style profiles** (STORYBOARD) | `visual_profile_families` / `visual_profiles` / `visual_selections`: a library of provider-neutral looks (realism, camera, lenses, colour, lighting, grain, frame, resolution, motion, density, archival and graphics preference, generation and reroll settings, approach, provider preferences, cost ceilings), each a family of immutable versions; the five presets (Cinematic History the library default, Corporate Investigative, Dark True Crime, Clean Business Explainer, Retro Documentary) made once with no provider preference; a project follows, pins or uses the default, with its own strict overrides and a revision every plan must match; a version freezes the effective profile with provenance | `profiles.test.ts`, `profiles.int.test.ts`, `storyboard.int.test.ts` |
| **Storyboard API + dashboard** (STORYBOARD) | `GET /api/projects/:id/storyboard[?v=N]`, `…/storyboard/inputs`, `POST …/storyboard/generate` (confirmed), `/api/storyboards/:id/regenerate-beats`, `…/approach`, `…/edits`, `…/retime`, `…/restore`, `…/decision`, `/api/shots/:id/decision`, `/api/visual/catalog`, the profile library and the project's selection, `/api/voice/assemblies/:id/timeline`; 400 / 404 / 409 with `latestVersion` on a version race. Hard stop: VISUAL_GENERATION and INFOGRAPHIC refused on enqueue and retry in every status and held in the worker while the storyboard is real; the generic job route sends storyboards to their route. Storyboard page: header with the inputs strip and profile control, actions (plan with a confirmation tied to the request, running job, retry, re-plan, switch approach, re-time, restore, decisions with what blocks approval), seven tabs (Overview, Timeline, Shots with the why-chain and every edit, Costs, Evidence, Continuity, QA); Visual profiles library; project page card, next step, stage links, generation buttons hidden | `storyboard.int.test.ts`, `app.int.test.ts`, `storyboard-plan.test.ts`; browser QA `sh scripts/ui/storyboard-ui.sh` (every provider MOCK): every check passed at 360, 412 and 1280 px |
| **Animated render** (ANIMATION Phase 1) | `modules/animation/src/stage/`: ANIMATION_RENDER, a side job allowed whenever the project has an APPROVED storyboard version (`ARTIFACT_SIDE_JOBS`; it never moves the project); confirmed request `{storyboardId, version, confirm, maxCostUsd}` after a server estimate (choreographer calls + new cast images), refused above `ANIMATION_MAX_COST_USD` (default 3), for an unapproved/unknown version or while a render runs. The choreographer: one AI call per section, cues by word id (resolved to ms by code), validated against `RenderStageParams` + `stageIssues()`, rules enforced (known/requested cast only, real people only as REAL_LABELLED generic figures with name labels, fiction kept apart from real people, ABSENCE shots without actors, no text in sprites), the deterministic simple staging as fallback; maps/charts/timelines/motion mapped in the cartoon style, unsourced documents as a cartoon prop labelled "Illustration"; R6 camera punch-ins where a scene holds still too long; title card, bold captions, the music cue plan (narration only when no eligible track, flagged), measured mix, mux, ffprobe check, the MP4 stored as a VIDEO_CLIP asset, `animation_renders` (spec + report). API: `routes/animation.ts` (estimate, renders, channel, guide rules, review notes, music library + upload + Emporium import, cast library, `/api/media/:id` with Range) | `stage/plan.test.ts`, `render.int.test.ts` (whole job at 640×360: scripted AI, MOCK images/storage/voice, real Remotion + ffmpeg), `routes/animation.int.test.ts`, `animation-renders-migration.int.test.ts`. Dashboard: the Animation page (`apps/web/src/pages/AnimationPage.tsx`, route `/projects/:id/animation`; browser QA `scripts/ui/animation-ui.sh`). This is the platform's only real MP4. The project's status does not move. Since RESUME-1 a video over 90 s is drawn in chunks of about 60 s that a restart keeps (`render-chunks/`, SW-038, KI-23 fixed); it is still not idempotent (KNOWN_ISSUES KI-22) |
| **The Judge + L1 autopilot** (STUDIO §3–§4) | `modules/judge` (`@docengine/judge`): channel autonomy levels (`channels.autonomy_level` L0 MANUAL default, L1 TWO_GATES; L2/L3 declared, run as L1; a project inherits its channel's, no channel = L0) and `channels.voice_profile_family_id`; per-gate rubrics as data (`research.1`, `story-selection.1`, `story.1`, `script.2` (adds opening hook and momentum), `voice.1`, `storyboard.1`, `animation.1` for the finished render), extended by the channel guide's rules of the gate's areas (`+guide.N`); deterministic pre-checks first (blocking quality/QA findings → SEND_BACK, what no revision fixes → ESCALATE, no model call); otherwise ONE `generateObject` call (`judge.<gate>`, zod `JudgeOutput`) through the ledger, its answer finalized by code (a PASS below a bar → SEND_BACK, a missing score / HIGH risk / fix-less send-back → ESCALATE); `judgements` table (append-only: verdict, scores, fixes, risk flags, rubric as used, model, cost, call id, advisory). The autopilot (`Autopilot`, wired in `apps/api/src/container.ts` on `JobRunner.onJobSettled`, the approvals route and the STORYBOARD gate decision): at L1, Gate 2 (the finished render) stays human, and so does Gate 1 (the research dossier), except for a project started from an approved idea, whose dossier the Judge decides (`autopilot.ts:213-215`). Every gate between is judged — PASS → `recordApproval` as `judge` (notes = summary; the story selection: the architecture started), SEND_BACK → the stage's revision path with the fixes as the brief (another mining pass, architecture revision, script revision by section, new takes of the named chunks, storyboard beats re-planned), at most 2 per gate per cycle (the narration: 1), then ESCALATE; ESCALATE → the person, with the reasons. After each approval the next stage starts: story mining, the script, the whole-script narration with the channel's voice profile (takes passing voice QA approved as `judge`; a plan the voice service blocks, e.g. pronunciations, escalates), the full storyboard on the VOICE-gate narration, the ANIMATION_RENDER (ceiling = min(ANIMATION_MAX_COST_USD, the budget left)), then the ANIMATION gate on the finished render (PASS: the Packager, then Gate 2; SEND_BACK: one re-render with fixes per shot; prechecks on missing cast, empty scenes, look, sets, music levels). Known gaps: with the kill switch off, the ANIMATION gate never runs at L1, and failed renders count as send-backs (KNOWN_ISSUES KI-03, KI-04). Per-video budget `STUDIO_MAX_VIDEO_COST_USD` (15): spent (ledger) + the step's estimate (a voice plan's, a render estimate's, else `STEP_ESTIMATES_USD` or the step's last run on the project) before every paid step, the Judge's call included; over → ESCALATE (COST_OVERRUN). Kill switch `AUTOPILOT_ENABLED` (default false): the Judge only advises. Every action: one log line + one `AUTOPILOT_ACTION` event; every judgement a `JUDGEMENT_RECORDED` event. API: `GET/POST /api/projects/:id/judge`, `POST …/autopilot/run`, `PUT /api/channels/:ref/autonomy`; `ProjectDetailView.autopilot`. Dashboard: the Judge panel on the project page, the next step ("Autopilot is working on this (stage)" / "Waiting for you: <gate>"), the channel's autonomy setter | `judge.test.ts` (rubrics, pre-checks, verdict rules, budget maths, send-back bounds, targets), `autopilot.int.test.ts` (an L1 project from an approved dossier to the render request, one SEND_BACK, an ESCALATE handed back, a chunk taken again, a budget refusal, kill switch off = advice only, L0 untouched), `judge-migration.int.test.ts`, `next-step.test.ts` |
| **Renderer and audio mix** (ANIMATION, `packages/render`) | RenderSpec v2 (seven templates; cut, fade and dip transitions; effects; word-timed burned-in captions), Remotion `renderVideo` (one `renderMedia` pass, software WebGL; `renderVideoInChunks` draws a long video in frame-range chunks keyed by what they show, RESUME-1), the measured mix (music cues ducked under the voice, loudness normalised to −14 LUFS / −1 dBTP, re-measured), mux, the ffprobe check. Real, but outside the RENDER provider slot, which stays mock-only. No SRT/VTT files, no SFX or ambience bus. The painted depth template is tested but unrouted, and its vision models are not in the image | `render.int.test.ts` and `stage.int.test.ts` (real Remotion and ffmpeg at 640×360), mix, loudness and caption unit tests |
| **Channels, style guides, cast and music libraries** (ANIMATION) | `channels` (slug, niche, autonomy level, voice family, target length, status; *History & Economics* and *Say What?* are seeded, and the look bench's channels are internal); immutable, versioned channel style guides (style pack with two anchors, caption style, music tone, pacing, script style, rules; review notes that become rules); per-channel cast libraries (characters, poses, props, sets) generated with Runware, keyed out, checked by asset QA and a contact sheet; one shared music library filtered by the guide's tone, licence and claim status kept (PM Music Emporium import; monetised use unconfirmed). Dashboard: Channels and Channel pages. Settable from the API: guide rules and script style (`apps/api/src/routes/animation.ts:205, 215`), autonomy level and voice profile (`routes/judge.ts:63-81`). Since Stages 2A and 2B: a channel is created on the Channels page (`POST /api/channels`, a first guide version written in full), a profile is edited as a new version (`PUT /api/channels/:ref/profile`), a project pins its guide version, and the render and caption style come from the profile (KNOWN_ISSUES KI-40, KI-46 fixed). Since dashboard S2: a channel's status (`PUT /api/channels/:ref/status`) | `modules/animation` unit tests (`channel/guide.test.ts`, `cast/*.test.ts`, `music/*.test.ts`, `stage/*.test.ts`), `routes/animation.int.test.ts`, the animation migrations' integration tests |
| **Script styles per channel** (STUDIO) | The channel guide's script style: DOCUMENTARY (default) or ANIMATED_EXPLAINER (direct address, set-up questions and section cliffhangers allowed; four findings relaxed; retention craft in the story and script blocks; Judge criteria "Built for retention" and "Shaped for watch time"), applied by story, script, storyboard and the Judge (`packages/core/src/contracts/script-style.ts`). A project aiming at 8 minutes or more fails its runtime check under 8:00. Only these two styles exist; there is no Say What? style | `script-style` contract tests, script and Judge unit tests |
| **Ideas agent and Gate 1 Inbox** (STUDIO) | `modules/judge/src/ideas.ts`, `scheduler.ts`: one AI call pitches ideas for a channel (title, hook, angle, evidence notes, scores weighted 35/25/25/15, the channel's length), drops titles that repeat the last 200 ideas and projects, and saves them as PITCHED; a person approves (creates the project in the channel, starts research) or denies with a reason. The scheduler tops up channels above L0 only with `AUTOPILOT_ENABLED` and the embedded worker. The Inbox (`apps/web/src/pages/InboxPage.tsx`) holds Gate 1 ideas and Gate 2 renders. The prompt is written for history; the duplicate check is title-only; the decision is not atomic (KNOWN_ISSUES KI-27, KI-43, KI-77) | `ideas.test.ts`, `apps/api/src/studio.int.test.ts` |
| **Packager** (STUDIO) | `modules/judge/src/packaging.ts`: from the newest finished render, one AI call writes 3–5 titles, a description (lead, summary, chapters from the render's sections, up to 8 sources, an AI disclosure), up to 15 tags and a thumbnail plan; `composeThumbnail` builds one 1280×720 thumbnail from the channel's set and a cast sprite. Runs after the ANIMATION gate passes. Not built: caption files, a scheduling proposal, thumbnail variants or a brand profile, a check that the video pays off its title; the package stays DRAFT; the disclosure line is written for history (KNOWN_ISSUES KI-43) | `packaging.test.ts` |
| **Publisher** (STUDIO) | `modules/judge/src/youtube.ts`, `publisher.ts`: YouTube OAuth per channel (refresh token sealed with AES-256-GCM; `TOKEN_ENCRYPTION_KEY`, else derived from the dashboard password), Gate 2 approve with privacy and an optional time, a tick loop that uploads (resumable session, one PUT), sets the thumbnail, and marks the publication PUBLISHED; videos over 15 minutes refused without long-upload permission. Raw REST outside the PUBLISHING provider slot; the project status never changes. Never run against YouTube. A crashed upload stays UPLOADING; the approval ignores the Judge's verdict (KNOWN_ISSUES KI-03, KI-20, KI-21, KI-80) | `youtube.test.ts` (fake fetch) |
| **Story API + dashboard** (M3) | `GET /api/projects/:id/story`, `PATCH /api/story-candidates/:id`, `POST …/story/mine`, `POST …/story/architecture` (selection checked first); Story page: ranked candidates with scores and the ranking formula, arcs, myth threads, evidence (claims, quotes, sources), editor controls (approve/reject/flag, in-the-documentary, priority, notes), selection vs AI proposal, architecture with sequences and per-sequence evidence, both gate reports, cost; approval panel (Approve / Reject → Rework / Flag). Project pages are linked by an Overview · Research dossier · Story bar; the Research and Story stage boxes open their pages; new pages open at the top; pages fit a phone screen | `app.int.test.ts`; Playwright run on fake-AI data (editor actions, selection limits, rejection) with no console errors; Playwright at a 412 px phone viewport: every route into the Story page, no horizontal overflow |

Test counts at `fe2d081` (Stage 1 audit, 2026-12-03): **1786 unit** (112 files) + **276 integration** (38 files, about 350 s against local Postgres 16), all passing; `pnpm typecheck` clean for all 15 packages; the dashboard builds (one chunk-size warning: 1.14 MB) and an esbuild copy of the API bundle step resolves every import. No Docker image build is recorded in the audit. Every integration test uses mock providers or scripted fakes. No CI, no lint. Browser QA (every provider MOCK; as of the storyboard milestone, 2026-10-10, plus `scripts/ui/animation-ui.sh` added 2026-11-30) passes every check at 360, 412 and 1280 px: the Voice page and the voice profile library (`sh scripts/ui/voice-ui.sh`, 289 checks) and the Storyboard page and the visual profile library (`sh scripts/ui/storyboard-ui.sh`, 376 checks, including the guided walk from the voice runs to an approved storyboard at 412 and 1280 px).

## STORYBOARD PREVIEW RUN (Railway, 2026-10-08): the opening, live

Tulip Mania, script v5, the narration of voice run 3 (C expressive; its 11
takes approved by the user), assembly v1, fingerprint `60a14519384b`; visual
profile Cinematic History v1 (the library default, approach C). One
STORYBOARD_PREVIEW job, 02:42–02:52 UTC (558.8 s), attempt 1, not mock.
From the job's `storyboard summary` line:

- **Scope:** blocks 1.1–1.10 of 80, 0–109.8 s; the other 70 blocks out of
  scope (a preview). The project stays in VOICE_REVIEW.
- **17 beats, 19 shots,** 5.8 s a shot on average; all 19 timed to the
  narration (no lead-in, tail-out or bridge).
- **Treatments:** cinematic reconstruction 8, environment 5, document
  animation 2, archival image 1, character visual 1, motion graphic 1,
  timeline 1.
- **Forecast:** about $17.30 to make the visuals (MIXED), 3 shots unpriced
  and not in the total (archival and document cards have no rates). Nothing
  is generated; actual visual cost $0.
- **Planning:** 3 model calls (beats 201 s, shots 314 s, one repair of
  VB09 and VB17 44 s whose replacement shots were kept), $1.61 estimated,
  under the $5 ceiling; 3 normalizations (1 dropped model reference, 2
  repaired beats).
- **QA as saved:** 0 blocking, 30 warnings (anachronism risk 10, must-show
  dropped 7, continuity risk 6, visual implication 4, unpriced 1, model
  reference dropped 1, partial scope 1). The close-out found part of them
  noise (plural matching, negated mentions, one period detail repeated per
  shot, one ask repeated per block, a faceless shot counted as a likeness)
  and fixed the detectors; the page's live QA recounts them, the saved
  figures stay.
- **Evidence:** 12 of 12 factual shots traced to their claims and sources.
- **Continuity:** 10 subjects, 5 needing a reference asset (none can exist
  before visual generation).
- **Decision:** the user kept approach C and approved v1 on 2026-10-09
  23:56 UTC. The approval needed the takes approved first.
- The approval printed pg's "client is already executing a query"
  deprecation: Prisma sends a transaction's included relations at once on
  its one connection. Fixed: the pool's connections send one query at a
  time; tests count overlapping queries around decide, edit and the gates.
- The approach cards showed C at $16.46 / 4 unpriced against the version's
  $17.30 / 3: the cards were estimated from the beats at the profile's
  density. Fixed: the planned approach's card is the version's own forecast
  (v1 included, on read); the other two count the beats they keep from the
  planned shots.

## VOICE ACCEPTANCE RUN (Railway, 2026-10-06): the opening, seven ways

Tulip Mania, script v5 (approved), the acceptance experiment in one job
(01:27–01:29 UTC), profile House narrator v1: the configured ElevenLabs model,
`mp3_44100_128`, the configured voice. From the job's log lines:

| Run | Variant | Chunks | Measured | Characters sent | `character-cost` |
|---|---|---|---|---|---|
| 1 | A plain | 11 | 106.6 s | 1,499 | 165 |
| 2 | B restrained | 11 | 106.9 s | 1,581 | 174 |
| 3 | C expressive | 11 | 107.1 s | 1,577 | 174 |
| 4 | D over-directed | 11 | 114.9 s | 2,233 | 245 |
| 5 | E no context | 11 | 101.6 s | 1,581 | 174 |
| 6 | F 5–8 s chunks (13–20 words) | 15 | 107.2 s | 1,586 | 173 |
| 7 | G 12–20 s chunks (30–50 words) | 8 | 105.3 s | 1,581 | 173 |

- 78 takes, all to review, every one with the provider's timestamps and no
  unmatched word: the model's alignment includes the tag characters. Request ids
  came back.
- The `character-cost` header was about 0.11 of the characters sent on
  every take (184 → 20). The ledger priced that figure, so its estimates
  (run 3: $0.01392) understate; from the characters sent, 11,638 × $0.08 per
  1,000 ≈ $0.93 at list price. Fixed in this milestone: the estimate uses the
  characters sent and the header is kept raw (ARCHITECTURE.md §16, cost).
- C differs from B in one chunk (a `[deliberate]` moment before the
  rhetorical question instead of `[matter-of-fact]`); D adds about 8 s and
  41% more characters; E (no neighbouring text) is about 5% shorter overall
  (10 of its 11 chunks shorter than B's).
- "Meet Thijs" was listed as a term to decide: the sentence's first word
  was glued onto the name. Fixed (term detection; the entry now reads as
  withdrawn, replaced by Thijs, with no row changed).
- **The user chose run 3, C expressive** (EXPRESSIVE, 200 / 120 characters
  of context, no stitching, 20–30 words). It becomes Tulip's profile through
  the product ("Save this run's configuration as a voice profile", "Use for
  this project"; DEPLOYMENT.md), never as the engine's default. No take has
  been regenerated yet.

## GQF ACCEPTANCE RUN (Railway, 2026-10-05): refinement from script v1 → v4

From the job log (no manual edit): v4 saved for review, **quality gate
PASSED**, 2,262 words, **15:05** (the 10–15 minute range plus 5 s; a warning,
not blocking), $1.82 estimated. Rules v1 → v4: uncited assertions 1 → 0,
retellings 1 → 0, name load 1 → 0, meta-narration 3 → 0, people
unintroduced 1 → 0, page syntax 7 → 0; sections over budget 2 → 2 and the
ending drag 1 → 1 remain. The script editor's changes: 11 kept, 1 rejected
(an unhedged PROBABLE claim). **The fact checker and the performance pass did
not run** — the Anthropic API refused them for a low credit balance — so v4
has no fact check of the refinement and no performance marks (0 pauses, no
delivery). The deterministic evidence rules did run and pass. Consequence for
voice: the restrained performance strategy translates the script's delivery
marks, so on v4 it sends the same text as plain until marks are added (by
editing blocks) or a director's directions are given per chunk.

## FIRST LIVE RUN (Railway, 2026-10-04)

Project *Tulip Mania*, real Claude (the configured model) and Tavily (API key):

| | |
|---|---|
| Discovery | 12 questions, 48 searches → 265 candidate sources |
| Selection | 44 selected → 41 unique documents retrieved and read |
| Evidence | 666 quotes verified verbatim against the retrieved text, 16 rejected |
| Dossier v1 | 79 claims, 41 cited sources, quality gate **PASSED**, approved by the editor |
| Verdicts | ESTABLISHED 42 · PROBABLE 9 · DISPUTED 15 · UNVERIFIED 3 · MYTH 10 |
| Timing | synthesis ≈ 15 min (one model call over all evidence) |
| Cost | on the project's Cost card; it includes the failed attempts below, so it is not the cost of a clean run |

Found live and fixed (each with tests):

1. `railway.json` is ignored for new Railway services (Config as Code is
   deprecated): migrations never ran. Fixed by setting the service settings
   on Railway; DEPLOYMENT.md now lists them.
2. Railway's GitHub import split the monorepo into three broken services.
   Fixed by creating one Empty Service and connecting the repository.
3. A retrieved PDF contained NUL characters, which PostgreSQL rejects; one
   document failed the whole run, and each automatic retry re-paid the plan,
   48 searches and triage. Fixed: text cleaning, per-document failure, and
   saved progress so retries resume (`cc69dd9`).
4. Anthropic rejected the synthesis schema as too large to compile ("compiled
   grammar is too large"; an unpublished internal limit). Fixed with an
   automatic schema-in-instructions fallback (`d55b038`); the retry resumed at
   synthesis and reused every earlier step.
5. The Story page was hard to find on a phone: the only links were an inline
   link and a button below the jobs table, the "Story · In progress" stage box
   was not a link, and the dossier's "Story material" tab (research notes) did
   not point to it. Fixed: an Overview · Research dossier · Story bar on every
   project page, clickable stage boxes, a "Review story candidates" button,
   a pointer from the dossier's story material, pages that open at the top and
   fit a phone screen.
6. The first live story architecture (8 units, 9 sequences, ≈ $1.00 estimated
   for 2 model calls) failed its gate on one point: sequence 2 used a myth
   claim (C054) without a caveat. The reviewer removed it, but the rebuilt
   revision still had it: the evidence rules re-added it, most likely through
   a character, since naming one linked every claim that names them (the
   reviewer had found three unused claims in that sequence, C001, C054 and
   C066). Fixed: one firmest claim per character, none if the sequence already
   cites one of theirs; findings say what a linked claim was linked for. Retry
   reuses the two saved model calls and re-checks them with the fixed rules.
   The Story page now offers Retry and "Back to story selection" when a story
   job fails, and reloads the story when a run ends (it could show the
   superseded version).

Docker note: in the development sandbox, outbound TLS from inside Docker is
intercepted, so local image builds used a test-only copy of the Dockerfile
that trusts the sandbox CA. The committed Dockerfile is what Railway builds.

Story mining, live on the approved dossier v1 (2026-10-04): 24 candidates
proposed, none removed by the evidence rules or the critic (7 need a caveat),
8 proposed for the documentary, mining gate **PASSED**; 3 model calls,
≈ $1.87 estimated, 9 min 18 s. The first attempt failed on its first call,
before any work, because the Anthropic account's credit balance was too low;
a retry two minutes later succeeded.

## NOT YET VERIFIED LIVE

- **An anthology episode, or any part of one.** Episodes are off on
  production, and no Director or route exists yet. Every Stage 4 test runs
  on mock providers or scripted fakes. The exceptions are the episode media
  self-test and the streamed storage probe, which use no paid provider.
- **Say What?'s look.** The cartoon look has not passed the bar live: its
  second bench run scored 7, 8, 6, 5 and 5 against 6. LOOK3 is fixing the
  faults, and a third run follows.
- **The narrator on screen.** Not built (PRES).
- **A full-length animated render.** ANIMATION_ENGINE.md (Revisions 1–3)
  records look tests and renders of the Tulip opening only. No full film has
  been rendered, and no render's cost, time or memory is recorded here.
- **The Judge and the L1 autopilot.** Whether production sets
  `AUTOPILOT_ENABLED` is not recorded (the default is off), and channels
  start at L0. No gate decided by the real Judge and no autopilot run is
  recorded.
- **The Ideas agent and the Gate 1 Inbox**: no batch of ideas from the real
  model is recorded.
- **The Packager**: no package written by the real model is recorded.
- **The Publisher**: never connected to a YouTube channel and never
  uploaded. The YouTube client is not set on Railway yet; the owner will
  add it (*Owner actions outstanding*, above).
- **Storyboard Engine V1: one acceptance step is the operator's.** The
  preview ran live and v1 is approved (*STORYBOARD PREVIEW RUN* above).
  Pending: editing one shot of v1 (Shots tab → a shot's *Edit* → change a
  field → *Save … as a new version*), which makes v2 in review with v1
  unchanged and still approved; approving v2 would supersede v1. Not
  verified live: an approach switch or a re-plan of beats (paid jobs), a
  re-timing, a whole-script storyboard (it needs the whole narration and
  the VOICE gate), the STORYBOARD gate and STORYBOARD_APPROVED, and the
  server's refusal of visual generation (tested, not tried live).
- **Voice Engine V1: the regeneration test has not run live.** Run 3 was
  saved as the profile "House Documentary — Expressive", made the library
  default and used for Tulip, and its 11 takes were approved by the user.
  Pending the operator: the regeneration test with the production profile
  (and optionally a temporary override), on run 2 — a regeneration on run 3
  would make the approved storyboard's narration stale. Not verified live:
  a regeneration on ElevenLabs; a profile's
  settings other than the House narrator v1 voice settings; what
  `character-cost` counts under the configured model (recorded raw, never priced); whether
  dictionary phonemes are read correctly written between slashes (no
  dictionary was used: the opening's terms were still to decide); emphasis
  (reported as not expressed until tested); a full narration
  (`VOICE_MAX_CHARACTERS=12000` refuses it). The evidence will be the
  job's `voice regeneration summary` and `voice run summary` log lines.
- **Writing Engine 2** has not yet run with the real model. Tulip v5 is made
  by the *Human Narration Pass on v4* on the Script page (four model calls:
  the pass, the script editor with the narration checklist, the fact checker,
  the performance pass; v4 kept). The v4 run itself could not fact-check or
  mark performance because the Anthropic credit balance was too low: the
  credit must be topped up first. The job's final log entry carries the change
  report (totals and up to twelve before/after examples with the reasons);
  the Editorial tab shows every block. All tests use the fake model; no
  ElevenLabs audio was generated.
- **Writing Engine 2 limits** (deterministic heuristics, each erring towards
  refusing an edit or saying nothing rather than inventing): the narration
  guard counts hedges per kind, not per claim (a hedge moved from one claim
  to another with the count unchanged passes); a cited money comparison is
  accepted only in the evidence's own words (a paraphrase is refused); a
  dropped ordinal word ("at first") is refused as a lost figure; money
  reading gives no comparison where whose pay it is, or its period, cannot
  be told; the leak check reads bracketed and parenthesised directions in
  the narrator's words only (quotations and cast lines are the record's).
  An adversarial review (six lenses, each finding reproduced by a skeptic)
  and a second fix-and-review round preceded this deploy.
- **Script Quality Rules** acceptance rerun (Tulip Mania, 2026-10-05, v1 → v3
  with the same empty director's field as v2, `1297c10`): four calls ≈ $2.40
  estimated, 11.6 minutes; v2 superseded (kept). The refinement step returned
  2,227 words, 14:51 — inside the 15:00 maximum — and the performance marks
  took the saved v3 to 15:15 (v1 15:26, v2 15:59); 319 words removed and 294
  added, all 7 sections changed; claim C028 (background) and the figures 31
  and 438 dropped as passenger detail, nothing added; quality gate passed.
  The rules on v1 / v2 / v3: page syntax 7 / 16 / 0; meta-narration 3 / 1 / 0
  (one framing line allowed in the opening); a fictional device labelled two
  ways 0 / 1 / 0; three new names in one block 1 / 1 / 0; a person named
  without their role 1 / 0 / 0; one claim explained in four sections
  0 / 1 / 0; three numbers in a sentence 0 / 1 / 0; retellings 1 / 2 / 1 (the
  ending still re-explains the opening's legend, 7.6 → 1.1); section 7
  3:13 / 3:21 / 3:05 against a 2:24 share. Passenger facts: the rule flagged
  none in any version — the refiner cut them from the prompt's rules. Script
  editor 8 / 7 / 8 / 7 / 7; checklist 7 yes, 6 partly, no no; it found 2.6
  calling a dramatised telling "what probably happened" and some of v1's
  strong lines dropped. Both reviewers' patches were refused whole — the
  editor's 12 changes added 6 blocking findings, the fact checker's 2 added
  1 — so the fact checker's two MINOR issues (2.6; 4.9, a person named
  without the claim behind the deal) stay open for the editor. Not yet
  verified by these rules: passenger detection on real text; callbacks (the
  detector also took repeated hedges and a recurring source name for
  callbacks).
- **Narrative refinement** first live run (Tulip Mania, 2026-10-05, v1 → v2,
  no director's instructions, `69f21bc`): four calls ≈ $2.15 estimated, 9.8
  minutes. v2: 81 blocks, 2,319 words, 15:59 (v1: 75 blocks, 2,259 words,
  15:26); 167 words removed and 227 added, all 7 sections changed; no claims
  or figures added or dropped; quality gate passed (warnings: runtime near,
  beats told in other sections, 3 stretches of 76–78 s without a pause — v1
  had 6 of 79–91 s — section 7 long, 26 pronunciations to confirm, 5 visual
  details without claims — v1 had 16). Script editor 8 / 7 / 8 / 7 / 8
  (narrative, flow, clarity, emotion, ending; v1 7.5 / 6.5 / 7 / 6 / 7);
  checklist 6 yes, 6 partly, 1 no (runtime). The fact checker caught and
  fixed one unhedged PROBABLE statement the refinement introduced. The
  refiner's own change log misstated the length (about 1,900 words, 12:40):
  the measured figures above are what count.
- **Script Engine 1.0** first live run (Tulip Mania, 2026-10-05, architecture
  v3): script v1, 7 sections, 75 blocks, 2,259 words, 15:26 against a 12:30
  midpoint (10:00–15:00), quality gate passed (warnings: runtime near,
  beats told in other sections, stretches of 79–91 s without a pause, section
  7 long, 24 pronunciations to confirm, visual details without claims), five
  calls ≈ $2.42 estimated, 12.5 minutes.
- **The editorial revision loop and alternative angles**: no run with the real
  model yet. Everything above was tested with a scripted fake AI and synthetic
  data; how well the real model restructures from a brief, and how different
  its angles are, is still to be seen. Their real cost is not measured.
- **Story Engine 2.0**: deployed; the editor reports a successful first
  acceptance run. Its figures (cost, timing, gate results) are not recorded
  here.
- A story architecture that passes its gate with the real model, recorded
  here (engine 1's first run failed on the rules bug above; the gate results
  of the SE2 acceptance run are not recorded here).
- The cost of a clean research run end to end (the first run included failed
  attempts).

## MOCKED (runs, clearly labelled MOCK, does no real work)

| Area | Mock behaviour |
|---|---|
| Voice (when `VOICE_PROVIDER=mock`), video, storage (when `STORAGE_PROVIDER=mock`), render, publishing providers (and AI/research/image when set to `mock`) | $0 cost, realistic usage, `MOCK` labels, `MOCK_FAIL` failure trigger. With the mock voice the whole Voice Engine runs and every take is labelled MOCK (a beep and silence). The video, render and publishing slots have no real provider (`packages/providers/src/registry.ts`), so `/api/health` always says MOCK MODE (KNOWN_ISSUES KI-09); the dashboard's banner is gone since S4, and More > System says real or mock for each slot. The real renderer (`packages/render`) and the YouTube Publisher (`modules/judge/src/youtube.ts`) run outside those slots |
| All stage handlers except RESEARCH, STORY_MINING, STORY_ARCHITECTURE, STORY_ANGLES, SCRIPT, VOICE, VISUAL_PLAN, STORYBOARD_PREVIEW and ANIMATION_RENDER (and those when their providers are `mock`; VOICE and the storyboard need the real AI provider). On the status machine this means EDIT, RENDER, QA and PUBLISH are placeholders (`packages/pipeline/src/stages/mock-stages.ts`): the real MP4 comes from ANIMATION_RENDER, which does not move the project, so a project's status stops at STORYBOARD_APPROVED (KNOWN_ISSUES KI-13) | Call their provider interface once through the ledger and return a `{ mock: true, … }` result (the mock STORYBOARD_PREVIEW calls nothing). They create **no** story candidates, architectures or scripts (in mock mode; the script routes refuse to write one), storyboards, shots, infographics, timelines, renders or QA reports. While the storyboard is real, VISUAL_GENERATION and INFOGRAPHIC are held (refused, and failed in the worker without calling anything). The dashboard says which stages are real and which are MOCK placeholders |
| Storage (`STORAGE_PROVIDER=mock`) | In-memory; contents vanish on restart. Real narration refuses it |

## PLANNED (designed — interface/schema exists — not implemented)

- Real providers: Higgsfield (video); alternative research providers (Exa, Claude web search). Rendering and publishing are real but run outside the provider registry (see IMPLEMENTED)
- Writing creative artifacts: tables for infographics, timelines, renders and QA reports exist but nothing writes them for a film (an episode's QA writes a QA report per cut, B5, not wired yet; the script tables are written by Script Engine 1.0, the storyboard and shot tables by Storyboard Engine V1; the real render writes `animation_renders`, not the legacy `renders` table: KNOWN_ISSUES KI-08)
- Standalone worker deployment (entry point exists, not deployed); BullMQ queue (interface designed)
- Per-shot child jobs for visual generation fan-out
- Language versions beyond the master (schema ready; no translation stage, no UI to add a language)

## NOT YET BUILT (no code, no schema beyond notes)

- A model pass that proposes performance directions (directions are translated from the script's delivery marks); chunk sizes that adapt to the narrative structure; automatic reuse of unchanged takes in a new run for a new script version
- Anything generated from content opportunities: short scripts, voice, video, captions, renders, platform exports (the content package endpoint only resolves what would be used)
- Subtitle files for a film (its captions are burned in only; an episode's assembly writes SRT and VTT files, B5, which nothing uploads yet), sound design (an SFX and ambience bus), multilingual dubbing
- Visual generation from the storyboard's shot specs on the status machine (held; the animated render uses its own cast library instead), the continuity reference assets the storyboard requires, actual visual cost
- Infographic renderer, an edit/timeline stage on the status machine, independent final-video QA for a film (the ANIMATION gate judges a text report of the render: KNOWN_ISSUES KI-70; an episode's QA exists, B5, but is not wired)
- Localization/translation
- Analytics: the YouTube OAuth request includes the analytics scope (`modules/judge/src/youtube.ts:10`), but nothing ingests analytics
- The EpisodeDirector beyond its foundations (A5b), the episode routes and owner cards (A7), the episode pages and the rest of dashboard wave 2 (S5 to S13)
- The narrator on screen (PRES-1 to PRES-6; PRES-1 is building)
- Everything Say What? needs beyond the above: see IMPLEMENTATION_PLAN.md
- Editing artifacts in the dashboard (the brief's EDIT control), "regenerate" shortcut, artifact viewers
- User accounts/roles (single shared Basic-auth credential for now)
- CI pipeline and lint (tests run locally; no GitHub Actions workflow yet: KNOWN_ISSUES KI-90)
