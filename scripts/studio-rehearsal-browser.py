"""Optional Playwright journey for studio-rehearsal.mjs. No external target or persistent profile."""
import json
import os
import re
import secrets
import shutil
import sys
from pathlib import Path

ORDERS = "/api/billing/orders"
PLANS = "/api/billing/plans"
TOPIC = "How the oldest railway works"
NARRATION = "Last train leaves tonight.\nLook at the clock. " + "Tick. " * 51 + "Midnight."
BOARD = os.environ.get("STUDIO_REHEARSAL_BOARD") == "1"
EPISODE = os.environ.get("STUDIO_REHEARSAL_EPISODE") == "1"


def button(page, name):
    return page.get_by_role("button", name=re.compile(name, re.I))


def fits(page):
    page.evaluate("document.fonts.ready")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")


def direct_board(buyer, origin):
    from playwright.sync_api import expect

    # Keep the initial handoff and classic brief checks. Only one path requests a quote.
    buyer.goto(origin + "/orders?new=SAMPLE&studio=1")
    button(buyer, r"^Director\b").click()
    buyer.get_by_label("Video brief").fill(TOPIC)
    buyer.get_by_label("Source notes or key details").fill("Do not narrate this reference")
    buyer.get_by_label("Video format").select_option("shorts")
    fits(buyer)
    button(buyer, "Plan three scenes").click()

    def approve(stage):
        action = button(buyer, "Approve " + stage)
        action.wait_for()
        fits(buyer)
        action.click()

    for stage in ("research", "script", "storyboard"):
        approve(stage)
    styles = buyer.get_by_role("group", name="Illustration style")
    button(styles, "^Blueprint$").click()
    button(buyer, "^Add host$").click()
    buyer.get_by_label("Host name").fill("Piper")
    buyer.get_by_label("Hair style").select_option("curls")
    buyer.locator("summary").filter(has_text="Channel identities").click()
    buyer.get_by_label("Identity name").fill("Blue channel")
    button(buyer, "Save identity").click()
    buyer.get_by_text("Identity saved.", exact=False).wait_for()
    fits(buyer)
    button(styles, "^Coastal$").click()
    button(buyer, "Apply to draft").click()
    expect(button(styles, "^Blueprint")).to_have_attribute("aria-pressed", "true")
    button(buyer, "^Compare$").click()
    buyer.get_by_role("heading", name="Before and after").wait_for()
    fits(buyer)
    button(buyer, "Close comparison").click()
    # Re-applying a different channel requires reviewing the plan in order again.
    button(buyer, "^Review Research$").click()
    for stage in ("research", "script", "storyboard", "artwork"):
        approve(stage)

    sound = buyer.get_by_role("region", name="Sound desk")
    button(sound, "^Bright").click()
    sound.get_by_label("Accent").select_option("en-AU")
    sound.get_by_label("Soundtrack").select_option("pulse")
    sound.get_by_label("Scene intro effect").select_option("chime")
    approve("voice")
    approve("editing")
    approve("final QA")
    quote = button(buyer, "Get instant quote")
    expect(quote).to_be_enabled()
    fits(buyer)
    # A new draft starts on Research. Reload must restore the approved draft.
    buyer.reload()
    expect(quote).to_be_enabled(timeout=25000)
    fits(buyer)


def verify_board(order):
    creative = order["creative"]
    board = creative["board"]
    assert order["brief"] == TOPIC and not creative.get("direction")
    assert board["mode"] == "director" and board["approved"] == 7
    assert board["style"] == "blueprint" and board["format"] == "shorts"
    assert board["research"] == "Do not narrate this reference"
    assert board["research"] not in creative["script"]
    assert board["host"]["name"] == "Piper" and board["host"]["hair"] == "curls"
    assert creative["kit"]["voice"] == "bright" and board["accent"] == "en-AU"
    assert board["score"] == "pulse" and board["sfx"] == "chime"
    scenes = board["scenes"]
    assert len(scenes) == 3 and all(s["visual"].strip() and s["narration"].strip() for s in scenes)
    assert creative["script"] == "\n".join(s["narration"].strip() for s in scenes)


