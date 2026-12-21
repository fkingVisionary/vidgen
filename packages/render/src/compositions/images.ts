import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cancelRender, continueRender, delayRender } from 'remotion';
import { assetSrc, isRemote } from './theme.tsx';

const LOAD_TIMEOUT_MS = 120_000;

const loadImage = (ref: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    if (isRemote(ref)) img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load image "${ref}"`));
    img.src = assetSrc(ref);
  });

/**
 * Loads images and holds the frame until the caller has drawn with them:
 * the render waits (delayRender) from mount until `release()`, which the
 * caller invokes from a layout effect once the pixels are on screen, so no
 * frame is captured half-drawn. A failed load fails the render.
 */
export const useImages = (refs: readonly string[]) => {
  const key = refs.join('\n');
  const [handle] = useState(() => delayRender(`Loading ${refs.join(', ')}`, { timeoutInMilliseconds: LOAD_TIMEOUT_MS }));
  const [images, setImages] = useState<HTMLImageElement[] | null>(null);
  const released = useRef(false);
  const release = useCallback(() => {
    if (released.current) return;
    released.current = true;
    continueRender(handle);
  }, [handle]);
  useEffect(() => {
    let alive = true;
    Promise.all(key.split('\n').map(loadImage)).then(
      (loaded) => alive && setImages(loaded),
      (err: unknown) => cancelRender(err instanceof Error ? err : new Error(String(err))),
    );
    return () => {
      alive = false;
    };
  }, [key]);
  useEffect(() => release, [release]);
  return { images, release };
};

/**
 * Holds the frame (delayRender) until every image is loaded and decoded, so
 * sprites drawn later with <Img> (which waits for itself too) are already in
 * the cache when a pose swaps mid-scene. No images: nothing to wait for.
 * Returns whether they are ready; a failed load fails the render.
 *
 * The hold ends only once what the caller draws with `ready` is on the page
 * (FLASH-1, KI-890): a layout effect in the commit that mounted it, which runs
 * after its children's, where each <Img> has taken its own hold until it has
 * decoded. Ending the hold as the images loaded let Remotion take the frame
 * before React had drawn the scene: a shot's first frame showed the bare set
 * colour (a light flash on a light set).
 */
export const usePreload = (refs: readonly string[]) => {
  const key = [...new Set(refs)].join('\n');
  const [handle] = useState(() => (key ? delayRender(`Loading sprites ${key.split('\n').join(', ')}`, { timeoutInMilliseconds: LOAD_TIMEOUT_MS }) : null));
  const [ready, setReady] = useState(handle === null);
  const released = useRef(handle === null);
  const release = useCallback(() => {
    if (released.current || handle === null) return;
    released.current = true;
    continueRender(handle);
  }, [handle]);
  useEffect(() => {
    if (handle === null) return;
    let alive = true;
    Promise.all(key.split('\n').map((ref) => loadImage(ref).then((img) => img.decode().catch(() => undefined)))).then(
      () => alive && setReady(true),
      (err: unknown) => cancelRender(err instanceof Error ? err : new Error(String(err))),
    );
    return () => {
      alive = false;
    };
  }, [key, handle]);
  useLayoutEffect(() => {
    if (ready) release();
  }, [ready, release]);
  useEffect(() => release, [release]);
  return ready;
};
