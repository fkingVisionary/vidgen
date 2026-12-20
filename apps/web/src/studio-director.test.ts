import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boardScript, studioBoardSchema } from '@docengine/core';
import { approve, canDirect, draftKey, issue, newBoard, quote, readBoard, revise, saveBoard } from './studio-director-data.ts';
import { clearBriefDrafts, latestBriefLink } from './studio-wizard-drafts.ts';
import type { StudioSessionView } from './studio-account.tsx';

const topic = 'The signal turns red. A train slows. The bridge opens.';
const requestId = 'a1a6ed78-e31e-4111-b8ff-2367dbc75dd8';
const auto = newBoard(topic);
const directed = { ...auto, board: { ...auto.board, mode: 'director' as const } };

describe('storyboard preparation', () => {
  it('uses supplied sentences, bounded scripts and a separate review before any reservation', () => {
    const ready = { ...auto, requestId };
    expect(ready.board.scenes.map(s => s.narration)).toEqual(['The signal turns red.', 'A train slows.', 'The bridge opens.']);
    expect(quote(auto, true)).toBeNull();
    expect(quote(ready, false)).toBeNull();
    const payload = quote(ready, true)!;
    expect(Object.keys(payload).sort()).toEqual(['brief','creative','kind','requestId','standard']);
    expect(payload.creative.script).toEqual(boardScript(ready.board));
    expect(quote({ ...ready, brief: ' ' }, true)).toBeNull();
    const long = newBoard('🟡'.repeat(480) + '\n' + 'Long line. '.repeat(200));
    expect(studioBoardSchema.safeParse(long.board).success).toBe(true);
    expect(boardScript(long.board).length).toBeLessThanOrEqual(700);
  });

  it('enforces ordered reviews and invalidates approvals and request IDs after editing', () => {
    const skipped = { ...directed, step: 6, requestId };
    expect(approve(skipped)).toBe(skipped);
    expect(quote(skipped, true)).toBeNull();
    let d = approve(directed);
    for (let i = 1; i < 7; i++) {
      expect(d.board.approved).toBe(i);
      expect(quote({ ...d, requestId }, true)).toBeNull();
      d = approve(d);
    }
    const ready = { ...d, requestId };
    expect(quote(ready, true)?.creative.board.approved).toBe(7);
    expect(revise(ready, 1, { brief: topic })).toBe(ready);
    const next = revise(ready, 3, { board: { ...ready.board, style: 'orbit' } });
    expect(next.board.approved).toBe(3);
    expect(next.requestId).toBeNull();
    expect(quote({ ...next, requestId }, true)).toBeNull();
    expect(next.previous.board.style).toBe('coast');
    expect(newBoard(topic, ready.kit, ready.board).board.approved).toBe(0);
  });

  it('points to the earliest invalid stage and prevents signing it off', () => {
    const d = approve(structuredClone(directed));
    d.board.scenes[1].narration = ' ';
    d.board.scenes[2].visual = '';
    expect(approve(d)).toBe(d);
    expect(issue(d)?.step).toBe(1);
    d.board.scenes[1].narration = 'x'.repeat(700);
    expect(issue(d)?.step).toBe(1);
    d.board.scenes[1].narration = 'Here it comes.';
    expect(issue(d)?.step).toBe(2);
    d.board.scenes[2].visual = 'Bridge';
    d.board.title = '';
    expect(issue(d)?.step).toBe(5);
  });

  it('only offers the workspace to rehearsal customers with sandbox billing', () => {
    const session: StudioSessionView = { mode: 'accounts', workspace: { id: 'a', name: 'demo', kind: 'customer', billing: 'sandbox' },
      user: { id: 'm', email: 'a@example.test', name: 'Sample', role: 'CLIENT' } };
    expect(canDirect(session, 'rehearsal')).toBe(true);
    expect(canDirect(session, 'native')).toBe(false);
    expect(canDirect({ ...session, user: { ...session.user!, role: 'OWNER' } }, 'rehearsal')).toBe(false);
    expect(canDirect({ ...session, workspace: { ...session.workspace, billing: 'stripe_test' } }, 'rehearsal')).toBe(false);
    expect(canDirect({ ...session, user: null }, 'rehearsal')).toBe(false);
  });
});

describe('private board recovery', () => {
  const storage = new Map<string, string>();
  const key = draftKey('a', 'm');
  beforeEach(() => {
    storage.clear();
    vi.stubGlobal('sessionStorage', {
      get length() { return storage.size; }, key: (i: number) => [...storage.keys()][i],
      getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v),
      removeItem: (k: string) => storage.delete(k),
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('restores retries only for this member, workspace and source and clears them at logout', () => {
    const draft = { ...auto, step: 6, requestId };
    expect(saveBoard(key, draft)).toBe(true);
    expect(latestBriefLink('a', 'm', new Set())).toBeNull();
    expect(quote(readBoard(key)!, true)).toEqual(quote(draft, true));
    for (const other of [draftKey('b','m'), draftKey('a','n'), draftKey('a','m','old')]) expect(readBoard(other)).toBeNull();
    clearBriefDrafts();
    expect(storage.size).toBe(0);
  });

  it('drops old and damaged drafts, including invalid comparison snapshots', () => {
    vi.useFakeTimers();
    saveBoard(key, auto);
    vi.advanceTimersByTime(12 * 60 * 60 * 1000);
    expect(readBoard(key)).toBeNull();
    saveBoard(key, auto);
    const broken = JSON.parse(storage.get(key)!);
    broken.previous.board.scenes = [];
    storage.set(key, JSON.stringify(broken));
    expect(readBoard(key)).toBeNull();
    expect(storage.size).toBe(0);
  });
});
