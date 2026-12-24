import { AUTOPILOT_ACTIONS, AUTONOMY_LABELS, JUDGE_VERDICTS } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { actionWords, detailLines, fixTargetWords, keysSaid, levelSaid, placeWords, sceneName, stageSaid, verdictLine, verdictWords } from './judge-plan.ts';

describe('the Judge in the owner’s words (KI-911)', () => {
  it('says every verdict as a sentence, never its code', () => {
    expect(JUDGE_VERDICTS.map((v) => verdictWords(v))).toEqual(['The Judge passed it', 'The Judge asked for changes', 'The Judge left it to you', 'The Judge turned it down']);
    for (const v of JUDGE_VERDICTS) expect(verdictWords(v)).not.toMatch(/escalat|send back|reject|pass$/i);
    expect(verdictLine('ESCALATE', 5.44)).toBe('The Judge left it to you · 5.4/10');
    expect(verdictLine('PASS', null)).toBe('The Judge passed it');
  });

  it('says a place by its plain name: a scene by its number, a part of the narration, a part of the script', () => {
    expect(placeWords('SH004')).toBe('scene 4');
    expect(placeWords('SH012')).toBe('scene 12');
    expect(placeWords('SH100')).toBe('scene 100');
    // A scene added between two others keeps its letter.
    expect(placeWords('SH004b')).toBe('scene 4b');
    expect(placeWords('sh004B')).toBe('scene 4b');
    expect(placeWords('VB04')).toBe('narration part 4');
    expect(placeWords('VB10')).toBe('narration part 10');
    expect(placeWords('3')).toBe('part 3');
    expect(placeWords('03')).toBe('part 3');
    expect(placeWords(' SH004 ')).toBe('scene 4');
    // Anything else is no key the page knows.
    for (const other of ['#5', 'the opening', 'SH', 'SHOT4', 'VB', '*', '']) expect(placeWords(other), other).toBeNull();
  });

  it('says what a fix is about: nothing for the whole thing, each place by its plain name, anything else as named', () => {
    expect(fixTargetWords('*')).toBeNull();
    expect(fixTargetWords(null)).toBeNull();
    expect(fixTargetWords('  ')).toBeNull();
    expect(fixTargetWords('SH004')).toBe('scene 4');
    expect(fixTargetWords('VB04')).toBe('narration part 4');
    expect(fixTargetWords('3')).toBe('part 3');
    // Several of one kind: the kind once.
    expect(fixTargetWords('SH004, SH010')).toBe('scenes 4, 10');
    expect(fixTargetWords('SH004 and SH010b')).toBe('scenes 4, 10b');
    expect(fixTargetWords('VB04;VB05')).toBe('narration parts 4, 5');
    expect(fixTargetWords('2, 3')).toBe('parts 2, 3');
    // Of several kinds: each in full.
    expect(fixTargetWords('SH004, VB02')).toBe('scene 4, narration part 2');
    // The Judge's own words are kept, a key among them said plainly; a number among words is left alone.
    expect(fixTargetWords('the map in SH004')).toBe('the map in scene 4');
    expect(fixTargetWords('section 3')).toBe('section 3');
    expect(fixTargetWords('#5')).toBe('#5');
    // Never a raw key of a scene or of the narration.
    for (const t of ['SH004', 'SH004, SH010', 'VB04', 'the map in SH004', 'SH004, VB02']) expect(fixTargetWords(t)).not.toMatch(/SH\d|VB\d/);
  });

  it('says a scene’s key plainly inside any text, and as a name where it starts a line', () => {
    expect(keysSaid('the map in SH004 and the line of VB02')).toBe('the map in scene 4 and the line of narration part 2');
    expect(keysSaid('nothing to say here')).toBe('nothing to say here');
    expect(sceneName('SH025')).toBe('Scene 25');
    expect(sceneName('SH012b')).toBe('Scene 12b');
    // A key of another shape is kept as it is: never "Scene part 7".
    expect(sceneName('7')).toBe('Scene 7');
    expect(sceneName('opening')).toBe('Scene opening');
  });

  it('shows a list of faults folded under Details as one line each, with no scene key', () => {
    const faults = 'SH004: the tail changes hands · SH007: the caption covers the price board · VB03: the line is cut short';
    expect(detailLines(faults)).toEqual(['Scene 4: the tail changes hands', 'Scene 7: the caption covers the price board', 'Narration part 3: the line is cut short']);
    for (const line of detailLines(faults)) expect(line).not.toMatch(/SH\d|VB\d| · /);
    // A text with no such list stays one line, its own line breaks kept; nothing in it is an empty line.
    expect(detailLines('The upload stopped.\nIt is tried again.')).toEqual(['The upload stopped.\nIt is tried again.']);
    expect(detailLines('The map in SH004 is wrong')).toEqual(['The map in scene 4 is wrong']);
    expect(detailLines('one ·  · two')).toEqual(['one', 'two']);
  });

  it('says where the checking stands without the server’s label for the step', () => {
    expect(stageSaid('Gate 1: the research dossier')).toBe('the research dossier');
    expect(stageSaid('Gate 2: the finished video')).toBe('the finished video');
    expect(stageSaid('script')).toBe('script');
    expect(stageSaid('the narration')).toBe('the narration');
    expect(stageSaid(null)).toBeNull();
    expect(stageSaid('  ')).toBeNull();
  });

  it('says a channel’s level without its code, and what the checker did without "escalated" or "sent back"', () => {
    expect(levelSaid('L0 Manual: every stage gate is yours')).toBe('Manual: every stage gate is yours');
    for (const label of Object.values(AUTONOMY_LABELS)) expect(levelSaid(label)).not.toMatch(/^L\d/);
    expect(actionWords('ESCALATED')).toBe('left it to you');
    expect(actionWords('SENT_BACK')).toBe('asked for a fix');
    for (const a of AUTOPILOT_ACTIONS) expect(actionWords(a)).not.toMatch(/escalat|sent back|_|[A-Z]{2}/);
    expect(actionWords('SOMETHING_NEW')).toBe('something new');
  });
});
