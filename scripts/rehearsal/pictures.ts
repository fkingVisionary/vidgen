/**
 * What the owner's phone shows on the way (KI-985): a picture of a page, screen by screen, as it stands at a step. On
 * with REHEARSAL_PICTURES=1, in $REHEARSAL_DIR/pictures. Needs the built web app (REHEARSAL_WEB_DIST, for the server)
 * and a browser driven by Playwright, which is no dependency of this repository: REHEARSAL_PLAYWRIGHT names the module
 * to load, and REMOTION_BROWSER_EXECUTABLE the browser the renders use too.
 *
 * It only looks. Every request that is not a read is stopped in the browser and noted: a button that was to ask first
 * and sent something at once is told by it.
 */
import { appendFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** A phone: its width and height in CSS pixels. */
const PHONE = { width: 390, height: 844 };
/** How far one screen is scrolled for the next: what the header and the tab bar cover is seen on both. */
const STEP = 690;
/** The most screens of one page, and of a page that another story showed before. */
export const MOST_SCREENS = { all: 10, again: 3 };

/** One thing done on the page before its picture is taken: found by its words, or by a selector in brackets. */
export type Touch = { tap: string } | { type: string } | { look: string };

/** The parts of Playwright that are used here. */
interface Locator {
  first(): Locator;
  last(): Locator;
  count(): Promise<number>;
  click(o?: object): Promise<void>;
  fill(text: string, o: { timeout: number }): Promise<void>;
  scrollIntoViewIfNeeded(o?: object): Promise<void>;
}
interface Page {
  goto(url: string, o?: object): Promise<unknown>;
  waitForLoadState(state: string, o?: object): Promise<void>;
  waitForTimeout(ms: number): Promise<void>;
  waitForFunction(f: string, arg?: unknown, o?: object): Promise<unknown>;
  evaluate<T>(f: string): Promise<T>;
  locator(selector: string, o?: object): Locator;
  screenshot(o: object): Promise<unknown>;
  route(pattern: string, f: (r: Route) => Promise<void>): Promise<void>;
  on(event: string, f: (x: { message?: string; text?: () => string; type?: () => string }) => void): void;
}
interface Route {
  request(): { method(): string; url(): string; postData(): string | null };
  continue(): Promise<void>;
  abort(): Promise<void>;
}
interface Browser {
  newPage(o: object): Promise<Page>;
  close(): Promise<void>;
}

/** What a browser can see by itself: read on the page as one string, so that nothing of it has to be compiled. */
const MEASURE = `(() => {
  const seen = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && !el.closest('.sr-only'); };
  const words = (el) => (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
  const wide = [], cut = [], small = [], tiny = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!seen(el)) continue;
    const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
    if (r.right > innerWidth + 1 && !el.closest('[class*=overflow-x]')) wide.push(words(el) || el.tagName);
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    const over = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 2;
    if (own && s.overflowX !== 'visible' && over) cut.push(words(el));
    if (own && parseFloat(s.fontSize) < 12) tiny.push(parseFloat(s.fontSize) + 'px ' + words(el));
    if ((el.matches('button, summary, [role=button]') || (el.matches('a') && s.display !== 'inline')) && r.height < 40)
      small.push(Math.round(r.width) + 'x' + Math.round(r.height) + ' ' + words(el));
  }
  const once = (xs) => [...new Set(xs)].slice(0, 12);
  return { height: document.documentElement.scrollHeight, scrollWidth: document.documentElement.scrollWidth,
    wide: once(wide), cut: once(cut), small: once(small), tiny: once(tiny) };
})()`;

const startsWith = (label: string): RegExp => new RegExp(`^\\s*${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);

export class Pictures {
  private n: number;
  private readonly shown = new Map<string, string>();
  /** What the page now looked at tried to send, and was stopped. */
  private sent: string[] = [];
  private errors: string[] = [];

  private constructor(
    private readonly dir: string,
    private readonly base: string,
    private readonly browser: Browser,
    private readonly page: Page,
  ) {
    this.n = Math.max(0, ...readdirSync(dir).map((f) => Number(/^(\d+)-/.exec(f)?.[1] ?? 0)));
  }

  /** Null: no pictures were asked for. */
  static async open(base: string): Promise<Pictures | null> {
    if (process.env.REHEARSAL_PICTURES !== '1') return null;
    const { chromium } = (await import(process.env.REHEARSAL_PLAYWRIGHT ?? 'playwright')) as {
      chromium: { launch(o: object): Promise<Browser> };
    };
    const dir = resolve(process.env.REHEARSAL_DIR ?? '.', 'pictures');
    mkdirSync(dir, { recursive: true });
    const executablePath = process.env.REMOTION_BROWSER_EXECUTABLE;
    const browser = await chromium.launch(executablePath ? { executablePath } : {});
    const page = await browser.newPage({
      viewport: PHONE,
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
      reducedMotion: 'reduce',
    });
    const p = new Pictures(dir, base, browser, page);
    await page.route('**/api/**', async (r) => {
      const q = r.request();
      // The price of a recording is asked for with a POST that starts nothing.
      if (q.method() === 'GET' || q.url().endsWith('/voice/plan')) return r.continue();
      p.sent.push(`${q.method()} ${new URL(q.url()).pathname} ${q.postData() ?? ''}`.trim());
      return r.abort();
    });
    page.on('pageerror', (e) => p.errors.push(String(e.message)));
    return p;
  }

  close = (): Promise<void> => this.browser.close();

  /**
   * The page, one picture a screen, and what could be measured on it. The same words at the same place are taken once.
   * `touches`: what is tapped or typed first; the picture is then of the one screen that shows the last of them.
   */
  async take(name: string, path: string, touches: readonly Touch[], most: number): Promise<void> {
    this.sent = [];
    this.errors = [];
    const missing: string[] = [];
    await this.page.goto('about:blank');
    await this.page.goto(`${this.base}${path}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await this.settled();
    for (const t of touches) {
      if ('type' in t) {
        const box = this.page.locator('textarea:visible, input:not([type=checkbox], [type=radio]):visible');
        await box
          .last()
          .fill(t.type, { timeout: 5_000 })
          .catch(() => missing.push('a box to type in'));
        continue;
      }
      const label = 'tap' in t ? t.tap : t.look;
      const what = 'button:visible, a:visible, label:visible, summary:visible, h2:visible, h3:visible';
      // Words at the start of a button before the same words inside another one ("… before the other stories start").
      const first = this.page.locator(what, { hasText: startsWith(label) });
      const words = (await first.count()) ? first : this.page.locator(what, { hasText: label });
      const found = label.startsWith('[') ? this.page.locator(label) : words;
      if (!(await found.count())) {
        missing.push(label);
        continue;
      }
      await found.first().scrollIntoViewIfNeeded({ timeout: 5_000 });
      if ('tap' in t) {
        await found
          .first()
          .click({ timeout: 5_000 })
          .catch((e: Error) => missing.push(`${label} (${e.message.slice(0, 200)})`));
      }
      await this.page.waitForTimeout(500);
    }
    if (touches.length) await this.settled();
    const text = await this.page.evaluate<string>('document.body.innerText');
    const key = `${path} ${JSON.stringify(touches)}`;
    if (this.shown.get(key) === text && !missing.length) return;
    this.shown.set(key, text);
    const m = await this.page.evaluate<{ height: number }>(MEASURE);
    const id = `${String(++this.n).padStart(3, '0')}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 70)}`;
    const files: string[] = [];
    const shoot = async () => {
      files.push(`${id}.${files.length + 1}.png`);
      await this.page.screenshot({ path: resolve(this.dir, files.at(-1)!) });
    };
    if (touches.length) await shoot();
    else {
      for (let y = 0; files.length < most; y += STEP) {
        await this.page.evaluate(`window.scrollTo(0, ${y})`);
        await this.page.waitForTimeout(120);
        await shoot();
        if (y + PHONE.height >= m.height) break;
      }
    }
    writeFileSync(resolve(this.dir, `${id}.txt`), text);
    const { sent, errors } = this;
    const line = { id, at: new Date().toISOString(), path, touches, files, missing, sent, errors, ...m };
    appendFileSync(resolve(this.dir, 'index.jsonl'), `${JSON.stringify(line)}\n`);
  }

  /** The page has read what it shows: nothing is asked for any more and nothing says "Loading". */
  private async settled(): Promise<void> {
    await this.page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
    const quiet = `!/Loading…|Working out/.test(document.body.innerText)`;
    await this.page.waitForFunction(quiet, undefined, { timeout: 15_000 }).catch(() => undefined);
    await this.page.waitForTimeout(250);
  }
}
