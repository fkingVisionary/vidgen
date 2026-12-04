import type { BrandFileSetView, BrandFileView, BrandFontView, BrandGroupKey, BrandGroupView, BrandRegion, ChannelBrandView } from '@docengine/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { api } from '../api.ts';
import { plainReason } from '../animation-plan.ts';
import { approvalLine, aspectOf, cropPlacement, fontFace, fontSamples, hasBrand, isWide, logoTiles, sampleText, setLine, type FontSample } from '../brand-plan.ts';

/**
 * The brand board: a channel's approved brand set on its page. The logo on
 * a light and on a dark tile, the mascot, its expressions, poses and other
 * views, the talking mouths by expression, the colours, the fonts (each with
 * a line drawn in the registered font file) and the tagline, with who
 * approved each group and when.
 *
 * Read-only: nothing here uploads, approves or changes a file. Every picture
 * is an <img> of the media route's file; an SVG is never put into the page.
 */
export function BrandSection({ channelRef }: { channelRef: string }) {
  const brand = useQuery({ queryKey: ['channel-brand', channelRef], queryFn: () => api.channelBrand(channelRef) });
  return (
    <section id="brand" className="space-y-5 rounded-lg border border-stone-200 bg-white p-4" data-section="Brand">
      <h2 className="text-base font-semibold text-stone-900">Brand</h2>
      {brand.isPending && <p className="text-sm text-stone-500">Loading…</p>}
      {brand.isError && <p className="text-sm break-words text-red-700">Could not load the brand: {plainReason(brand.error.message)}</p>}
      {brand.data && <BrandBoard view={brand.data} />}
    </section>
  );
}

export function BrandBoard({ view }: { view: ChannelBrandView }) {
  const group = (key: BrandGroupKey) => view.groups.find((g) => g.key === key) ?? null;
  const logos = group('logos');
  const mouths = group('mouths');
  const other = group('other');
  return (
    <div className="space-y-6" data-brand={view.set ? 'set' : 'none'}>
      {view.set ? (
        <p className="text-sm text-stone-600" data-brand-summary>
          {setLine(view)} This is the channel’s approved look. It can’t be changed here.
        </p>
      ) : (
        <p className="text-sm text-stone-600" data-brand-empty>
          This channel has no brand set yet.
        </p>
      )}
      {hasBrand(view) && (
        <>
          {view.tagline && (
            <Block title="Tagline">
              <p className="text-xl leading-snug font-semibold break-words text-stone-900" data-brand-tagline>
                {view.tagline}
              </p>
            </Block>
          )}
          {logos && <Logos group={logos} name={view.channel.name} />}
          {(['mascot', 'expressions', 'poses', 'views'] as const).map((key) => {
            const g = group(key);
            return g ? <Pictures key={key} group={g} name={view.channel.name} /> : null;
          })}
          {mouths && <Mouths group={mouths} />}
          {view.palette.length > 0 && <Palette view={view} />}
          {view.fonts.length > 0 && <Fonts view={view} />}
          {other && <Pictures group={other} name={view.channel.name} />}
        </>
      )}
    </div>
  );
}

// ── Pieces ───────────────────────────────────────────────────────────────────

function Block({ title, count, approval, children }: { title: string; count?: number; approval?: string | null; children: ReactNode }) {
  return (
    <div className="space-y-2" data-brand-block={title}>
      <h3 className="text-sm font-semibold text-stone-800">
        {title}
        {count !== undefined && count > 1 ? <span className="ml-1.5 font-normal text-stone-500">{count}</span> : null}
      </h3>
      {children}
      {approval ? (
        <p className="text-xs text-stone-500" data-brand-approval>
          {approval}
        </p>
      ) : null}
    </div>
  );
}

/**
 * One brand picture, drawn as an image of the served file (never inlined) on a tile. The image holds its file's own
 * shape (so the page does not jump when it arrives, and a very wide mark keeps its height inside the tile's padding).
 */
function Picture({ file, alt, tone = 'bg-stone-100', pad = 'p-2' }: { file: BrandFileView; alt: string; tone?: string; pad?: string }) {
  if (!file.previewUrl) return null;
  return (
    <div className={`w-full overflow-hidden rounded-md ${tone} ${pad}`}>
      <img src={file.previewUrl} alt={alt} loading="lazy" decoding="async" className="block h-auto w-full object-contain" style={{ aspectRatio: aspectOf(file) }} />
    </div>
  );
}

const Caption = ({ children }: { children: ReactNode }) => <span className="mt-1 block text-center text-xs leading-tight break-words text-stone-700">{children}</span>;

const LIGHT = 'bg-white ring-1 ring-inset ring-stone-200';
/** The logos' light tile is a pale grey, not white: a white mark, and a logo's white edge, still show on it. */
const LOGO_LIGHT = 'bg-stone-200';
const DARK = 'bg-stone-950';

