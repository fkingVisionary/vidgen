import type { BrandFileSetView, BrandFileVersionView, BrandFontView, BrandGroupView, BrandRegion, ChannelBrandView } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { api } from '../api.ts';
import { plainReason } from '../animation-plan.ts';
import {
  WAITING_MARK,
  approvalLine,
  aspectOf,
  cropPlacement,
  failedPicture,
  filesLabel,
  fontFace,
  fontNote,
  fontSamples,
  groupOf,
  hasMore,
  isWide,
  logoNote,
  logoTiles,
  primaryLogo,
  readBrandOpen,
  sampleText,
  setLine,
  sourceLine,
  tilesOf,
  writeBrandOpen,
  type BrandTile,
  type FontSample,
} from '../brand-plan.ts';

/**
 * The brand board: a channel's registered brand set on its page. It opens
 * folded, as a summary of about one phone screen (how many files and their
 * approval, the first logo, the mascot, the tagline and the colours); "See
 * the whole brand" unfolds the rest: every logo on a light and on a dark
 * tile, the mascot, its expressions, poses and other views, the talking
 * mouths by expression, the colours by name, and the fonts, each with a line
 * drawn in the registered font file. Nothing of the folded part is asked of
 * the server until it is opened.
 *
 * What it says of approval it says of files, which have a record each. A
 * role's tile is its approved version; a newer one that waits is a tile of
 * its own beside it, marked. The tagline, colours and fonts' uses come from a
 * style guide version and say which.
 *
 * Nothing here uploads or changes a brand file. The one decision made here is
 * the topic costumes' (COSTUME-2): the costumes waiting for the owner's OK are
 * shown first, unfolded (#costumes, where the channel page's line and the
 * Needs-you card lead), each with Approve and Remove, and Approve all. Every
 * picture is an <img> of the media route's file; an SVG is never put into the
 * page.
 */
export function BrandSection({ channelRef }: { channelRef: string }) {
  const brand = useQuery({ queryKey: ['channel-brand', channelRef], queryFn: () => api.channelBrand(channelRef) });
  return (
    <section id="brand" className="space-y-4 rounded-lg border border-stone-200 bg-white p-4" data-section="Brand">
      <h2 className="text-base font-semibold text-stone-900">Brand</h2>
      {brand.isPending && <p className="text-sm text-stone-500">Loading…</p>}
      {brand.isError && <p className="text-sm break-words text-red-700">Could not load the brand: {plainReason(brand.error.message)}</p>}
      {brand.data && <CostumesWaiting channelRef={channelRef} view={brand.data} />}
      {brand.data && <BrandBoard view={brand.data} />}
    </section>
  );
}

/** The topic costumes waiting for the owner, as `costumeTiles` finds them (one tile per costume version that waits). */
function waitingCostumes(view: ChannelBrandView): BrandFileVersionView[] {
  const group = groupOf(view, 'costumes');
  if (!group) return [];
  return group.files.flatMap((f) => [...(f.approval.status !== 'approved' ? [f] : []), ...(f.waiting ? [f.waiting] : [])]).filter((f) => f.costume);
}

/** The channel page's line: "Costumes waiting for your OK (n)", leading to them on the Brand board; nothing when none waits. */
export function CostumesWaitingLine({ channelRef }: { channelRef: string }) {
  const brand = useQuery({ queryKey: ['channel-brand', channelRef], queryFn: () => api.channelBrand(channelRef) });
  const n = brand.data ? waitingCostumes(brand.data).length : 0;
  if (!n) return null;
  return (
    <a href="#costumes" className="mt-3 flex min-h-11 items-center gap-2 rounded-md border-2 border-amber-400 bg-amber-50 px-3 text-sm font-semibold text-amber-950 hover:bg-amber-100" data-costumes-waiting-line={n}>
      Costumes waiting for your OK ({n}) →
    </a>
  );
}

const bigButton = 'inline-flex min-h-12 min-w-28 items-center justify-center rounded-md px-4 text-base font-semibold disabled:cursor-not-allowed disabled:opacity-50';

/**
 * "Costumes waiting for your OK": every costume that waits, large, each with Approve and Remove, and Approve all.
 * Shown above the folded board, so it is never hidden; nothing when none waits.
 */
