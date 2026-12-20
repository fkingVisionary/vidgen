import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { BoardScene, StudioBoard } from '@docengine/core';
import { BoardCompare, boardChanges } from './studio-board-compare.tsx';
import { defaultKit } from './studio-wizard-data.ts';

function snapshot() {
  const scene = (): BoardScene => ({
    visual: 'Harbour lights', narration: 'As the tide turns', caption: '', host: true, shot: 'auto', motion: 'still',
  });
  const board: StudioBoard = {
    version: 1, mode: 'director', approved: 0, research: 'Internal notes', title: 'Crossing', lettering: 'auto', outro: '',
    style: 'coast', host: {
      name: 'Rae', face: 'rose', hair: 'crop', hairColor: 'ink', outfit: 'shirt', glasses: false, color: '#ffDD00',
    }, accent: 'auto', speed: 'natural', format: 'youtube', captions: 'plain', transition: 'cut',
    score: 'quiet', mix: 20, sfx: 'off', scenes: [scene(), scene(), scene()],
  };
  return { board, kit: { ...defaultKit, color: '#ffeedd' } };
}

function render(before: ReturnType<typeof snapshot>, after: ReturnType<typeof snapshot>) {
  return renderToStaticMarkup(createElement(BoardCompare, { before, after }));
}

