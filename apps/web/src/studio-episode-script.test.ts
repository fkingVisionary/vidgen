import { boardEpisodeSchema } from '@docengine/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { newBoard } from './studio-director-data.ts';
import { EpisodeSummary, movePart } from './studio-episode-plan.tsx';
import { balanceScript, scriptReport, ScriptFiles, ScriptDesk } from './studio-episode-script.tsx';
import { episodeFromBrief, followBrief, resizeEpisode } from './studio-runtime.ts';

function fixture() {
  const plan = episodeFromBrief('Harbour | Test synopsis', 2, 'anthology', 5);
  plan.parts[0] = { ...plan.parts[0]!, narration: 'Light '.repeat(60), pace: 'relaxed', style: 'noir', host: false };
  return plan;
}

describe('script desk', () => {
  it('shows the three frame previews and keeps direction through reorder, resize and the final review', () => {
    const plan = fixture();
    const { board } = newBoard();
    plan.parts[0]!.shot = 'detail';
    plan.parts[0]!.motion = 'pan';
    const desk = renderToStaticMarkup(createElement(ScriptDesk, {
      plan, board, index: 0, color: '#e1a036', choose: () => {}, update: () => {}, preview: () => {},
    }));
    for (const label of ['Wide', 'Medium', 'Detail']) expect(desk).toContain('aria-label="' + label + ' framing"');
    expect(desk).toContain('aria-label="Detail framing" aria-pressed="true"');
    expect(desk).toContain('value="pan" selected=""');
    expect(desk).toContain('Reset camera');
    const next = resizeEpisode(movePart(plan, 0, 2), 30);
    expect(next.parts[2]).toMatchObject({ shot: 'detail', motion: 'pan' });
    const summary = renderToStaticMarkup(createElement(EpisodeSummary, { plan: next }));
    expect(summary).toContain('Close-up · Pan across');
  });

  it('borrows only spare seconds and leaves the original draft, total and voice intact', () => {
    const plan = fixture();
    const original = structuredClone(plan);
    expect(scriptReport(plan, 'energetic')).toMatchObject({ words: 60, written: 1, extra: 9 });
    const next = balanceScript(plan, 'energetic')!;
    expect(next.parts[0]).toEqual({ ...plan.parts[0], seconds: 33 });
    expect(next.parts.reduce((t, p) => t + p.seconds, 0)).toBe(120);
    expect(next.parts.slice(1).every(p => p.seconds >= 21 && p.seconds <= 22)).toBe(true);
    expect(boardEpisodeSchema.parse(next)).toEqual(next);
    expect(balanceScript(next, 'natural')).toBeNull();
    expect(plan).toEqual(original);
  });

  it('refuses to steal reading time or silently extend an overfull episode', () => {
    const plan = fixture();
    plan.parts[2]!.narration = 'More '.repeat(160);
    expect(balanceScript(plan, 'natural')).toBeNull();
    expect(scriptReport(plan, 'natural').minimum).toBeGreaterThan(120);
    expect(plan.minutes).toBe(2);
    const single = episodeFromBrief('Sea', 1, 'single');
    single.parts[0]!.narration = 'Long '.repeat(141);
    expect(balanceScript(single, 'natural')).toBeNull();
  });

  it('retains narration and overrides when following a changed brief, moving a story or resizing', () => {
    const plan = fixture();
    const updated = followBrief('Harbour | Test synopsis', 'Sunrise | New note', plan);
    const longer = resizeEpisode(movePart(updated, 0, 4), 30);
    expect(longer.parts[4]).toEqual({ ...plan.parts[0], title: 'Sunrise', synopsis: 'New note', seconds: 360 });
    expect(scriptReport(longer, 'natural').stats[4]!.wpm).toBe(110);
  });

  it('requires fresh consent for private captions on a remix without changing the original', () => {
    const plan = { ...fixture(), deliveryCaptions: true };
    const { board } = newBoard('New brief', undefined, { ...newBoard().board, episode: plan });
    expect(board.episode?.deliveryCaptions).toBe(false);
    expect(board.episode?.parts).toEqual(plan.parts);
    expect(plan.deliveryCaptions).toBe(true);
  });

  it('offers native plans only for compatible inputs and keeps notes and narration out of the file controls', () => {
    const plan = fixture();
    const files = () => renderToStaticMarkup(createElement(ScriptFiles, { plan, speed: 'natural' }));
    expect(files()).toContain('Engine plan .json');
    expect(files()).toContain('WebVTT .vtt');
    expect(files()).not.toMatch(/Test synopsis|Light /);
    plan.parts[1]!.title = 'HARBOUR';
    expect(files()).not.toContain('Engine plan .json');
    expect(files()).toContain('different');
    plan.structure = 'chapters';
    expect(files()).not.toContain('Engine plan .json');
  });
});