def request_anthology(buyer, origin):
    from playwright.sync_api import expect

    buyer.goto(origin + "/orders?new=SAMPLE&studio=1")
    buyer.get_by_label("Video brief").fill(TOPIC)
    button(buyer, "^30 min$").click()
    button(buyer, "^Anthology").click()
    buyer.get_by_label("Story count").select_option("5")
    buyer.get_by_label("Story 1 title").fill("Night train")
    budget = buyer.get_by_role("region", name="Budget preview")
    budget.get_by_text("Above the current production limit").wait_for()
    button(budget, "Compare 2 min").click()
    button(budget, "Apply 2 min timing").wait_for()
    assert buyer.get_by_label("Story 1 title").input_value() == "Night train"
    button(budget, "Close comparison").click()
    fits(buyer)
    outline = buyer.get_by_role("region", name="Episode outline")
    button(outline, "^Next part$").click()
    expect(outline.get_by_label("Outline position")).to_have_value("360")
    fits(buyer)
    button(buyer, "Open episode script").click()
    buyer.get_by_label("Story 1 narration").fill(NARRATION)
    buyer.get_by_label("Reading pace").select_option("relaxed")
    buyer.get_by_role("combobox", name="Illustration", exact=True).select_option("noir")
    buyer.get_by_label("Host appearance").select_option("hide")
    button(buyer, "^Detail framing$").click()
    buyer.get_by_label("Camera movement", exact=True).select_option("pan")
    button(buyer, "Narration cues for Story 1").click()
    button(outline, r"Look at the clock").click()
    expect(outline.locator(".sbp-caption")).to_have_text("Look at the clock.")
    fits(buyer)
    button(buyer, "^Story 2").last.click()
    expect(outline.get_by_label("Outline position")).to_have_value("360")
    buyer.get_by_label("Story 2 narration").fill("Next stop, sunrise.")
    buyer.reload()
    expect(buyer.get_by_label("Story 1 narration")).to_have_value(NARRATION)
    for label, filename in [("Chapters", "chapters.txt"), ("Script", "narration.txt"), ("Captions", "captions.srt"),
                            ("WebVTT", "captions.vtt"), ("Engine plan", "engine-plan.json")]:
        with buyer.expect_download() as result:
            button(buyer, "^" + label + r" \.").click()
        download = result.value
        assert download.suggested_filename == filename
        content = Path(download.path()).read_text(encoding="utf-8")
        assert TOPIC not in content or label == "Chapters"
        if label == "Captions":
            assert "00:06:00,000 --> " in content and "Next stop, sunrise." in content
        elif label == "Engine plan":
            plan = json.loads(content)
            assert plan["schema"] == "studio.plan.v1" and plan["structure"] == "anthology"
            assert all(set(part) == {"title", "seconds"} for part in plan["parts"])
            assert plan["parts"][0] == {"title": "Night train", "seconds": 360}
            assert "Midnight." not in content
        elif label == "WebVTT":
            assert "00:06:00.000 --> " in content and "Next stop, sunrise." in content
        elif label == "Script":
            assert content == NARRATION + "\n\nNext stop, sunrise."
        else:
            assert content.startswith("00:00 Night train\n06:00 ") and "Next stop, sunrise." not in content
        download.delete()
    button(buyer, "Review episode").click()
    frames = buyer.get_by_role("region", name="Opening frame review")
    with buyer.expect_response(lambda r: r.url == origin + ORDERS + "/proof") as proof:
        button(frames, "^Preview opening frame$").click()
    assert proof.value.ok and "no-store" in proof.value.headers["cache-control"]
    settings = proof.value.request.post_data_json
    assert settings["title"] == "Night train" and settings["shot"] == "detail" and settings["motion"] == "pan"
    assert "Midnight." not in str(settings) and TOPIC not in str(settings)
    frames.get_by_role("img", name="Rehearsal opening for Night train").wait_for()
    fits(buyer)
    button(frames, "^Approve this frame$").click()
    frames.get_by_text("1 of 5 checked").wait_for()
    opt_in = buyer.get_by_label("Include estimated SRT")
    assert not opt_in.is_checked()
    opt_in.check()
    request = button(buyer, "Request custom quote")
    request.wait_for()
    fits(buyer)
    with buyer.expect_response(lambda r: r.url == origin + ORDERS and r.request.method == "POST") as submitted:
        request.click()
    assert submitted.value.status == 201
    order = submitted.value.json()
    assert order["kind"] == "EPISODE" and order["status"] == "REQUESTED" and order["targetSeconds"] == 1800
    episode = order["creative"]["board"]["episode"]
    assert "frames" not in order["creative"]["board"]
    assert episode["deliveryCaptions"] is True
    assert episode["minutes"] == 30 and episode["structure"] == "anthology"
    assert [part["seconds"] for part in episode["parts"]] == [360] * 5
    assert episode["parts"][0]["title"] == "Night train"
    assert episode["parts"][0]["narration"] == NARRATION
    assert "Midnight." not in order["creative"]["script"]
    buyer.wait_for_url(origin + "/orders?project=" + order["id"])
    buyer.get_by_text("The studio is reviewing your brief", exact=False).wait_for()
    # A compact order list must not create a blank remix when the private
    # single-order read is interrupted.
    buyer.route(origin + ORDERS + "/" + order["id"], lambda route: route.abort(), times=1)
    buyer.reload()
    button(buyer, "^Retry script$").wait_for()
    assert not buyer.get_by_text("Submitted storyboard", exact=True).count()
    button(buyer, "^Retry script$").click()
    buyer.get_by_text("Submitted storyboard", exact=True).wait_for()
    fits(buyer)
    return order["id"]


