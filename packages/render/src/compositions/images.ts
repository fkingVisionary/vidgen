import { useCallback, useEffect, useRef, useState } from 'react';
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
