"""Optional Playwright journey for studio-rehearsal.mjs. No external target or persistent profile."""
import json
import re
import secrets
import shutil
import sys

ORDERS = "/api/billing/orders"
PLANS = "/api/billing/plans"
TOPIC = "How the oldest railway works"


def button(page, name):
    return page.get_by_role("button", name=re.compile(name, re.I))


def fits(page):
    page.evaluate("document.fonts.ready")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")


def apply(owner, buyer, origin):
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
    button(owner, "Approve application").click()
    button(owner, "Create invitation").click()
    invite = owner.get_by_label("Invitation link").input_value()
    assert invite.startswith(origin + "/#invite=")
    fits(owner)
    buyer.route("**/api/billing/onboarding", lambda route: route.abort(), times=1)
    buyer.goto(invite)
    buyer.locator("input[name=name]").fill("Applicant")
    buyer.locator("input[name=password]").fill(secrets.token_hex(18))
    button(buyer, "Accept invitation").click()
    buyer.wait_for_url(origin + "/orders?new=SAMPLE&welcome=1")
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
    button(buyer, "Get instant quote").click()
    button(buyer, "Add .*test credit").wait_for()
    fits(buyer)


def reserve(owner, buyer, get, origin):
    assert get(buyer, "/api/studio/session")["user"]["role"] == "CLIENT"
    assert buyer.request.get(origin + "/api/billing/growth", max_redirects=0).status == 403
    assert get(buyer, PLANS)["availableCents"] == 0
    order, = get(buyer, ORDERS)["orders"]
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
    ready = 'document.querySelector("video")?.readyState >= 1'
    buyer.wait_for_function(ready)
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
    buyer.wait_for_function(ready)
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
            apply(owner, buyer, origin)
            stage = 5
            reserve(owner, buyer, get, origin)
            stage = 6
            review(buyer, get)
            stage = 7
            delivery(owner, buyer, origin, get)
            assert not errors
            browser.close()
        print("verified")
        return 0
    except Exception:
        return stage


if __name__ == "__main__":
    sys.exit(run())