def blocked_episode_quote(owner, buyer, get, origin, order_id):
    assert get(buyer, "/api/studio/session")["user"]["role"] == "CLIENT"
    assert buyer.request.get(origin + ORDERS + "/health", max_redirects=0).status == 403

    def unchanged():
        order, = get(buyer, ORDERS)["orders"]
        assert order["id"] == order_id and order["status"] == "REQUESTED"
        assert order["quoteVersion"] == 0 and order["priceCents"] is None
        assert order["acceptedAt"] is None and not order.get("production")
        assert not order.get("ownerEconomics")
        wallet = get(buyer, PLANS)
        assert wallet["availableCents"] == wallet["reservedCents"] == 0
        health = get(owner, ORDERS + "/health")
        assert health["slots"]["used"] == health["audit"]["issueCount"] == 0
        budget = health["capacity"]
        assert budget["activeOrders"] == budget["committedCents"] == budget["usedCents"] == 0
        assert budget["freeCents"] == 2000

    unchanged()
    owner.goto(origin + "/orders")
    # A high synthetic price clears the margin check but cannot lift a production cap.
    owner.get_by_label("Price before credit (USD)").fill("1000.00")
    fits(owner)
    url = origin + ORDERS + "/" + order_id + "/quote"
    with owner.expect_response(lambda r: r.url == url and r.request.method == "POST") as attempt:
        button(owner, "^Send quote$").click()
    assert attempt.value.status == 409 and "spending limits" in attempt.value.json()["message"]
    owner.get_by_role("alert").filter(has_text="spending limits").wait_for()
    fits(owner)
    unchanged()


def paused_at(page, seconds):
    # Chromium updates currentTime before a seek has finished. Do not ask
    # for another cue until the matching frame is available.
    page.wait_for_function("""t => {
        const v = document.querySelector('video');
        return v && v.paused && !v.seeking && v.readyState >= 1 && Math.abs(v.currentTime - t) < .05;
    }""", arg=seconds)


def remix_episode(buyer, get, origin, proposal):
    # A shorter cut is a separate, explicitly requested order. Never shrink the
    # customer's original brief to force it through the production budget.
    buyer.get_by_text("Submitted storyboard", exact=True).click()
    with buyer.expect_response(lambda r: r.url == origin + ORDERS + "/" + proposal + "/production-check") as check:
        button(buyer, "Check production inputs").click()
    assert check.value.ok and "no-store" in check.value.headers["cache-control"]
    compiled = check.value.json()
    assert compiled["plan"] == "anthology" and compiled["transitions"] == 4
    first = compiled["openings"][0]
    assert first["motion"] == "PAN" and first["shot"] == "CLOSE_UP" and first["style"] == "noir"
    assert first["readSeconds"] == 33 and first["durationMs"] == 360000
    assert "Midnight." not in check.value.text() and TOPIC not in check.value.text()
    fits(buyer)
    buyer.get_by_role("link", name="Remix this board").click()
    budget = buyer.get_by_role("region", name="Budget preview")
    button(budget, "Compare 2 min").click()
    button(budget, "Apply 2 min timing").click()
    budget.get_by_text("US$32.00 in test credit").wait_for()
    assert buyer.get_by_label("Story 1 title").input_value() == "Night train"
    button(buyer, "Open episode script").click()
    assert buyer.get_by_label("Story 1 narration").input_value() == NARRATION
    assert buyer.get_by_label("Reading pace").input_value() == "relaxed"
    button(buyer, "^Balance timing$").click()
    assert not button(buyer, "^Balance timing$").count()
    fits(buyer)
    button(buyer, "Review episode").click()
    assert not buyer.get_by_label("Include estimated SRT").is_checked()
    buyer.get_by_label("Include estimated SRT").check()
    with buyer.expect_response(lambda r: r.url == origin + ORDERS and r.request.method == "POST") as quoted:
        button(buyer, "Get instant quote").click()
    assert quoted.value.status == 201
    short = quoted.value.json()
    assert short["id"] != proposal and short["targetSeconds"] == 120 and short["totalCents"] == 3200
    assert short["status"] == "QUOTED" and short["kind"] == "EPISODE"
    parts = short["creative"]["board"]["episode"]["parts"]
    assert parts[0]["seconds"] == 33 and sum(p["seconds"] for p in parts) == 120
    assert parts[0]["shot"] == "detail" and parts[0]["motion"] == "pan"
    assert parts[0]["style"] == "noir" and parts[0]["host"] is False and parts[0]["narration"] == NARRATION
    button(buyer, "Add .*test credit").click()
    button(buyer, "^Confirm$").click()
    button(buyer, "Accept quote").click()
    buyer.get_by_label("I own or have permission").check()
    button(buyer, "Confirm reservation").click()
    buyer.locator('video[src$="/preview/1/master"]').wait_for(timeout=120000)
    buyer.wait_for_function('document.querySelector("video")?.readyState >= 1', timeout=25000)
    assert buyer.locator("video").evaluate("v => Math.abs(v.duration - 120) < 0.5")
    cuts = buyer.get_by_role("region", name="Review cuts")
    for label, moment in [("Before cut", 32.5), ("At cut", 33), ("After cut", 33.5)]:
        button(cuts, "^" + label + "$").click()
        paused_at(buyer, moment)
    assert get(buyer, PLANS)["reservedCents"] == 3200
    fits(buyer)
    return ORDERS + "/" + short["id"], parts[1]["seconds"]


