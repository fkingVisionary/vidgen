// Browser QA of the Animation page, the Channel page and the channel list at
// 1280, 412 and 360 px against the MOCK fixture (scripts/ui/animation-ui.sh
// starts it and runs this). At every width: no horizontal overflow, every
// button at least 24 px tall, no console errors or warnings.
//
// Animation ("animated": v1 approved and rendered, v2 in review): the
// Animation pill; the version picker shows the in-review v2 disabled with
// its reason and starts on the approved v1; the estimate in words; the paid
// button "Render the animated video (paid, at most $…)" stays disabled
// until the confirmation is ticked (and again when it is unticked); the
// video element loads its metadata from the same-origin media route
// (readyState ≥ 1); the report in plain words (scenes by type, fallbacks,
// new cast, music cues and their credit lines, the music level check with
// its measured dB, motion, the video file check, speed, cost); a review note
// written on the render is saved and made a rule of the channel (area and
// rule text edited), which the channel's guide then lists as "from a review
// note"; at 360 the fixture's open note is dismissed.
//
// "to render" (v1 approved, no render): the project's next step is "Render
// the animated version (about $X)" and only opens the Animation page at the
// render form, whose paid button waits for the confirmation. Nothing is
// ever rendered: the button is never pressed.
//
// Channels: the header link, the list, the channel page (style guide with
// its tone profile, the rules with their source and date, a rule added by
// hand at 1280, the open review notes, the cast library's sprites loaded,
// the music library with what the channel allows, a track uploaded at 1280,
// the Emporium import with its licence caution and why it cannot run on
// MOCK storage).
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3104';
const OUT = process.env.OUT ?? '/tmp/animation-ui';
const fixture = JSON.parse(process.env.FIXTURE ?? '{}');
if (!fixture.animated || !fixture.toRender || !fixture.channel) throw new Error("FIXTURE (the fixture's READY line) is required");

function playwright() {
  const require = createRequire(import.meta.url);
  const global = (() => {
    try {
      return join(execSync('npm root -g', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(), 'playwright');
    } catch {
      return null;
    }
  })();
  for (const spec of [process.env.PLAYWRIGHT_MODULE, 'playwright', '/opt/node22/lib/node_modules/playwright', global].filter(Boolean)) {
    try {
      return require(spec);
    } catch {}
  }
  throw new Error('Playwright not found: install it with Chromium, or set PLAYWRIGHT_MODULE');
}
const { chromium } = playwright();

const failures = [];
const problems = [];
let passed = 0;
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (ok) passed++;
  else failures.push(what);
};
async function until(fn, what, timeout = 20_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out: ${what}`);
}
const text = (l) => l.innerText();
const overflow = async (page, where) => {
  const r = await page.evaluate(() => ({ W: document.documentElement.clientWidth, sw: document.documentElement.scrollWidth }));
  check(r.sw <= r.W, `${where}: no horizontal overflow (${r.sw}/${r.W})`);
};
const tapTargets = async (page, where) => {
  const small = await page.evaluate(() =>
    [...document.querySelectorAll('main button, main summary')]
      .filter((b) => b.offsetParent !== null)
      .map((b) => ({ t: b.textContent.trim().slice(0, 40), h: Math.round(b.getBoundingClientRect().height) }))
      .filter((b) => b.h < 24),
  );
  check(!small.length, `${where}: every button is at least 24 px tall${small.length ? ` (${small.map((b) => `"${b.t}" ${b.h}px`).join(', ')})` : ''}`);
};
const apiOf = (page) => (method, path, body) =>
  page.evaluate(
    async ([m, p, b]) => {
      const r = await fetch(p, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined });
      const data = await r.json().catch(() => null);
      if (!r.ok) throw new Error(`${m} ${p}: ${r.status} ${data?.message ?? ''}`);
      return data;
    },
    [method, path, body],
  );
const reportRow = (page, label) => page.locator(`[data-report-row="${label}"]`);

/** A short mono 16-bit WAV (a sine), for the upload. */
function wav(seconds = 1, hz = 440, rate = 8000) {
  const n = Math.round(seconds * rate);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 12000), 44 + i * 2);
  return b;
}

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
async function open(width) {
  const viewport = { width, height: width < 600 ? 860 : 900 };
  const ctx = await browser.newContext(width < 600 ? { viewport, isMobile: true, hasTouch: true } : { viewport });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') problems.push(`${width}: ${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`${width}: pageerror: ${e.message}`));
  return page;
}