describe('storyboard comparison', () => {
  it('ignores progress and colour casing without rendering unedited drafts', () => {
    const before = snapshot(), after = snapshot();
    after.board.mode = 'auto';
    after.board.approved = 3;
    after.kit.color = '#FFEEDD';
    after.board.host!.color = '#ffdd00';
    expect(boardChanges({ before, after }).total).toBe(0);
    const html = render(before, after);
    expect(html).toContain('No creative changes');
    expect(html).not.toContain('Crossing');
    expect(html).not.toContain('Internal notes');
  });

  it('counts project-wide edits once and assigns scene edits only to their own scene', () => {
    const before = snapshot(), after = snapshot();
    after.board.scenes[0].host = false;
    after.board.scenes[1].motion = 'push';
    after.board.scenes[1].shot = 'detail';
    after.board.host!.glasses = true;
    after.board.format = 'shorts';
    after.board.lettering = 'serif';
    after.board.score = 'piano';
    after.board.mix = 0;
    after.board.accent = 'en-AU';
    after.kit.color = '#123456';
    const { shared, scenes, total } = boardChanges({ before, after });
    expect(total).toBe(10);
    expect(scenes.map(edits => edits.map(e => e.field))).toEqual([['Show host'], ['Framing', 'Camera movement'], []]);
    expect(shared).toEqual(expect.arrayContaining([
      { field: 'Glasses', before: 'Off', after: 'On' },
      { field: 'Format', before: 'YouTube', after: 'YouTube Shorts' },
      { field: 'Brand colour', before: '#FFEEDD', after: '#123456' },
      expect.objectContaining({ field: 'Lettering', after: 'Classic serif' }),
      expect.objectContaining({ field: 'Accent', after: 'Australian' }),
      expect.objectContaining({ field: 'Soundtrack', after: 'Soft piano' }),
      { field: 'Music level', before: '20%', after: '0%' },
    ]));
  });

  it('shows host addition and removal as a single reversible selection', () => {
    const before = snapshot(), after = snapshot();
    after.board.host = null;
    expect(boardChanges({ before, after }).shared).toEqual([{ field: 'Recurring host', before: 'Rae', after: 'No host' }]);
    expect(boardChanges({ before: after, after: before }).shared).toEqual([{ field: 'Recurring host', before: 'No host', after: 'Rae' }]);
  });

  it('opens both frames at the first edited scene and treats all draft text as plain text', () => {
    const before = snapshot(), after = snapshot();
    after.board.scenes[1].narration = '<script>new line</script>';
    after.board.scenes[2].visual = 'Later scene';
    after.board.research = 'New research';
    const html = render(before, after);
    expect(html).toContain('3 changes');
    expect(html).toContain('aria-pressed="true">Scene 2');
    expect(html).toContain('aria-valuetext="14 seconds"');
    expect(html.match(/class="sbp-frame"/g)).toHaveLength(2);
    expect(html.match(/type="button"/g)).toHaveLength(6);
    expect(html).toContain('New research');
    expect(html).toContain('&lt;script&gt;new line&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('Later scene');
  });

  it('opens a changed transition inside its blend window', () => {
    const before = snapshot(), after = snapshot();
    after.board.transition = 'dissolve';
    const html = render(before, after);
    expect(html).toContain('aria-valuetext="9.6 seconds"');
    expect(html.match(/class="sbp-blend"/g)).toHaveLength(1);
  });

  it('shows an outro-only change at the closing frame, including clearing the text', () => {
    const before = snapshot(), after = snapshot();
    before.board.outro = 'Join us next time';
    const html = render(before, after);
    expect(html).toContain('aria-valuetext="28 seconds"');
    expect(html).toContain('Join us next time');
    expect(html).toContain('Not set');
  });
});

function episode() {
  const draft = snapshot();
  draft.board.episode = {
    minutes: 4, structure: 'chapters', parts: [
      { title: 'At sea', seconds: 90, synopsis: 'Finding the coast' },
      { title: 'Home', seconds: 150, synopsis: 'A familiar harbour' },
    ],
  };
  return draft;
}

describe('episode comparisons', () => {
  it('shows sample and episode labels in either direction and keeps the scrubber on the trailer', () => {
    const before = snapshot(), after = episode();
    const forward = boardChanges({ before, after });
    expect(forward.shared).toEqual([{ field: 'Project type', before: '30-second sample', after: 'Episode · 4 min · Chapters' }]);
    expect(forward.order).toHaveLength(2);
    expect(forward.order[1]).toEqual({ field: 'Part 2', before: 'No part', after: 'Home\n1:30–4:00 (2:30)\nA familiar harbour' });
    expect(forward.total).toBe(3);
    const reverse = boardChanges({ before: after, after: before });
    expect(reverse.order[1]).toEqual({ field: 'Part 2', before: forward.order[1]!.after, after: 'No part' });
    const html = render(before, after);
    expect(html).toContain('30-second trailer');
    expect(html).toContain('Before · Sample');
    expect(html).toContain('After · Trailer');
    expect(html).toContain('max="30"');
    expect(html).toContain('Running order · 2 changes');
    expect(render(after, before)).toContain('After · Sample');
  });

  it('compares length, structure and individual part fields without repeating unchanged private notes', () => {
    const before = episode(), after = episode();
    const plan = after.board.episode!;
    plan.structure = 'anthology';
    plan.minutes = 5;
    plan.parts[0]!.title = 'Offshore';
    plan.parts[0]!.seconds = 120;
    plan.parts[1]!.seconds = 180;
    plan.parts[1]!.synopsis = '<script>arrival</script>';
    const edits = boardChanges({ before, after });
    expect(edits.shared).toEqual([
      { field: 'Episode length', before: '4 min', after: '5 min' },
      { field: 'Episode structure', before: 'Chapters', after: 'Anthology' },
    ]);
    expect(edits.order).toEqual([
      { field: 'Part 1 · Title', before: 'At sea', after: 'Offshore' },
      { field: 'Part 1 · Timing', before: '0:00–1:30 (1:30)', after: '0:00–2:00 (2:00)' },
      { field: 'Part 2 · Timing', before: '1:30–4:00 (2:30)', after: '2:00–5:00 (3:00)' },
      { field: 'Part 2 · Synopsis', before: 'A familiar harbour', after: '<script>arrival</script>' },
    ]);
    expect(edits.total).toBe(6);
    const html = render(before, after);
    expect(html).toContain('&lt;script&gt;arrival&lt;/script&gt;');
    expect(html).not.toMatch(/<script>|Finding the coast|Internal notes/);
  });

  it('detects order changes even when duration and scene shots are unchanged', () => {
    const before = episode(), after = episode();
    expect(boardChanges({ before, after }).total).toBe(0);
    after.board.episode!.parts.reverse();
    const { order, shared, scenes } = boardChanges({ before, after });
    expect(order).toContainEqual({ field: 'Part 1 · Title', before: 'At sea', after: 'Home' });
    expect(order).toContainEqual({ field: 'Part 2 · Timing', before: '1:30–4:00 (2:30)', after: '2:30–4:00 (1:30)' });
    expect(shared).toEqual([]);
    expect(scenes).toEqual([[], [], []]);
  });

  it('compares the effective story camera independently of the trailer', () => {
    const before = episode(), after = episode();
    after.board.episode!.parts[1]!.shot = 'medium';
    const changed = boardChanges({ before, after });
    expect(changed.order).toEqual([
      { field: 'Part 2 · Framing', before: 'Inherit', after: 'Medium shot' },
      { field: 'Part 2 · Camera movement', before: 'Inherit', after: 'Locked camera' },
    ]);
    expect(changed.scenes).toEqual([[], [], []]);
  });

  it('keeps inheritance separate from matching the current project setting and switching off the host', () => {
    const before = episode(), after = episode();
    const part = after.board.episode!.parts[0]!;
    part.narration = '';
    expect(boardChanges({ before, after }).total).toBe(0);
    part.pace = 'natural';
    part.style = 'coast';
    part.host = false;
    expect(boardChanges({ before, after }).order).toEqual([
      { field: 'Part 1 · Pace', before: 'Inherit', after: 'Natural' },
      { field: 'Part 1 · Illustration', before: 'Inherit', after: 'Coastal' },
      { field: 'Part 1 · Show host', before: 'Inherit', after: 'Off' },
    ]);
    expect(boardChanges({ before: after, after: before }).order[2]).toEqual({
      field: 'Part 1 · Show host', before: 'Off', after: 'Inherit',
    });
    before.board.episode!.parts[0]!.host = true;
    expect(boardChanges({ before, after }).order[2]!.before).toBe('On');
    const project = episode();
    project.board.speed = 'energetic';
    project.board.style = 'noir';
    expect(boardChanges({ before: episode(), after: project }).order).toEqual([]);
  });

  it('shows the edited passage at the end of a long narration with bounded, escaped excerpts', () => {
    const before = episode(), after = episode();
    const lead = 'Omitted opening' + 'a'.repeat(119_900) + '\nJust past the breakwater, ';
    before.board.episode!.parts[1]!.narration = lead + '🌘 reached the horizon.';
    after.board.episode!.parts[1]!.narration = lead + '🌕 reached the horizon.';
    const { order, total } = boardChanges({ before, after });
    expect(total).toBe(1);
    expect(order[0]!.field).toBe('Part 2 · Narration');
    expect(order[0]!.focus?.character).toBe(lead.length + 1);
    expect(order[0]!.before.length).toBeLessThan(100);
    const html = render(before, after);
    expect(html).toContain('First edit at character 119,');
    expect(html).toContain('breakwater, <mark>🌘</mark> reached');
    expect(html).toContain('breakwater, <mark>🌕</mark> reached');
    expect(html).not.toMatch(/Omitted opening|Finding the coast|A familiar harbour|Internal notes|�/);
  });

  it('handles insertions, removal and entirely new scripts without revealing other scripts', () => {
    const before = episode(), after = episode();
    before.board.episode!.parts[0]!.narration = after.board.episode!.parts[0]!.narration = 'Unrelated narration';
    before.board.episode!.parts[1]!.narration = 'Wait for dawn.';
    after.board.episode!.parts[1]!.narration = 'Wait for <script>new</script> dawn.';
    for (const html of [render(before, after), render(after, before)]) {
      expect(html).toContain('Wait for dawn.');
      expect(html).toContain('<mark>&lt;script&gt;new&lt;/script&gt; </mark>');
      expect(html).not.toMatch(/Unrelated narration|<script>/);
    }
    delete before.board.episode!.parts[1]!.narration;
    after.board.episode!.parts[1]!.narration = '🎥'.repeat(59_000) + 'Omitted closing';
    expect(boardChanges({ before, after }).order[0]!.after).toBe('🎥'.repeat(96) + '…');
    expect(render(before, after)).toContain('Not set');
    expect(render(after, before)).not.toContain('Omitted closing');
  });

  it('summarises added or removed parts once and includes only explicit direction', () => {
    const before = snapshot(), after = episode();
    Object.assign(after.board.episode!.parts[0]!, {
      host: false, pace: 'relaxed', narration: 'First line\n' + 'x'.repeat(200) + 'Omitted ending',
    });
    const forward = boardChanges({ before, after }).order;
    expect(forward).toHaveLength(2);
    expect(forward[0]!.after).toContain('Narration · First line ');
    expect(forward[0]!.after).toContain('Pace · Relaxed\nShow host · Off');
    expect(forward[0]!.after).not.toMatch(/Omitted ending|Illustration|Inherit/);
    expect(boardChanges({ before: after, after: before }).order[0]!.before).toBe(forward[0]!.after);
  });
});