def revise_artwork(owner, buyer, get, origin, order_path, part_seconds):
    from playwright.sync_api import expect

    button(buyer, "Request changes").click()
    notes = buyer.locator("textarea[name=notes]")
    notes.fill("Keep the opening unchanged.")
    button(buyer, "Change one part").click()
    buyer.get_by_label("Part to revise", exact=True).select_option("1")
    buyer.get_by_label("New framing", exact=True).select_option("detail")
    buyer.get_by_label("New movement", exact=True).select_option("push")
    button(buyer, "Jump to part 2 at 0:33").click()
    paused_at(buyer, 33)
    expect(button(buyer, "Send camera change")).to_be_disabled()
    still = buyer.get_by_role("region", name="Camera framing preview")
    with buyer.expect_response(lambda r: r.url == origin + ORDERS + "/proof") as frame:
        button(still, "^Preview opening frame$").click()
    assert frame.value.ok and "no-store" in frame.value.headers["cache-control"]
    spec = frame.value.request.post_data_json
    assert spec["index"] == 1 and spec["shot"] == "detail" and spec["motion"] == "push"
    assert "narration" not in spec and "Night train" not in frame.value.request.post_data
    still.get_by_role("img").wait_for()
    buyer.get_by_label("New movement", exact=True).select_option("pan")
    expect(still.get_by_role("img")).to_have_count(0)
    buyer.get_by_label("New movement", exact=True).select_option("push")
    buyer.get_by_label("New artwork style", exact=True).select_option("botanical")
    with buyer.expect_response(lambda r: r.url == origin + ORDERS + "/proof") as restyled:
        button(still, "^Preview opening frame$").click()
    assert restyled.value.ok and restyled.value.request.post_data_json["style"] == "botanical"
    assert "narration" not in restyled.value.request.post_data_json
    expect(still.get_by_role("img")).to_be_visible()
    assert get(buyer, order_path)["revisionsUsed"] == 0
    fits(buyer)
    buyer.get_by_label("Discard my unsent notes", exact=False).check()
    with buyer.expect_response(lambda r: r.url == origin + order_path + "/revise") as revised:
        button(buyer, "Send artwork change").click()
    assert revised.value.ok
    revision = revised.value.request.post_data_json
    assert revision["partRevision"] == {"index": 1, "shot": "detail", "motion": "push", "style": "botanical"}
    assert revision["requestId"] and "Keep the opening" not in revision["notes"]
    jump = button(buyer, "Jump to part 2 in preview v2")
    jump.wait_for(timeout=120000)
    buyer.wait_for_function('document.querySelector("video")?.readyState >= 1')
    jump.click()
    paused_at(buyer, 33)
    assert get(buyer, PLANS)["reservedCents"] == 3200
    assert buyer.request.get(origin + order_path + "/preview/1/master").status == 404
    assert buyer.request.get(origin + order_path + "/delivery/2/master").status == 404
    updated = get(buyer, order_path)
    assert updated["partRevision"] == revision["partRevision"] and "partExpense" not in updated["production"]
    cost = (part_seconds * 80 + 59) // 60
    expense = get(owner, order_path)["production"]["partExpense"]
    assert expense == {"kind": "artwork", "seconds": part_seconds, "pendingCents": 0, "spentCents": cost}
    inputs = get(buyer, order_path + "/production-check")["openings"]
    assert inputs[0]["motion"] == "PAN" and inputs[1]["motion"] == "PUSH_IN"
    assert inputs[1]["style"] == "botanical"
    fits(buyer)

    return expense


