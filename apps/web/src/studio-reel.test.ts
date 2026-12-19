import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { StoryboardFrame } from './studio-reel-art.tsx';
import { StudioReel } from './studio-reel.tsx';

it('identifies the silent concepts and waits for a choice before changing the brief', () => {
  const onChoose = vi.fn();
  const page = renderToStaticMarkup(createElement(StudioReel, { onChoose }));
  expect(page).toContain('Concept reel');
  expect(page).toContain('Play silent concept');
  expect(page).toContain('data-playing="false"');
  expect(page.match(/aria-pressed="true"/g)).toHaveLength(1);
  expect(page.match(/aria-pressed="false"/g)).toHaveLength(2);
  expect(page).toContain('Use this topic');
  expect(onChoose).not.toHaveBeenCalled();
});

it('keeps all art local and each drawing’s references independent', () => {
  const scenes = ['coast', 'desert', 'ocean', 'coast'] as const;
  const page = renderToStaticMarkup(createElement('div', null,
    ...scenes.map((scene, key) => createElement(StoryboardFrame, { scene, key }))));
  const ids = Array.from(page.matchAll(/ id="([^"]+)"/g), match => match[1]);
  expect(new Set(ids).size).toBe(ids.length);
  expect(page).not.toMatch(/https?:|<(?:video|audio|iframe|img|image)\b/);
  for (const drawing of page.split('<svg').slice(1)) {
    for (const [, id] of drawing.matchAll(/(?:href="|url\()#([^")]+)/g)) {
      expect(drawing).toContain('id="' + id + '"');
    }
  }
});