/** Each logo on a light and on a dark tile: a wide one across the page, light above dark; a square one side by side. */
function Logos({ group, name }: { group: BrandGroupView; name: string }) {
  const tiles = logoTiles(group);
  const wide = tiles.filter(isWide);
  const square = tiles.filter((f) => !isWide(f));
  const pair = (f: BrandFileView, pad: string) => (
    <>
      <Picture file={f} alt={`${name} logo, ${f.label.toLowerCase()}, on light`} tone={LOGO_LIGHT} pad={pad} />
      <Picture file={f} alt={`${name} logo, ${f.label.toLowerCase()}, on dark`} tone={DARK} pad={pad} />
    </>
  );
  return (
    <Block title={group.label} count={tiles.length} approval={approvalLine(group.approval)}>
      <ul className="space-y-4" data-brand-logos>
        {wide.map((f) => (
          <li key={f.assetId} data-brand-file={f.role}>
            <div className="space-y-2">{pair(f, 'p-3')}</div>
            <Caption>{f.label}</Caption>
          </li>
        ))}
        {square.length > 0 && (
          <li>
            <ul className="grid grid-cols-3 gap-3">
              {square.map((f) => (
                <li key={f.assetId} className="min-w-0" data-brand-file={f.role}>
                  <div className="space-y-2">{pair(f, 'p-2')}</div>
                  <Caption>{f.label}</Caption>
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
  const pictures = group.files.filter((f) => f.previewUrl !== null);
  const rest = group.files.filter((f) => f.previewUrl === null);
  const single = pictures.length === 1;
  return (
    <Block title={group.label} count={group.files.length} approval={approvalLine(group.approval)}>
      {pictures.length > 0 && (
        <ul className={single ? 'mx-auto max-w-56' : 'grid grid-cols-3 gap-3'} data-brand-pictures={group.key}>
          {pictures.map((f) => (
            <li key={f.assetId} className="min-w-0" data-brand-file={f.role}>
              <Picture file={f} alt={`${name} ${group.label.toLowerCase()}: ${f.label.toLowerCase()}`} />
              {!single && <Caption>{f.label}</Caption>}
            </li>
          ))}
        </ul>
      )}
      {rest.length > 0 && <p className="text-sm break-words text-stone-700">{rest.map((f) => f.label).join(', ')}</p>}
    </Block>
  );
}

/** A picture cut to a part of itself: the whole image placed inside a box that hides the rest. */
function Cropped({ file, region, alt }: { file: BrandFileView; region: BrandRegion; alt: string }) {
  const place = cropPlacement(file.viewBox, region);
  if (!place || !file.previewUrl) return <Picture file={file} alt={alt} tone={LIGHT} pad="p-1" />;
  return (
    <div className={`relative w-full overflow-hidden rounded-md ${LIGHT}`} style={{ aspectRatio: place.aspectRatio }}>
      <img src={file.previewUrl} alt={alt} loading="lazy" decoding="async" className="absolute max-w-none" style={{ width: place.width, left: place.left, top: place.top }} />
    </div>
  );
}

/** The talking mouths by expression, folded away until asked for: each row is the face, then its closed, half open and open mouth. */
function Mouths({ group }: { group: BrandGroupView }) {
  return (
    <Block title={group.label} count={group.files.length} approval={approvalLine(group.approval)}>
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
  return (
    <li data-brand-mouth-set={set.key}>
      <p className="text-sm font-medium text-stone-800">{set.label}</p>
      <ul className="mt-1.5 grid grid-cols-4 items-end gap-2">
        <li className="min-w-0">
          {set.face ? set.faceRegion ? <Cropped file={set.face} region={set.faceRegion} alt={`${set.label} face`} /> : <Picture file={set.face} alt={`${set.label} face`} pad="p-1" /> : null}
          <Caption>Face</Caption>
        </li>
        {set.files.map((f) => (
          <li key={f.assetId} className="min-w-0" data-brand-file={f.role}>
            <Picture file={f} alt={`${set.label} mouth, ${f.label.toLowerCase()}`} tone={LIGHT} pad="p-0" />
            <Caption>{f.label}</Caption>
          </li>
        ))}
      </ul>
    </li>
  );
}

function Palette({ view }: { view: ChannelBrandView }) {
  return (
    <Block title="Colours" count={view.palette.length}>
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

/** Each brand font with where it is used and a line drawn in the registered file itself, loaded when the block nears the screen. */
function Fonts({ view }: { view: ChannelBrandView }) {
  const [ref, near] = useNear<HTMLDivElement>();
  const approval = view.groups.find((g) => g.key === 'fonts')?.approval;
  return (
    <div ref={ref}>
      <Block title="Fonts" count={view.fonts.length} approval={approval ? approvalLine(approval) : null}>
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
            <p className="text-xs text-stone-500">{s.caption}</p>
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
    </li>
  );
}
