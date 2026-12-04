import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { VideoPlayer } from './components/player.tsx';

/** The player as the server would draw it. */
const html = (props: Parameters<typeof VideoPlayer>[0]) => renderToStaticMarkup(createElement(VideoPlayer, props));

describe('the video player', () => {
  it('plays inline from the media route, fetching only the header before play, with no track when there are no captions', () => {
    const out = html({ src: '/api/media/r1', className: 'aspect-video w-full', 'data-render-video': true } as Parameters<typeof VideoPlayer>[0]);
    expect(out).toMatch(/^<video /);
    for (const attr of ['src="/api/media/r1"', 'controls=""', 'playsInline=""', 'preload="metadata"', 'class="aspect-video w-full"', 'data-render-video="true"']) expect(out).toContain(attr);
    expect(out).not.toContain('<track');
    expect(out).toContain('Your browser cannot play this video.');
  });

  it('carries the caption track (a VTT from the media route), on from the start', () => {
    const out = html({ src: '/api/media/m1', captions: { url: '/api/media/v1' } });
    expect(out).toContain('<track kind="captions" src="/api/media/v1" srcLang="en" label="Captions" default=""/>');
    expect(html({ src: '/api/media/m1', captions: { url: '/api/media/v1', label: 'English', lang: 'en-AU' } })).toContain('<track kind="captions" src="/api/media/v1" srcLang="en-AU" label="English" default=""/>');
    expect(html({ src: '/api/media/m1', captions: null })).not.toContain('<track');
  });
});