/** The paid button waits for the confirmation (ticked: enabled; unticked: disabled again). Never pressed. */
async function paidButton(page, tag) {
  const form = page.locator('[data-render-form]');
  const button = form.locator('[data-render-button]');
  await button.waitFor();
  check(/^Render the animated video \(paid, at most \$\d+\.\d\d\)$/.test((await text(button)).trim()), `${tag}: the paid button reads "${(await text(button)).trim()}"`);
  check(await button.isDisabled(), `${tag}: the paid button is disabled before the confirmation is ticked`);
  const box = form.locator('[data-render-confirm]');
  check(/I confirm a paid render of storyboard v1: an estimate of \$\d+\.\d\d .*never more than \$\d+\.\d\d/.test(await text(form)), `${tag}: the confirmation names the version, the estimate and the most it may spend`);
  await box.check();
  check(await button.isEnabled(), `${tag}: ticking the confirmation enables the paid button`);
  await box.uncheck();
  check(await button.isDisabled(), `${tag}: unticking it disables the button again`);
}

// ── The Animation page of a rendered project ────────────────────────────────

async function animated(width) {
  const tag = `${width} animation`;
  const page = await open(width);
  const api = apiOf(page);
  const { slug, render } = fixture.animated;
  try {
    await page.goto(`${BASE}/projects/${slug}/animation`);
    await page.getByRole('heading', { name: 'Animation', exact: true }).waitFor();
    const pill = page.getByRole('navigation', { name: 'Project pages' }).getByRole('link', { name: /^Animation/ });
    check(/rendered/.test(await text(pill)), `${tag}: the project nav has the Animation pill, "rendered"`);
    check(/Channel:\s*History & Economics/.test(await text(page.locator('[data-channel]'))), `${tag}: the page names the project's channel`);

    const picker = page.getByLabel('Storyboard version to render');
    const options = await picker.locator('option').evaluateAll((os) => os.map((o) => ({ t: o.textContent.trim(), d: o.disabled, s: o.selected })));
    check(options.some((o) => /^Storyboard v2 \(preview\) — in review$/.test(o.t) && o.d), `${tag}: the in-review v2 is listed, disabled`);
    check(options.find((o) => o.s)?.t === 'Storyboard v1 (preview) — approved', `${tag}: the picker starts on the newest approved version, v1`);
    check(/Only an approved version is rendered: v2 is in review/.test(await text(page.locator('[data-version-reasons]'))), `${tag}: the reason v2 cannot be rendered is said`);
    const estimate = page.locator('[data-estimate]');
    await estimate.waitFor();
    check(/^about \$\d+\.\d\d: (\d+ new character\/set images?|no new character\/set images) and the choreography$/.test((await text(estimate)).trim()), `${tag}: the estimate reads "${(await text(estimate)).trim()}"`);
    await paidButton(page, tag);

    // The render: its row, the video and its metadata from the media route.
    check((await page.locator(`[data-render-row="${render}"]`).count()) === 1 && /Storyboard v1 · Finished · 0:04 · checks passed · spent \$0\.03/.test(await text(page.locator(`[data-render-row="${render}"]`))), `${tag}: the renders list shows the finished render in words`);
    const video = page.locator('[data-render-video]');
    check(/^\/api\/media\/[0-9a-f-]{36}$/.test((await video.getAttribute('src')) ?? '') && (await video.getAttribute('preload')) === 'metadata' && (await video.getAttribute('playsinline')) !== null && (await video.getAttribute('controls')) !== null, `${tag}: <video controls playsInline preload="metadata" src="/api/media/…">`);
    const ready = await until(() => page.evaluate(() => { const v = document.querySelector('[data-render-video]'); return v && v.readyState >= 1 ? { r: v.readyState, d: v.duration, w: v.videoWidth } : null; }), 'the video metadata', 15_000).catch(() => null);
    check(!!ready && ready.d > 3 && ready.w === 320, `${tag}: the video loads its metadata (readyState ${ready?.r}, ${ready?.d?.toFixed?.(1)} s, ${ready?.w} px wide)`);

    // The report in plain words.
    check(/6 scenes: 3 cartoon scenes, 2 title or motion cards, 1 map/.test(await text(reportRow(page, 'Scenes'))), `${tag}: scenes by type`);
    check(/SH003: the choreography named a pose/.test(await text(reportRow(page, 'Fallbacks used'))), `${tag}: the fallback used, and why`);
    check(/Character pieter \(\$0\.002\)/.test(await text(reportRow(page, 'New cast created'))) && /Pose pieter\/talk/.test(await text(reportRow(page, 'New cast created'))), `${tag}: the new cast created`);
    check(/A serious cello \(UI check\), 0:00–0:02, in the open, serious/.test(await text(reportRow(page, 'Music'))), `${tag}: the music cue used`);
    check(/Music: A serious cello \(UI check\) by UI Check Ensemble/.test(await text(reportRow(page, 'Credit lines'))), `${tag}: its credit line`);
    const levels = await text(reportRow(page, 'Music level check'));
    check(/pass/.test(levels) && /Pass: under speech the music is at least 22\.8 dB below the voice \(the rule: 20 dB\)/.test(levels), `${tag}: the music level check passes with the measured dB below the voice`);
    check(/Pass: something moves at least every 3 s/.test(await text(reportRow(page, 'Motion check'))), `${tag}: the motion check`);
    check(/Pass: 320×180, 0:04, with sound/.test(await text(reportRow(page, 'Video file check'))), `${tag}: the video file check`);
    check(/60 frames at 7\.4 frames a second/.test(await text(reportRow(page, 'Render speed'))), `${tag}: the render speed`);
    check(/Spent \$0\.03 of an estimate of \$0\.05 \(at most \$3\.00\)/.test(await text(reportRow(page, 'Cost'))), `${tag}: the cost`);
    check(!/ANIMATION_|STORAGE_PROVIDER|music-levels|\(job [0-9a-f]/.test(await text(page.locator('main'))), `${tag}: no internal codes on the page`);

    await overflow(page, tag);
    await tapTargets(page, tag);
    await page.screenshot({ path: `${OUT}/${width}-animation.png`, fullPage: true });

    // A review note → a channel rule.
    const notes = page.locator('[data-review-notes]');
    const words = `Captions sit too low on a phone (UI check ${width}).`;
    await notes.getByLabel('A note on this render').fill(words);
    await notes.getByRole('button', { name: 'Save the note' }).click();
    const item = notes.locator('li[data-note]', { hasText: words });
    await item.waitFor();
    check((await item.getAttribute('data-note-status')) === 'OPEN', `${tag}: the note is saved, open`);
    await item.getByRole('button', { name: 'Make it a rule…' }).click();
    const form = item.locator('form[data-rule-form]');
    check((await form.getByLabel('Area').inputValue()) === 'captions', `${tag}: the rule's area is guessed from the note (captions)`);
    const rule = `Captions never cover the lower third on a phone (UI check ${width}).`;
    await form.getByLabel('Rule').fill(rule);
    await form.getByRole('button', { name: 'Make this a rule for History & Economics' }).click();
    await until(async () => (await item.getAttribute('data-note-status')) === 'RULED', 'the note ruled');
    check(/Made a rule of History & Economics’s guide/.test(await text(item)), `${tag}: the note says it became a rule`);
    const guide = await api('GET', `/api/channels/${fixture.channel}/guide`);
    const made = guide.content.rules.find((r) => r.text === rule);
    check(!!made && made.area === 'captions' && made.source === 'review-note', `${tag}: the channel's guide (v${guide.version}) has the rule, from a review note`);

    if (width === 360) {
      const seeded = notes.locator(`li[data-note="${fixture.animated.note}"]`);
      await seeded.getByRole('button', { name: 'Dismiss' }).click();
      await until(async () => (await seeded.getAttribute('data-note-status')) === 'DISMISSED', 'the note dismissed');
      check(/Dismissed/.test(await text(seeded)), `${tag}: the fixture's note is dismissed`);
    }
    await overflow(page, `${tag} after the rule`);
    await tapTargets(page, `${tag} after the rule`);
  } catch (err) {
    check(false, `${tag}: ${err.message}`);
    await page.screenshot({ path: `${OUT}/${width}-animation-failure.png`, fullPage: true }).catch(() => null);
  }
  await page.context().close();
}

// ── The next step of a project to render ─────────────────────────────────────

async function toRender(width) {
  const tag = `${width} to render`;
  const page = await open(width);
  const { slug, estimateUsd } = fixture.toRender;
  try {
    await page.goto(`${BASE}/projects/${slug}`);
    const card = page.locator('[data-next-step]');
    await until(async () => /render the animated version \(about \$/.test(await text(card)), 'the next step with its estimate');
    const about = `$${estimateUsd.toFixed(2)}`;
    const link = card.getByRole('link');
    check((await text(card)).includes(`render the animated version (about ${about})`) && (await text(link)).startsWith(`Render the animated version (about ${about})`), `${tag}: the next step is "Render the animated version (about ${about})"`);
    check((await link.getAttribute('href')) === `/projects/${slug}/animation#render`, `${tag}: it opens the Animation page at the render form (never one click)`);
    const pill = page.getByRole('navigation', { name: 'Project pages' }).getByRole('link', { name: /^Animation/ });
    check(/ready to render/.test(await text(pill)) && /amber/.test((await pill.locator('span').getAttribute('class')) ?? ''), `${tag}: the Animation pill is marked, "ready to render"`);
    await overflow(page, `${tag} overview`);
    await link.click();
    await page.getByRole('heading', { name: 'Animation', exact: true }).waitFor();
    check(new URL(page.url()).hash === '#render', `${tag}: the Animation page opens at #render`);
    check(/No render yet/.test(await text(page.locator('[data-renders]'))), `${tag}: no render yet`);
    check(!(await page.locator('[data-render-video]').count()), `${tag}: no video without a render`);
    await paidButton(page, tag);
    await overflow(page, tag);
    await tapTargets(page, tag);
    await page.screenshot({ path: `${OUT}/${width}-to-render.png`, fullPage: true });
  } catch (err) {
    check(false, `${tag}: ${err.message}`);
    await page.screenshot({ path: `${OUT}/${width}-to-render-failure.png`, fullPage: true }).catch(() => null);
  }
  await page.context().close();
}

// ── Channels ─────────────────────────────────────────────────────────────────

async function channel(width) {
  const tag = `${width} channel`;
  const page = await open(width);
  const api = apiOf(page);
  try {
    await page.goto(`${BASE}/`);
    await page.getByRole('banner').getByRole('link', { name: 'Channels' }).click();
    await page.getByRole('heading', { name: 'Channels', exact: true }).waitFor();
    const cardLink = page.locator(`[data-channel-card="${fixture.channel}"]`);
    check(/History & Economics/.test(await text(cardLink)) && /Style guide v\d+ · 2 projects · 2 characters/.test(await text(cardLink)), `${tag}: the list shows the channel with its guide version, projects and characters`);
    await overflow(page, `${tag} list`);
    await tapTargets(page, `${tag} list`);
    await cardLink.click();
    await page.getByRole('heading', { name: 'History & Economics' }).waitFor();

    const tones = await text(page.locator('[data-tone-profile]'));
    check(/Allowed:\s*serious\s*curious\s*dramatic\s*tense\s*melancholy\s*wonder/.test(tones) && /Never:\s*playful\s*novelty/.test(tones) && /at least 20 dB below the voice/.test(tones), `${tag}: the music tone profile: allowed, banned, and the level rule`);
    check(/Cut-out cartoon/.test(await text(page.locator('[data-guide]'))) && /Something moves at least every 3 s/.test(await text(page.locator('[data-guide]'))), `${tag}: the style pack and pacing`);
    const rules = page.locator('[data-rules] li');
    const ruleText = await text(page.locator('[data-rules]'));
    check((await rules.count()) >= 3 && /set up with the channel/.test(ruleText) && /written by hand/.test(ruleText), `${tag}: the rules with their source (${await rules.count()})`);
    check(/\d{4}/.test(ruleText), `${tag}: each rule has its date`);

    if (width === 1280) {
      await page.locator('[data-add-rule] summary').click();
      const words = 'Dates on screen as a pop, never as narration only (UI check).';
      await page.getByLabel('Area of the new rule').selectOption('visual');
      await page.getByLabel('The new rule', { exact: true }).fill(words);
      await page.getByRole('button', { name: 'Add the rule' }).click();
      await until(async () => (await text(page.locator('[data-rules]'))).includes(words), 'the rule added');
      const guide = await api('GET', `/api/channels/${fixture.channel}/guide`);
      check(guide.content.rules.some((r) => r.text === words && r.source === 'manual'), `${tag}: a rule added by hand is in the guide (v${guide.version})`);
    }

    const open = page.locator('[data-section="Open review notes"]');
    check((await open.count()) === 1, `${tag}: the open review notes section`);
    if (width !== 360) check((await open.locator(`li[data-note="${fixture.animated.note}"]`).count()) === 1 && (await open.getByRole('link', { name: 'on a render' }).count()) >= 1, `${tag}: the fixture's open note is listed, linked to its render`);

    const castImgs = await until(
      () =>
        page.evaluate(() => {
          const imgs = [...document.querySelectorAll('[data-section="Cast library"] img')];
          imgs.forEach((i) => i.scrollIntoView());
          return imgs.length && imgs.every((i) => i.complete) ? imgs.map((i) => i.naturalWidth) : null;
        }),
      'the cast sprites',
    );
    check((await page.locator('[data-character]').count()) === 2 && (await page.locator('[data-pose]').count()) === 2 && (await page.locator('[data-prop]').count()) === 1 && (await page.locator('[data-set]').count()) === 1, `${tag}: the cast grid: 2 characters, 2 poses, 1 prop, 1 set`);
    check(castImgs.every((w) => w > 0), `${tag}: every sprite and set image loads (${castImgs.length})`);
    check(/Real person \(generic figure, labelled\)/.test(await text(page.locator('[data-character="the-notary"]'))) && /Never a likeness/.test(await text(page.locator('[data-character="the-notary"]'))), `${tag}: a real person is a labelled generic figure`);

    const serious = page.locator('[data-track="A serious cello (UI check)"]');
    const playful = page.locator('[data-track="A playful marimba (UI check)"]');
    check(/allowed here/.test(await text(serious)) && /serious/.test(await text(serious)) && /energy 1 of 5/.test(await text(serious)) && /0:02/.test(await text(serious)) && /Credit: Music: A serious cello/.test(await text(serious)), `${tag}: a track with its tones, energy, length and credit, allowed here`);
    check(/not for this channel/.test(await text(playful)) && /Credit: none required/.test(await text(playful)), `${tag}: a playful track is not for this channel`);

    const emporium = page.locator('[data-emporium]');
    check(/confirm monetised use with PM Music/.test(await text(emporium)) && /All Rights Reserved/.test(await text(emporium)), `${tag}: the Emporium's licence caution`);
    check((await emporium.locator('[data-emporium-button]').isDisabled()) && /storage is a mock/.test(await text(emporium)), `${tag}: the Emporium import says why it cannot run on MOCK storage`);

    if (width === 1280) {
      const upload = page.locator('[data-upload]');
      await upload.locator('summary').click();
      const submit = upload.getByRole('button', { name: 'Upload the track' });
      check(await submit.isDisabled(), `${tag}: the upload waits for its file and licence fields`);
      await upload.getByLabel('Audio file').setInputFiles({ name: 'ui-check.wav', mimeType: 'audio/wav', buffer: wav(1) });
      await upload.getByLabel('Title').fill('An uploaded drone (UI check)');
      await upload.getByLabel('Licence').fill('Recorded for the UI check.');
      await upload.getByLabel('Credit line').fill('Music: An uploaded drone (UI check)');
      await upload.getByLabel('tense').check();
      await submit.click();
      await until(async () => /is in the library/.test(await text(upload)), 'the track uploaded');
      const uploaded = page.locator('[data-track="An uploaded drone (UI check)"]');
      await uploaded.waitFor();
      check(/allowed here/.test(await text(uploaded)) && /tense/.test(await text(uploaded)) && /0:01/.test(await text(uploaded)), `${tag}: the uploaded track is in the library, allowed here`);
    }

    await overflow(page, tag);
    await tapTargets(page, tag);
    await page.screenshot({ path: `${OUT}/${width}-channel.png`, fullPage: true });
  } catch (err) {
    check(false, `${tag}: ${err.message}`);
    await page.screenshot({ path: `${OUT}/${width}-channel-failure.png`, fullPage: true }).catch(() => null);
  }
  await page.context().close();
}

for (const width of [1280, 412, 360]) {
  await animated(width);
  await toRender(width);
  await channel(width);
}
await browser.close();
console.log(problems.length ? `console problems:\n${problems.join('\n')}` : 'no console errors or warnings');
console.log(failures.length ? `${failures.length} check(s) failed, ${passed} passed` : `every check passed (${passed})`);
process.exit(failures.length || problems.length ? 1 : 0);