def revise_narration(owner, buyer, get, origin, order_path, expense):
    from playwright.sync_api import expect

    review = buyer.get_by_role("region", name="Private script preview")
    button(review, "Show private script").click()
    cue = review.get_by_test_id("preview-script-cue")
    expect(cue).to_have_text("Next stop, sunrise.")
    button(buyer, "Request changes").click()
    button(buyer, "Change one part").click()
    buyer.get_by_label("Part to revise", exact=True).select_option("1")
    button(buyer, "Edit narration").click()
    narration = buyer.get_by_label("Revised narration", exact=True)
    expect(narration).to_have_value("Next stop, sunrise.")
    send = button(buyer, "Send narration change")
    expect(send).to_be_disabled()
    narration.fill("Too many words. " * 25)
    expect(send).to_be_disabled()
    line = "The platform is empty. The station clock strikes."
    narration.fill(line)
    buyer.get_by_label("Reading pace", exact=True).select_option("relaxed")
    fits(buyer)
    assert get(buyer, order_path)["revisionsUsed"] == 1
    with buyer.expect_response(lambda r: r.url == origin + order_path + "/revise") as rewrite:
        send.click()
    assert rewrite.value.ok
    request = rewrite.value.request.post_data_json
    assert request["scriptRevision"] == {"index": 1, "narration": line, "pace": "relaxed"}
    assert "partRevision" not in request and line not in request["notes"]
    jump = button(buyer, "Jump to part 2 in preview v3")
    jump.wait_for(timeout=120000)
    buyer.wait_for_function('document.querySelector("video")?.readyState >= 1')
    expect(button(review, "Show private script")).to_be_visible()
    expect(cue).to_have_count(0)
    jump.click()
    paused_at(buyer, 33)
    button(review, "Show private script").click()
    expect(cue).to_have_text("The platform is empty.")
    button(review, "Next cue").click()
    expect(cue).to_have_text("The station clock strikes.")
    paused_at(buyer, 35.5)
    button(review, "Previous cue").click()
    paused_at(buyer, 33)
    expect(cue).to_have_text("The platform is empty.")
    fits(buyer)
    assert not button(buyer, "Request changes").count()
    assert get(buyer, PLANS)["reservedCents"] == 3200
    assert buyer.request.get(origin + order_path + "/preview/2/master").status == 404
    assert buyer.request.get(origin + order_path + "/delivery/3/vtt").status == 404
    assert line not in json.dumps(get(buyer, ORDERS + "?omitScripts=1"))
    assert get(owner, order_path)["production"]["partExpense"] == {**expense, "kind": "narration"}
    check = get(buyer, order_path + "/production-check")["openings"][1]
    assert check["style"] == "botanical" and check["words"] == 8 and check["readSeconds"] == 5


def deliver_shorter_episode(owner, buyer, get, origin, proposal, order_path, cost):
    button(buyer, "Approve preview v3").click()
    button(buyer, "Approve and pay").click()
    buyer.locator('a[download][href$="/delivery/3/master"]').wait_for()
    path = order_path + "/delivery/3/master"
    media = buyer.request.get(origin + path, max_redirects=0)
    assert media.ok and media.body()[4:8] == b"ftyp" and "no-store" in media.headers["cache-control"]
    extra = origin + path[:-len("master")]
    assert buyer.request.get(extra + "chapters").json()[1]["startMs"] == 33000
    for name, start in [("srt", "00:00:33,000"), ("vtt", "00:00:33.000")]:
        track = buyer.request.get(extra + name, max_redirects=0)
        assert track.ok and "no-store" in track.headers["cache-control"]
        assert start + " --> " in track.text() and "The station clock strikes." in track.text()
        assert "Next stop, sunrise." not in track.text()
    original = get(buyer, ORDERS + "/" + proposal)
    assert "previewJoins" not in original
    assert original["status"] == "REQUESTED" and original["targetSeconds"] == 1800 and original["priceCents"] is None
    assert original["creative"]["board"]["episode"]["parts"][0]["seconds"] == 360
    wallet = get(buyer, PLANS)
    assert wallet["reservedCents"] == wallet["availableCents"] == 0
    report = get(owner, "/api/billing/growth")
    assert report["funnel"]["revenueCents"] == 3200 and report["capacity"]["budget"]["usedCents"] == 160 + 2 * cost
    assert get(owner, ORDERS + "/health")["audit"]["issueCount"] == 0
    buyer.get_by_label("Account menu").click()
    button(buyer, "^Sign out$").click()
    buyer.get_by_role("heading", name="Sign in", exact=True).wait_for()
    assert buyer.request.get(origin + path, max_redirects=0).status == 401
    for name in ["srt", "vtt", "chapters"]:
        assert buyer.request.get(extra + name, max_redirects=0).status == 401
    assert buyer.request.get(origin + ORDERS + "/" + proposal, max_redirects=0).status == 401
    assert get(owner, "/api/studio/session")["user"]["role"] == "OWNER"


def registration_change(owner, origin, action, paused):
    path = origin + "/api/billing/prospects/registration"
    with owner.expect_response(lambda r: r.url == path and r.request.method == "POST") as result:
        button(owner, "^" + action + "$").click()
    assert result.value.ok
    saved = result.value.json()
    assert saved["limit"] == 1 and saved["paused"] is paused