function CostumesWaiting({ channelRef, view }: { channelRef: string; view: ChannelBrandView }) {
  const qc = useQueryClient();
  const waiting = waitingCostumes(view);
  const done = (next: ChannelBrandView) => {
    qc.setQueryData(['channel-brand', channelRef], next);
    for (const key of ['inbox', 'channel']) void qc.invalidateQueries({ queryKey: [key] });
  };
  const decide = useMutation({ mutationFn: (v: { key: string; decision: 'approve' | 'remove' }) => api.decideCostume(channelRef, v.key, v.decision), onSuccess: done });
  const all = useMutation({ mutationFn: () => api.approveAllCostumes(channelRef), onSuccess: done });
  const here = useRef<HTMLDivElement>(null);
  // Arriving from the Needs-you card (/channels/<slug>#costumes): the block is brought into view once it is drawn.
  useEffect(() => {
    if (waiting.length && window.location.hash === '#costumes') here.current?.scrollIntoView({ block: 'start' });
  }, [waiting.length]);
  if (!waiting.length) return null;
  const busy = decide.isPending || all.isPending;
  const error = decide.error ?? all.error;
  return (
    <div id="costumes" ref={here} className="scroll-mt-20 space-y-3 rounded-md border-2 border-amber-400 bg-amber-50 p-3" data-costumes-waiting={waiting.length}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold text-amber-950">Costumes waiting for your OK ({waiting.length})</h3>
        <button type="button" className={`${bigButton} bg-emerald-700 text-white hover:bg-emerald-800`} disabled={busy} onClick={() => all.mutate()} data-costume-approve-all>
          Approve all
        </button>
      </div>
      <p className="text-sm text-amber-950">The presenter wears these on his head in big-reaction thumbnails. Approve the ones you like; a removed costume is never drawn again.</p>
      {error && (
        <p role="alert" className="text-sm break-words text-red-700">
          {plainReason(error.message)}
        </p>
      )}
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {waiting.map((f) => (
          <li key={f.assetId} className="min-w-0 space-y-2 rounded-md bg-white p-2" data-costume={f.costume!.key}>
            <Picture file={f} alt={`Costume: ${f.label.toLowerCase()}`} waiting={false} />
            <p className="text-sm font-medium break-words text-stone-900">
              {f.label}
              {f.costume!.origin === 'generated' && <span className="block text-xs font-normal text-stone-600">Designed for an episode</span>}
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={`${bigButton} flex-1 bg-emerald-700 text-white hover:bg-emerald-800`} disabled={busy} onClick={() => decide.mutate({ key: f.costume!.key, decision: 'approve' })} aria-label={`Approve ${f.label}`}>
                Approve
              </button>
              <button type="button" className={`${bigButton} flex-1 border border-stone-400 bg-white text-stone-800 hover:bg-stone-100`} disabled={busy} onClick={() => decide.mutate({ key: f.costume!.key, decision: 'remove' })} aria-label={`Remove ${f.label}`}>
                Remove
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function BrandBoard({ view }: { view: ChannelBrandView }) {
  // Whether this viewer left it open, kept in their own browser; folded when the browser keeps nothing.
  const [open, setOpen] = useState(() => readBrandOpen(() => window.localStorage));
  const toggle = () => {
    setOpen(!open);
    writeBrandOpen(() => window.localStorage, !open);
  };
  const more = hasMore(view);
  return (
    <div className="space-y-4" data-brand={view.set ? 'set' : 'none'} data-brand-open={more && open ? 'yes' : 'no'}>
      <Summary view={view} />
      {more && (
        <button
          type="button"
          className="flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-md border border-stone-300 px-3 py-2 text-left text-sm font-medium text-stone-800"
          aria-expanded={open}
          aria-controls="brand-whole"
          onClick={toggle}
          data-brand-toggle
        >
          <span className="min-w-0 flex-1">{open ? 'Hide the whole brand' : 'See the whole brand'}</span>
          <span aria-hidden className={`text-lg leading-none text-stone-500 transition-transform ${open ? 'rotate-90' : ''}`}>
            ›
          </span>
        </button>
      )}
      {more && open && <Whole view={view} />}
    </div>
  );
}

/** The folded board: the files in one sentence, the first logo, the mascot, the tagline and the colours. */
function Summary({ view }: { view: ChannelBrandView }) {
  const [logo] = tilesOf([primaryLogo(view)].flatMap((f) => f ?? []));
  const [mascot] = tilesOf((groupOf(view, 'mascot')?.files ?? []).slice(0, 1));
  const source = sourceLine(view);
  const name = view.channel.name;
  return (
    <div className="space-y-3" data-brand-summary-card>
      {view.set ? (
        <p className="text-sm text-stone-600" data-brand-summary>
          {setLine(view)}
        </p>
      ) : (
        <p className="text-sm text-stone-600" data-brand-empty>
          This channel has no brand set yet.
        </p>
      )}
      {logo && (
        <div className={isWide(logo.file) ? '' : 'mx-auto max-w-40'} data-brand-summary-logo>
          <Picture file={logo.file} alt={`${name} logo`} tone={LOGO_LIGHT} pad="p-3" waiting={logo.waiting} />
        </div>
      )}
      {(mascot || view.tagline || view.palette.length > 0) && (
        <div className="flex items-start gap-3">
          {mascot && (
            <div className="w-24 shrink-0" data-brand-summary-mascot>
              <Picture file={mascot.file} alt={`${name} mascot`} waiting={mascot.waiting} />
            </div>
          )}
          <div className="min-w-0 flex-1 space-y-2">
            {view.tagline && (
              <p className="text-lg leading-snug font-semibold break-words text-stone-900" data-brand-tagline>
                {view.tagline}
              </p>
            )}
            {view.palette.length > 0 && (
              <ul className="flex flex-wrap gap-1.5" data-brand-swatches>
                {view.palette.map((c) => (
                  <li key={c.token} className="h-7 w-7 rounded-full border border-stone-300" style={{ backgroundColor: c.hex }} title={`${c.name} ${c.hex}`}>
                    <span className="sr-only">
                      {c.name} {c.hex}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {source && (view.tagline || view.palette.length > 0) && (
              <p className="text-xs text-stone-500" data-brand-source>
                {source}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** The unfolded board. It is not in the page at all while folded, so none of its pictures or fonts is requested. */
function Whole({ view }: { view: ChannelBrandView }) {
  const logos = groupOf(view, 'logos');
  const mouths = groupOf(view, 'mouths');
  const other = groupOf(view, 'other');
  return (
    <div id="brand-whole" className="space-y-6" data-brand-whole>
      {logos && <Logos group={logos} name={view.channel.name} />}
      {(['mascot', 'expressions', 'poses', 'views', 'costumes'] as const).map((key) => {
        const g = groupOf(view, key);
        return g ? <Pictures key={key} group={g} name={view.channel.name} /> : null;
      })}
      {mouths && <Mouths group={mouths} />}
      {view.palette.length > 0 && <Palette view={view} />}
      {view.fonts.length > 0 && <Fonts view={view} />}
      {other && <Pictures group={other} name={view.channel.name} />}
    </div>
  );
}

// ── Pieces ───────────────────────────────────────────────────────────────────

/** A titled block. `count` says what it counts ("9 files"), so the blocks' file counts add up to the summary's. */
function Block({ title, count, notes = [], children }: { title: string; count?: string; notes?: readonly (string | null | undefined)[]; children: ReactNode }) {
  return (
    <div className="space-y-2" data-brand-block={title}>
      <h3 className="text-sm font-semibold text-stone-800">
        {title}
        {count ? (
          <span className="ml-1.5 font-normal text-stone-500" data-brand-count>
            {count}
          </span>
        ) : null}
      </h3>
      {children}
      {notes.map((note) =>
        note ? (
          <p key={note} className="text-xs break-words text-stone-500" data-brand-note>
            {note}
          </p>
        ) : null,
      )}
    </div>
  );
}

const LIGHT = 'bg-white ring-1 ring-inset ring-stone-200';
/** The logos' light tile is a pale grey, not white: a white mark, and a logo's white edge, still show on it. */
const LOGO_LIGHT = 'bg-stone-200';
const DARK = 'bg-stone-950';

/** A tile. One whose file the owner has not approved carries the mark, in words, on the tile itself. */
function Tile({ tone, waiting, children }: { tone: string; waiting: boolean; children: ReactNode }) {
  return (
    <div className={`w-full overflow-hidden rounded-md ${tone} ${waiting ? 'outline-2 -outline-offset-2 outline-amber-500' : ''}`} data-brand-waiting={waiting ? 'yes' : undefined}>
      {children}
      {waiting && (
        <p className="bg-amber-100 px-1 py-1 text-center text-xs leading-tight font-medium break-words text-amber-950" data-brand-waiting-mark>
          {WAITING_MARK}
        </p>
      )}
    </div>
  );
}

/** What a tile shows in place of a picture that did not load: one plain line, in the picture's own shape, and no broken-picture sign. */
function Lost({ dark, shape }: { dark: boolean; shape: string }) {
  const lost = failedPicture(dark);
  return (
    <p className={`flex items-center justify-center p-1 text-center text-xs leading-snug break-words ${lost.className}`} style={{ aspectRatio: shape }} data-brand-picture-failed>
      {lost.text}
    </p>
  );
}

/**
 * One brand picture, drawn as an image of the served file (never inlined) on a tile. The image holds its file's own
 * shape (so the page does not jump when it arrives, and a very wide mark keeps its height inside the tile's padding).
 */
function Picture({ file, alt, tone = 'bg-stone-100', pad = 'p-2', dark = false, waiting = false }: { file: BrandFileVersionView; alt: string; tone?: string; pad?: string; dark?: boolean; waiting?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (!file.previewUrl) return null;
  return (
    <Tile tone={tone} waiting={waiting}>
      <div className={pad}>
        {failed ? (
          <Lost dark={dark} shape={aspectOf(file)} />
        ) : (
          <img src={file.previewUrl} alt={alt} loading="lazy" decoding="async" onError={() => setFailed(true)} className="block h-auto w-full object-contain" style={{ aspectRatio: aspectOf(file) }} />
        )}
      </div>
    </Tile>
  );
}

const Caption = ({ children }: { children: ReactNode }) => <span className="mt-1 block text-center text-xs leading-tight break-words text-stone-700">{children}</span>;

/** Each logo on a light and on a dark tile: a wide one across the page, light above dark; a square one side by side. */
function Logos({ group, name }: { group: BrandGroupView; name: string }) {
  const tiles = tilesOf(logoTiles(group));
  const wide = tiles.filter((t) => isWide(t.file));
  const square = tiles.filter((t) => !isWide(t.file));
  const pair = (t: BrandTile, pad: string) => (
    <>
      <Picture file={t.file} alt={`${name} logo, ${t.caption.toLowerCase()}, on light`} tone={LOGO_LIGHT} pad={pad} waiting={t.waiting} />
      <Picture file={t.file} alt={`${name} logo, ${t.caption.toLowerCase()}, on dark`} tone={DARK} pad={pad} dark waiting={t.waiting} />
    </>
  );
  return (
    <Block title={group.label} count={filesLabel(group)} notes={[logoNote(group), approvalLine(group.approval)]}>
      <ul className="space-y-4" data-brand-logos>
        {wide.map((t) => (
          <li key={t.key} data-brand-file={t.file.role}>
            <div className="space-y-2">{pair(t, 'p-3')}</div>
            <Caption>{t.caption}</Caption>
          </li>
        ))}
        {square.length > 0 && (
          <li>
            <ul className="grid grid-cols-3 gap-3">
              {square.map((t) => (
                <li key={t.key} className="min-w-0" data-brand-file={t.file.role}>
                  <div className="space-y-2">{pair(t, 'p-2')}</div>
                  <Caption>{t.caption}</Caption>
                </li>
              ))}
            </ul>
          </li>
        )}
      </ul>
    </Block>
  );
}

/** A group's pictures as a grid with labels; one picture alone (the mascot) stands large. */
function Pictures({ group, name }: { group: BrandGroupView; name: string }) {
  const tiles = tilesOf(group.files).filter((t) => t.file.previewUrl !== null);
  const rest = tilesOf(group.files).filter((t) => t.file.previewUrl === null);
  const single = tiles.length === 1;
  return (
    <Block title={group.label} count={filesLabel(group)} notes={[approvalLine(group.approval)]}>
      {tiles.length > 0 && (
        <ul className={single ? 'mx-auto max-w-56' : 'grid grid-cols-3 gap-3'} data-brand-pictures={group.key}>
          {tiles.map((t) => (
            <li key={t.key} className="min-w-0" data-brand-file={t.file.role}>
              <Picture file={t.file} alt={`${name} ${group.label.toLowerCase()}: ${t.caption.toLowerCase()}`} waiting={t.waiting} />
              {!single && <Caption>{t.caption}</Caption>}
            </li>
          ))}
        </ul>
      )}
      {rest.length > 0 && <p className="text-sm break-words text-stone-700">{rest.map((t) => (t.waiting ? `${t.caption} (${WAITING_MARK.toLowerCase()})` : t.caption)).join(', ')}</p>}
    </Block>
  );
}

/** A picture cut to a part of itself: the whole image placed inside a box that hides the rest. */
function Cropped({ file, region, alt, waiting }: { file: BrandFileVersionView; region: BrandRegion; alt: string; waiting: boolean }) {
  const [failed, setFailed] = useState(false);
  const place = cropPlacement(file.viewBox, region);
  if (!place || !file.previewUrl) return <Picture file={file} alt={alt} tone={LIGHT} pad="p-1" waiting={waiting} />;
  return (
    <Tile tone={LIGHT} waiting={waiting}>
      {failed ? (
        <Lost dark={false} shape={place.aspectRatio} />
      ) : (
        <div className="relative w-full overflow-hidden" style={{ aspectRatio: place.aspectRatio }}>
          <img src={file.previewUrl} alt={alt} loading="lazy" decoding="async" onError={() => setFailed(true)} className="absolute max-w-none" style={{ width: place.width, left: place.left, top: place.top }} />
        </div>
      )}
    </Tile>
  );
}

/** The talking mouths by expression, folded away until asked for: each row is the face, then its closed, half open and open mouth. */
function Mouths({ group }: { group: BrandGroupView }) {
  return (
    <Block title={group.label} count={filesLabel(group)} notes={[approvalLine(group.approval)]}>
      <details className="group rounded-md border border-stone-200" data-brand-mouths>
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm font-medium text-stone-800">
          <span className="min-w-0 flex-1">Show the mouth shapes</span>
          <span aria-hidden className="text-lg leading-none text-stone-500 transition-transform group-open:rotate-90">
            ›
          </span>
        </summary>
        <ul className="space-y-4 border-t border-stone-200 p-3">
          {group.sets.map((set) => (
            <MouthSet key={set.key} set={set} />
          ))}
        </ul>
      </details>
    </Block>
  );
}

function MouthSet({ set }: { set: BrandFileSetView }) {
  // The face is the version of it the board shows (the approved one); it is not one of the mouth files, so it has no count.
  const [face] = tilesOf(set.face ? [set.face] : []);
  return (
    <li data-brand-mouth-set={set.key}>
      <p className="text-sm font-medium text-stone-800">{set.label}</p>
      <ul className="mt-1.5 grid grid-cols-4 items-end gap-2">
        <li className="min-w-0">
          {face ? set.faceRegion ? <Cropped file={face.file} region={set.faceRegion} alt={`${set.label} face`} waiting={face.waiting} /> : <Picture file={face.file} alt={`${set.label} face`} pad="p-1" waiting={face.waiting} /> : null}
          <Caption>Face</Caption>
        </li>
        {tilesOf(set.files).map((t) => (
          <li key={t.key} className="min-w-0" data-brand-file={t.file.role}>
            <Picture file={t.file} alt={`${set.label} mouth, ${t.caption.toLowerCase()}`} tone={LIGHT} pad="p-0" waiting={t.waiting} />
            <Caption>{t.caption}</Caption>
          </li>
        ))}
      </ul>
    </li>
  );
}

function Palette({ view }: { view: ChannelBrandView }) {
  return (
    <Block title="Colours" count={`${view.palette.length} ${view.palette.length === 1 ? 'colour' : 'colours'}`} notes={[sourceLine(view)]}>
      <ul className="grid grid-cols-2 gap-3" data-brand-palette>
        {view.palette.map((c) => (
          <li key={c.token} className="min-w-0 overflow-hidden rounded-md border border-stone-200" data-brand-colour={c.token}>
            <div className="h-16 border-b border-stone-200" style={{ backgroundColor: c.hex }} />
            <p className="px-2 py-1.5">
              <span className="block text-sm font-medium break-words text-stone-900">{c.name}</span>
              <span className="block font-mono text-sm text-stone-600">{c.hex}</span>
            </p>
          </li>
        ))}
      </ul>
    </Block>
  );
}

// ── Fonts ────────────────────────────────────────────────────────────────────

/** True once the element has come near the screen (and at once where that cannot be watched). */
function useNear<T extends Element>(): [RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (near || !el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true);
      return;
    }
    const seen = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), { rootMargin: '400px' });
    seen.observe(el);
    return () => seen.disconnect();
  }, [near]);
  return [ref, near];
}

type FontState = 'waiting' | 'loading' | 'ready' | 'failed';

/** Loads the samples' font files from their media URLs, once `load` is true: each file's state by its asset id. */
function useBrandFonts(samples: readonly FontSample[], load: boolean): Record<string, FontState> {
  const [states, setStates] = useState<Record<string, FontState>>({});
  const ids = [...new Set(samples.map((s) => s.file.assetId))].join(' ');
  useEffect(() => {
    if (!load || typeof FontFace === 'undefined') return;
    let live = true;
    const faces: FontFace[] = [];
    const seen = new Set<string>();
    for (const { file } of samples) {
      if (seen.has(file.assetId)) continue;
      seen.add(file.assetId);
      const f = fontFace(file);
      const face = new FontFace(f.family, f.source, f.descriptors);
      faces.push(face);
      const set = (state: FontState) => live && setStates((s) => ({ ...s, [file.assetId]: state }));
      set('loading');
      face.load().then(
        () => {
          if (!live) return;
          document.fonts.add(face);
          set('ready');
        },
        () => set('failed'),
      );
    }
    return () => {
      live = false;
      for (const face of faces) document.fonts.delete(face);
    };
    // The files to load are named by `ids`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, ids]);
  return states;
}

/**
 * Each brand font with where it is used and a line drawn in the registered file itself, loaded when the block nears
 * the screen. Where a font is used comes from the style guide; the approval is the font files'.
 */
function Fonts({ view }: { view: ChannelBrandView }) {
  const [ref, near] = useNear<HTMLDivElement>();
  const group = groupOf(view, 'fonts');
  const approved = group ? approvalLine(group.approval) : null;
  return (
    <div ref={ref}>
      <Block title="Fonts" count={group ? filesLabel(group) : undefined} notes={[fontNote(view), sourceLine(view), approved ? `The font files: ${approved.charAt(0).toLowerCase()}${approved.slice(1)}` : null]}>
        <ul className="space-y-3" data-brand-fonts>
          {view.fonts.map((font) => (
            <FontCard key={font.family} font={font} text={sampleText(view)} load={near} />
          ))}
        </ul>
      </Block>
    </div>
  );
}

function FontCard({ font, text, load }: { font: BrandFontView; text: string; load: boolean }) {
  const samples = fontSamples(font);
  const states = useBrandFonts(samples, load);
  return (
    <li className="space-y-3 rounded-md p-3 ring-1 ring-inset ring-stone-200" data-brand-font={font.family}>
      <div>
        <p className="text-sm font-semibold text-stone-900">{font.family}</p>
        {font.uses.length > 0 && <p className="text-sm text-stone-600">Used for {font.uses.map((u) => u.label.toLowerCase()).join(' and ')}.</p>}
      </div>
      {samples.length === 0 && <p className="text-sm text-stone-600">Its font file is not stored yet.</p>}
      {samples.map((s) => {
        const state = states[s.file.assetId] ?? 'waiting';
        return (
          <div key={s.key} data-brand-font-sample={s.key} data-font-state={state}>
            <p className="text-xs text-stone-500">{s.file.approval.status === 'approved' ? s.caption : `${s.caption}. ${WAITING_MARK}`}</p>
            {state === 'ready' ? (
              <p className="text-2xl leading-tight break-words text-stone-900" style={{ fontFamily: `"${fontFace(s.file).family}"`, fontWeight: s.weight, fontStyle: s.file.style }}>
                {text}
              </p>
            ) : (
              <p className="text-sm text-stone-500">{state === 'failed' ? 'This font could not be loaded.' : 'Loading the font…'}</p>
            )}
          </div>
        );
      })}
      {font.files.some((f) => f.waiting) && <p className="text-xs text-amber-900">A newer file of this font is waiting for your approval.</p>}
    </li>
  );
}
