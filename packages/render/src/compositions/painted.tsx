import type { RenderPaintedParams } from '@docengine/core';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';
import { Effect } from './effects.tsx';
import { useImages } from './images.ts';
import { SceneLabel } from './parts.tsx';
import { EASINGS, useSceneFrames, useTheme } from './theme.tsx';

// ── Depth parallax: one painting + its depth map as a "3D photo" ────────────

const VS = `attribute vec2 p; varying vec2 uv; void main(){ uv = p*0.5+0.5; uv.y = 1.0-uv.y; gl_Position = vec4(p,0.,1.); }`;
/** Cover-fit, zoom about the centre, then shift by cam·(depth − focus), refined so near edges do not smear. */
const FS = `precision highp float; varying vec2 uv; uniform sampler2D img; uniform sampler2D dep;
uniform vec2 cam; uniform vec2 fit; uniform float zoom; uniform float focus;
void main(){
  vec2 c = (uv-0.5)*fit/zoom+0.5;
  float d = texture2D(dep, c).r;
  vec2 o = cam*(d-focus);
  for(int i=0;i<3;i++){ d = texture2D(dep, c+o).r; o = cam*(d-focus); }
  gl_FragColor = texture2D(img, clamp(c+o, 0.001, 0.999));
}`;

interface Gl {
  ctx: WebGLRenderingContext;
  prog: WebGLProgram;
  fit: [number, number];
}

const setup = (canvas: HTMLCanvasElement, img: HTMLImageElement, dep: HTMLImageElement): Gl => {
  const ctx = canvas.getContext('webgl', { preserveDrawingBuffer: true, antialias: false });
  if (!ctx) throw new Error('WebGL is unavailable (render with chromiumOptions.gl = "swangle")');
  const shader = (type: number, src: string) => {
    const s = ctx.createShader(type)!;
    ctx.shaderSource(s, src);
    ctx.compileShader(s);
    if (!ctx.getShaderParameter(s, ctx.COMPILE_STATUS)) throw new Error(`Shader: ${ctx.getShaderInfoLog(s)}`);
    return s;
  };
  const prog = ctx.createProgram()!;
  ctx.attachShader(prog, shader(ctx.VERTEX_SHADER, VS));
  ctx.attachShader(prog, shader(ctx.FRAGMENT_SHADER, FS));
  ctx.linkProgram(prog);
  ctx.useProgram(prog);
  ctx.bindBuffer(ctx.ARRAY_BUFFER, ctx.createBuffer());
  ctx.bufferData(ctx.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), ctx.STATIC_DRAW);
  const loc = ctx.getAttribLocation(prog, 'p');
  ctx.enableVertexAttribArray(loc);
  ctx.vertexAttribPointer(loc, 2, ctx.FLOAT, false, 0, 0);
  [img, dep].forEach((im, unit) => {
    ctx.activeTexture(ctx.TEXTURE0 + unit);
    ctx.bindTexture(ctx.TEXTURE_2D, ctx.createTexture());
    ctx.texImage2D(ctx.TEXTURE_2D, 0, ctx.RGBA, ctx.RGBA, ctx.UNSIGNED_BYTE, im);
    for (const [k, v] of [
      [ctx.TEXTURE_MIN_FILTER, ctx.LINEAR],
      [ctx.TEXTURE_MAG_FILTER, ctx.LINEAR],
      [ctx.TEXTURE_WRAP_S, ctx.CLAMP_TO_EDGE],
      [ctx.TEXTURE_WRAP_T, ctx.CLAMP_TO_EDGE],
    ] as const)
      ctx.texParameteri(ctx.TEXTURE_2D, k, v);
    ctx.uniform1i(ctx.getUniformLocation(prog, unit ? 'dep' : 'img'), unit);
  });
  const frameAspect = canvas.width / canvas.height;
  const imgAspect = img.naturalWidth / img.naturalHeight;
  const fit: [number, number] = imgAspect > frameAspect ? [frameAspect / imgAspect, 1] : [1, imgAspect / frameAspect];
  return { ctx, prog, fit };
};

const DepthPainting: React.FC<{ params: RenderPaintedParams }> = ({ params }) => {
  const frame = useCurrentFrame();
  const { width, height } = useTheme();
  const durationInFrames = useSceneFrames();
  const canvas = useRef<HTMLCanvasElement>(null);
  const { images, release } = useImages([params.image, params.depth]);
  const [gl, setGl] = useState<Gl | null>(null);
  useEffect(() => {
    if (!images || !canvas.current) return;
    const g = setup(canvas.current, images[0]!, images[1]!);
    setGl(g);
    return () => g.ctx.getExtension('WEBGL_lose_context')?.loseContext();
  }, [images]);
  useLayoutEffect(() => {
    if (!gl) return;
    const { ctx, prog, fit } = gl;
    const { from, to, focus, easing } = params.camera;
    const t = EASINGS[easing](durationInFrames > 1 ? frame / (durationInFrames - 1) : 0);
    const at = (a: number, b: number) => interpolate(t, [0, 1], [a, b]);
    ctx.uniform2f(ctx.getUniformLocation(prog, 'cam'), at(from.x, to.x), at(from.y, to.y));
    ctx.uniform2f(ctx.getUniformLocation(prog, 'fit'), fit[0], fit[1]);
    ctx.uniform1f(ctx.getUniformLocation(prog, 'zoom'), at(from.zoom, to.zoom));
    ctx.uniform1f(ctx.getUniformLocation(prog, 'focus'), focus);
    ctx.viewport(0, 0, width, height);
    ctx.drawArrays(ctx.TRIANGLE_STRIP, 0, 4);
    ctx.finish();
    release();
  }, [gl, frame, params.camera, durationInFrames, width, height, release]);
  return <canvas ref={canvas} width={width} height={height} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />;
};

/** A painting brought to life: depth-parallax camera, effect layers, its label. */
export const PaintedScene: React.FC<{ params: RenderPaintedParams; seed: string }> = ({ params, seed }) => {
  const { style } = useTheme();
  return (
    <AbsoluteFill style={{ background: style.palette.background, overflow: 'hidden' }}>
      <DepthPainting params={params} />
      {params.effects.map((e, i) => (
        <Effect key={`${e.kind}${i}`} effect={e} seed={`${seed}:${i}`} />
      ))}
      {params.label && <SceneLabel text={params.label} />}
    </AbsoluteFill>
  );
};