def registration_controls(owner, buyer, get, origin):
    from playwright.sync_api import expect

    # One free client place. A public visitor can check availability but
    # cannot inspect the applicant list or the studio's registration policy.
    owner.get_by_text("Invitation only", exact=True).first.wait_for()
    assert buyer.request.get(origin + "/api/billing/prospects", max_redirects=0).status == 401
    button(owner, "^Edit limit$").click()
    owner.get_by_label("Client limit").fill("1")
    fits(owner)
    registration_change(owner, origin, "Save limit", False)
    policy = get(owner, "/api/billing/prospects")["registration"]
    assert policy["remaining"] == 1 and policy["hold"] is None
    assert get(buyer, "/api/showcase")["open"]

    registration_change(owner, origin, "Pause registration", True)
    owner.get_by_text("Waitlist only", exact=True).first.wait_for()
    expect(button(owner, "^Approve application$")).to_be_disabled()
    assert not get(buyer, "/api/showcase")["open"]
    fits(owner)
    button(owner, "^Resume registration$").click()
    button(owner, "^Confirm resume$").wait_for()
    assert get(owner, "/api/billing/prospects")["registration"]["paused"]
    registration_change(owner, origin, "Confirm resume", False)
    owner.get_by_text("Invitation only", exact=True).first.wait_for()
    expect(button(owner, "^Approve application$")).to_be_enabled()
    assert get(buyer, "/api/showcase")["open"]


def apply(owner, buyer, get, origin):
    buyer.goto(origin + "/start/channels")
    buyer.get_by_label("Channel name").fill("Station Zero")
    buyer.get_by_label("Niche or audience").fill("Science")
    buyer.get_by_label("Your first story").fill(TOPIC)
    fits(buyer)
    button(buyer, "Choose look").click()
    button(buyer, "^Warm").first.click()
    button(buyer, "Review my plan").click()
    buyer.get_by_label("Display name").fill("Pilot")
    buyer.get_by_label("Email").fill("pilot@example.test")
    button(buyer, "Join waitlist").click()
    buyer.get_by_text("You’re on the waitlist.").wait_for()
    fits(buyer)
    assert "pilot@example.test" not in buyer.locator("body").inner_text()

    owner.goto(origin + "/growth")
    button(owner, "^Access").click()
    registration_controls(owner, buyer, get, origin)
    button(owner, "Approve application").click()
    button(owner, "Create invitation").click()
    invite = owner.get_by_label("Invitation link").input_value()
    assert invite.startswith(origin + "/#invite=")
    owner.get_by_text("Waitlist only", exact=True).first.wait_for()
    reserved = get(owner, "/api/billing/prospects")["registration"]
    assert reserved["hold"] == "full" and reserved["remaining"] == 0
    assert reserved["invited"] == 1 and reserved["clients"] == 0
    assert not get(buyer, "/api/showcase")["open"]
    fits(owner)
    # A pause stops new invitations, leaving this already reserved place usable.
    registration_change(owner, origin, "Pause registration", True)
    button(owner, "^Resume registration$").wait_for()
    buyer.route("**/api/billing/onboarding", lambda route: route.abort(), times=1)
    buyer.goto(invite)
    buyer.locator("input[name=name]").fill("Applicant")
    buyer.locator("input[name=password]").fill(secrets.token_hex(18))
    button(buyer, "Accept invitation").click()
    buyer.wait_for_url(origin + "/orders?new=SAMPLE&welcome=1")
    joined = get(owner, "/api/billing/prospects")["registration"]
    assert joined["paused"] and joined["clients"] == 1 and joined["invited"] == 0
    assert buyer.request.get(origin + "/api/billing/prospects", max_redirects=0).status == 403
    button(owner, "^Resume registration$").click()
    registration_change(owner, origin, "Confirm resume", False)
    assert get(owner, "/api/billing/prospects")["registration"]["hold"] == "full"
    button(buyer, "Retry saved brief").click()
    assert buyer.locator("textarea[name=brief]").input_value() == TOPIC
    button(buyer, "After dark").click()
    button(buyer, "Continue").click()
    assert buyer.get_by_label("Brand or channel name").input_value() == "Station Zero"
    assert buyer.get_by_label("Framing").input_value() == "detail"
    buyer.get_by_label("Opening title", exact=True).fill("The night train")
    buyer.get_by_label("Framing").select_option("medium")
    buyer.get_by_label("Music direction").select_option("ambient")
    fits(buyer)
    button(buyer, "Continue").click()
    buyer.get_by_text("Plan your 30 seconds", exact=True).click()
    buyer.get_by_label("Opening narration").fill("The platform is empty.")
    button(buyer, "10–20s").click()
    buyer.get_by_label("Turn narration").fill("A whistle breaks the silence.")
    button(buyer, "20–30s").click()
    buyer.get_by_label("Ending narration").fill("One last train.")
    fits(buyer)
    button(buyer, "Review brief").click()
    buyer.get_by_role("button", name="Edit creative direction").wait_for()
    assert "Medium shot" in buyer.locator("body").inner_text()
    fits(buyer)
    if EPISODE:
        return
    if BOARD:
        direct_board(buyer, origin)
    button(buyer, "Get instant quote").click()
    button(buyer, "Add .*test credit").wait_for()
    fits(buyer)


