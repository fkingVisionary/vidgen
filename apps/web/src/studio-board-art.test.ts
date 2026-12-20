import { boardLooks, type BoardHost, type BoardStyle } from '@docengine/core';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BoardArt, HostDesigner, StylePicker, styleLabels } from './studio-board-art.tsx';

const host: BoardHost = {
  name: 'Sample <host>', face: 'amber', hair: 'wave', hairColor: 'ink', glasses: true,
  outfit: 'jacket', color: '#156658',
};
const frame = (style: BoardStyle, scene: number, host: BoardHost | null = null, color = '#205d77') =>
  render(h(BoardArt, { style, scene, host, color }));

describe('Storyboard artwork', () => {
  it('offers every supported look with one active, accessible selection and locally scoped SVG patterns', () => {
    const picker = render(h(StylePicker, { value: 'woodcut', color: '#206d72', onChange: () => {} }));
    expect(Object.keys(styleLabels)).toEqual([...boardLooks]);
    expect(picker.match(/<button type="button"/g)).toHaveLength(boardLooks.length);
    expect(picker.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(picker).toContain('aria-label="Illustration style"');
    const ids = [...picker.matchAll(/ id="([^"]+)"/g)].map(match => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const [,ref] of picker.matchAll(/url\(#([^)]+)\)/g)) expect(ids).toContain(ref);
  });

  it('varies the artwork across all three scenes and fills landscape or portrait crops', () => {
    for (const style of boardLooks) {
      const frames = [0, 1, 2].map(scene => frame(style, scene));
      expect(new Set(frames).size, style).toBe(3);
      for (const svg of frames) {
        expect(svg).toContain('preserveAspectRatio="xMidYMid slice"');
        expect(svg).not.toMatch(/NaN|undefined|<image|<script/);
      }
    }
  });

  it('draws a consistent, configurable presenter without leaking names or accepting external paint URLs', () => {
    const svg = frame('botanical', 1, host);
    expect(svg).not.toContain('Sample');
    expect(svg).toContain(host.color);
    expect(frame('botanical', 1)).not.toContain(host.color);
    for (const change of [{ glasses: false }, { hair: 'curls' }, { outfit: 'shirt' }, { face: 'tan' }, { hairColor: 'silver' }] as const)
      expect(frame('botanical', 1, { ...host, ...change })).not.toBe(svg);
    const color = 'url(https://example.invalid/paint)';
    expect(frame('botanical', 1, { ...host, color }, color)).not.toContain('example.invalid');
  });

  it('supports host-free boards and displays only controls relevant to the chosen portrait', () => {
    const editor = (value: BoardHost | null) => render(h(HostDesigner, { value, onChange: () => {} }));
    expect(editor(null)).toContain('Add host');
    expect(editor(null)).not.toContain('Host preview');
    const markup = editor(host);
    expect(markup).toContain('aria-required="true"');
    for (const text of ['Host preview', 'Sample &lt;host&gt;', 'Skin tone', 'Hair colour', 'Outfit colour', 'Glasses', 'Remove host'])
      expect(markup).toContain(text);
    expect(editor({ ...host, hair: 'bare' })).not.toContain('Hair colour');
  });
});
