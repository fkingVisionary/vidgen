import { type FC, useEffect, useRef, useState } from 'react';
import { AbsoluteFill, cancelRender, Composition, continueRender, delayRender, Img, registerRoot, Sequence, staticFile } from 'remotion';
import { usePreload } from './compositions/images.ts';

/**
 * A bundle entry for preload.int.test.ts (not part of the render bundle):
 * scenes that each load their own pictures, drawn only once `ready`, under a
 * guard that checks every scene on the page at the moment Remotion marks a
 * frame ready to capture. A scene whose pictures are not all drawn then is a
 * flash frame (FLASH-1, KI-890): it logs `PRELOAD-FLASH <scene>`.
 */

export interface PreloadFixtureProps extends Record<string, unknown> {
  /** Each scene's pictures (files in the public directory). */
  scenes: string[][];
  framesPerScene: number;
}

/** The hold as it was before KI-890 (the control): it ends as the pictures load, before React has drawn with them. */
const useEarlyPreload = (refs: readonly string[]) => {
  const key = refs.join('\n');
  const [handle] = useState(() => delayRender(`Loading ${key}`));
  const [ready, setReady] = useState(false);
  const released = useRef(false);
  useEffect(() => {
    let alive = true;
    const release = () => {
      if (released.current) return;
      released.current = true;
      continueRender(handle);
    };
    const load = (ref: string) =>
      new Promise<void>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img.decode().catch(() => undefined));
        img.onerror = () => reject(new Error(`Could not load ${ref}`));
        img.src = staticFile(ref);
      });
    Promise.all(key.split('\n').map(load)).then(
      () => {
        if (!alive) return;
        setReady(true);
        release();
      },
      (err: unknown) => cancelRender(err instanceof Error ? err : new Error(String(err))),
    );
    return () => {
      alive = false;
      release();
    };
  }, [key, handle]);
  return ready;
};

const World: FC<{ refs: string[]; index: number }> = ({ refs, index }) => (
  <AbsoluteFill data-world={index}>
    {refs.map((ref, i) => (
      <Img key={ref} src={staticFile(ref)} style={{ position: 'absolute', left: `${i * 10}%`, top: 0, width: '80%', height: '100%', objectFit: 'cover' }} />
    ))}
  </AbsoluteFill>
);

const Scene: FC<{ refs: string[]; index: number }> = ({ refs, index }) => {
  const ready = usePreload(refs);
  return (
    <AbsoluteFill data-scene={index} style={{ background: '#ff00ff' }}>
      {ready && <World refs={refs} index={index} />}
    </AbsoluteFill>
  );
};

const EarlyScene: FC<{ refs: string[]; index: number }> = ({ refs, index }) => {
  const ready = useEarlyPreload(refs);
  return (
    <AbsoluteFill data-scene={index} style={{ background: '#ff00ff' }}>
      {ready && <World refs={refs} index={index} />}
    </AbsoluteFill>
  );
};

const scenesOf =
  (Body: typeof Scene): FC<PreloadFixtureProps> =>
  ({ scenes, framesPerScene }) => (
    <AbsoluteFill style={{ background: '#000000' }}>
      {scenes.map((refs, i) => (
        <Sequence key={i} from={i * framesPerScene} durationInFrames={framesPerScene}>
          <Body refs={refs} index={i} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );

/** Every scene on the page must be fully drawn whenever Remotion marks a frame ready. */
const guard = () => {
  let value: unknown = window.remotion_renderReady;
  Object.defineProperty(window, 'remotion_renderReady', {
    configurable: true,
    get: () => value,
    set: (next: unknown) => {
      value = next;
      if (next !== true) return;
      for (const scene of document.querySelectorAll('[data-scene]')) {
        const world = scene.querySelector('[data-world]');
        const pictures = world ? [...world.querySelectorAll('img')] : [];
        if (!world || pictures.some((p) => !p.complete || p.naturalWidth === 0)) console.error(`PRELOAD-FLASH ${scene.getAttribute('data-scene')}`);
      }
    },
  });
};
guard();

const defaults: PreloadFixtureProps = { scenes: [], framesPerScene: 3 };
const durationOf = (p: PreloadFixtureProps) => ({ durationInFrames: Math.max(1, p.scenes.length * p.framesPerScene) });

const Preload = scenesOf(Scene);
const PreloadEarly = scenesOf(EarlyScene);

const Root: FC = () => (
  <>
    <Composition id="preload" component={Preload} width={320} height={180} fps={30} durationInFrames={1} defaultProps={defaults} calculateMetadata={({ props }) => durationOf(props)} />
    <Composition id="preload-early" component={PreloadEarly} width={320} height={180} fps={30} durationInFrames={1} defaultProps={defaults} calculateMetadata={({ props }) => durationOf(props)} />
  </>
);

registerRoot(Root);