def reserve(owner, buyer, get, origin):
    assert get(buyer, "/api/studio/session")["user"]["role"] == "CLIENT"
    assert buyer.request.get(origin + "/api/billing/growth", max_redirects=0).status == 403
    assert get(buyer, PLANS)["availableCents"] == 0
    order, = get(buyer, ORDERS)["orders"]
    if BOARD:
        verify_board(order)
        buyer.get_by_text("Submitted storyboard", exact=True).click()
        player = buyer.get_by_role("region", name="Storyboard preview")
        button(player, "Show scene 2").click()
        assert player.get_by_label("Storyboard position").input_value() == "10"
        assert button(player, "Storyboard audio").get_attribute("aria-pressed") == "false"
        fits(buyer)
    else:
        creative = order["creative"]
        assert creative["kit"]["look"] == "cinematic"
        direction = creative["direction"]
        assert "The night train" in direction["visuals"] and "Medium shot" in direction["visuals"]
        assert "Ambient textures" in direction["narration"] and direction["structure"] == "mystery"
        assert all(line in creative["script"] for line in ["platform is empty", "whistle breaks", "One last train"])

    def intake(closed):
        version = get(owner, ORDERS + "/health")["intake"]["version"]
        response = owner.request.post(origin + ORDERS + "/intake", max_redirects=0,
                                      headers={"x-studio-action": "1", "x-studio-member": get(owner, "/api/studio/session")["user"]["id"]},
                                      data={"closed": closed, "version": version})
        assert response.ok and response.json()["closed"] is closed

    # Change eligibility after confirmation was displayed, before the POST arrives.
    button(buyer, "Add .*test credit").click()
    intake(True)
    with buyer.expect_response(lambda r: r.url == origin + PLANS and r.request.method == "POST") as result:
        button(buyer, "^Confirm$").click()
    assert result.value.status == 409
    wallet = get(buyer, PLANS)
    assert wallet["availableCents"] == wallet["reservedCents"] == 0
    assert get(owner, ORDERS + "/health")["slots"]["used"] == 0
    intake(False)
    buyer.reload()
    button(buyer, "Add .*test credit").click()
    button(buyer, "^Confirm$").click()
    button(buyer, "Accept quote").click()
    assert get(buyer, PLANS)["availableCents"] == 1800
    button(buyer, "Confirm reservation").wait_for()
    assert button(buyer, "Confirm reservation").is_disabled()
    buyer.get_by_label("I own or have permission").check()
    button(buyer, "Confirm reservation").click()
    buyer.locator("video").wait_for(timeout=120000)
    wallet = get(buyer, PLANS)
    assert wallet["reservedCents"] == 1800 and wallet["availableCents"] == 0


def review(buyer, get):
    def ready():
        buyer.wait_for_function('document.querySelector("video")?.readyState >= 1')
        if BOARD:
            assert buyer.locator("video").evaluate("v => Math.abs(v.duration - 30) < 0.5")

    ready()
    fits(buyer)
    button(buyer, "Request changes").click()
    video = buyer.locator("video")
    video.evaluate("v => v.currentTime = 5")
    button(buyer, "Mark current time").click()
    buyer.get_by_label("Change at 0:05").fill("Hold longer on the station.")
    notes = buyer.locator("textarea[name=notes]")
    notes.fill("Improve the pacing")
    video.dispatch_event("error")
    button(buyer, "Reload preview").click()
    assert notes.input_value() == "Improve the pacing"
    attempts = []

    def interrupt(route):
        attempts.append(route.request.post_data_json)
        if len(attempts) == 1:
            route.abort()
        else:
            route.fallback()

    buyer.route("**/api/billing/orders/*/revise", interrupt)
    button(buyer, "Send feedback").click()
    buyer.get_by_text("Couldn’t confirm feedback", exact=False).wait_for()
    button(buyer, "Send feedback").click()
    buyer.get_by_text("Feedback received", exact=True).wait_for()
    assert len(attempts) == 2 and attempts[0] == attempts[1] and attempts[0]["requestId"]
    jump = button(buyer, "Jump to 0:05 in preview v2")
    jump.wait_for(timeout=120000)
    ready()
    jump.click()
    assert video.evaluate("v => v.currentTime") == 5
    assert not button(buyer, "Request changes").count()
    assert get(buyer, PLANS)["reservedCents"] == 1800
    fits(buyer)
    button(buyer, "Approve preview v2").click()
    button(buyer, "Approve and pay").click()
    buyer.locator('a[download][href$="/delivery/2/master"]').wait_for()
    fits(buyer)


def delivery(owner, buyer, origin, get):
    order, = get(buyer, ORDERS)["orders"]
    assert order["status"] == "DELIVERED" and order["revisionsUsed"] == 1
    if BOARD:
        verify_board(order)
        assert order["approvedVersion"] == 2
    path = ORDERS + "/" + order["id"] + "/delivery/2/master"
    assert buyer.locator('a[download][href$="/delivery/2/master"]').get_attribute("href") == path
    first, second = [buyer.request.get(origin + path, max_redirects=0) for _ in range(2)]
    assert first.ok and second.ok and first.body()[4:8] == b"ftyp" and first.body() == second.body()
    assert "no-store" in first.headers["cache-control"]
    wallet = get(buyer, PLANS)
    assert wallet["reservedCents"] == wallet["availableCents"] == 0
    report = get(owner, "/api/billing/growth")
    assert report["funnel"]["revenueCents"] == 1800
    assert report["capacity"]["budget"]["usedCents"] == 80
    assert get(owner, ORDERS + "/health")["audit"]["issueCount"] == 0

    # Leave a delivery open while signing out from another tab in this profile.
    sibling = buyer.context.new_page()
    sibling.goto(buyer.url)
    sibling.locator("a[download]").first.wait_for()
    sibling.get_by_label("Account menu").click()
    button(sibling, "^Sign out$").click()
    for page in (sibling, buyer):
        page.get_by_role("heading", name="Sign in", exact=True).wait_for(timeout=8000)
        assert page.url == origin + "/" and not page.locator("a[download]").count()
        assert TOPIC not in page.locator("body").inner_text()
    assert buyer.request.get(origin + path, max_redirects=0).status == 401
    assert get(owner, "/api/studio/session")["user"]["role"] == "OWNER"


def run():
    # The parent maps exit codes to safe diagnostics. Never print exceptions,
    # Playwright call logs, private URLs, cookies or test passwords.
    stage = 2
    try:
        from playwright.sync_api import sync_playwright
        config = json.load(sys.stdin)
        executable = config.get("executable") or shutil.which("chromium") or shutil.which("google-chrome")
        if not executable or not __debug__:
            return stage
        origin = "http://127.0.0.1:" + str(int(config["port"]))
        errors = []

        def restrict(route):
            if route.request.url.startswith(origin + "/"):
                route.continue_()
            else:
                errors.append("external request")
                route.abort()

        def get(page, path):
            response = page.request.get(origin + path, max_redirects=0)
            assert response.ok
            return response.json()

        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=executable, headless=True,
                                         args=["--disable-background-networking", "--no-proxy-server",
                                               "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"])
            stage = 3

            def setup(width):
                context = browser.new_context(viewport={"width": width, "height": 820}, service_workers="block")
                context.set_default_timeout(25000)
                context.route("**/*", restrict)
                context.on("weberror", lambda _: errors.append("page error"))
                return context.new_page()

            owner, buyer = setup(360), setup(320)
            session = get(owner, "/api/studio/session")
            workspace = session["workspace"]
            assert session["mode"] == "accounts" and session["user"] is None
            assert workspace["id"] == config["id"] and workspace["kind"] == "customer"
            assert workspace["billing"] == "sandbox" and workspace["storefront"] == "beta"
            owner.goto(origin + "/orders")
            owner.locator("input[name=email]").fill(config["email"])
            owner.locator("input[name=password]").fill(config["password"])
            with owner.expect_response("**/api/studio/login") as login:
                button(owner, "^Sign in$").click()
            assert login.value.ok and get(owner, "/api/studio/session")["user"]["role"] == "OWNER"
            assert get(owner, ORDERS)["automation"] == "rehearsal"
            assert get(owner, ORDERS + "/health")["capacity"]["limitCents"] == 2000
            owner.goto(origin + "/")
            owner.wait_for_url(origin + "/command")
            owner.get_by_role("heading", name="Command centre", exact=True).wait_for()
            fits(owner)
            tools = owner.get_by_label("Account and studio tools")
            tools.click()
            team = owner.get_by_role("link", name="Team", exact=True)
            team.wait_for()
            fits(owner)
            team.press("Escape")
            assert not team.is_visible() and tools.evaluate("el => el === document.activeElement")
            owner.get_by_role("navigation", name="Owner workspace").get_by_role("link", name="Orders").click()
            owner.wait_for_url(origin + "/orders")
            stage = 4
            apply(owner, buyer, get, origin)
            if EPISODE:
                stage = 8
                order_id = request_anthology(buyer, origin)
                stage = 9
                blocked_episode_quote(owner, buyer, get, origin, order_id)
                stage = 10
                path, seconds = remix_episode(buyer, get, origin, order_id)
                stage = 11
                expense = revise_artwork(owner, buyer, get, origin, path, seconds)
                stage = 12
                revise_narration(owner, buyer, get, origin, path, expense)
                stage = 13
                deliver_shorter_episode(owner, buyer, get, origin, order_id, path, expense["spentCents"])
            else:
                stage = 5
                reserve(owner, buyer, get, origin)
                stage = 6
                review(buyer, get)
                stage = 7
                delivery(owner, buyer, origin, get)
            assert not errors
            browser.close()
        print("verified episode" if EPISODE else "verified director" if BOARD else "verified")
        return 0
    except Exception:
        return stage


if __name__ == "__main__":
    sys.exit(run())
