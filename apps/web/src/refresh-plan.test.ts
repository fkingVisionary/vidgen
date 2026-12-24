import { describe, expect, it } from 'vitest';
import { REFRESH_RETRY_MS, REFRESH_WORDS, refreshState, refreshWhy, retryingMs } from './refresh-plan.ts';

describe('a refresh that fails (KI-912)', () => {
  it('keeps the page that was read before, and says so in one line', () => {
    expect(refreshState({ isError: true, data: { id: 'e1' } })).toBe('STALE');
    expect(REFRESH_WORDS.failed).toBe('Could not refresh just now. Trying again.');
    // An empty list is still a page that was read.
    expect(refreshState({ isError: true, data: [] })).toBe('STALE');
  });

  it('shows the error alone only where nothing was ever read', () => {
    expect(refreshState({ isError: true, data: undefined })).toBe('NOTHING');
    expect(refreshState({ isError: false, data: { id: 'e1' } })).toBe('FRESH');
    expect(refreshState({ isError: false, data: undefined })).toBe('FRESH');
  });

  it('reads again after a failure even where the page is otherwise read once', () => {
    expect(retryingMs(5_000, true)).toBe(5_000);
    expect(retryingMs(5_000, false)).toBe(5_000);
    expect(retryingMs(false, true)).toBe(REFRESH_RETRY_MS);
    expect(retryingMs(false, false)).toBe(false);
  });
});

describe('a refresh put on hold while the phone is offline (KI-911)', () => {
  it('says the page is as it was last read: a read on hold is no error, but the page is not current', () => {
    expect(refreshState({ isError: false, isPaused: true, data: { id: 'e1' } })).toBe('STALE');
    expect(refreshState({ isError: false, isPaused: true, data: [] })).toBe('STALE');
  });

  it('has nothing to say where nothing was read yet (the page is still loading), or once the read goes through', () => {
    expect(refreshState({ isError: false, isPaused: true, data: undefined })).toBe('FRESH');
    expect(refreshState({ isError: false, isPaused: true, data: null })).toBe('FRESH');
    expect(refreshState({ isError: false, isPaused: false, data: { id: 'e1' } })).toBe('FRESH');
  });

  it('an error still comes first: the page with the line where it was read, the error alone where it was not', () => {
    expect(refreshState({ isError: true, isPaused: true, data: { id: 'e1' } })).toBe('STALE');
    expect(refreshState({ isError: true, isPaused: true, data: undefined })).toBe('NOTHING');
    expect(refreshState({ isError: true, isPaused: false, data: undefined })).toBe('NOTHING');
  });
});

describe('what is behind a failed refresh, folded under the line (KI-911)', () => {
  const answered = (status: number, message: string) => Object.assign(new Error(message), { status });

  it('gives the server’s own answer, in the words the page puts it in', () => {
    expect(refreshWhy(answered(409, 'Episode is cancelled'))).toBe('Episode is cancelled');
    expect(refreshWhy(answered(500, 'Could not read the channel (set CHANNEL_KEY)'), (text) => text.replace(/\s*\(set [A-Z_]+\)/, ''))).toBe('Could not read the channel');
  });

  it('says an answer with no words of its own plainly', () => {
    expect(refreshWhy(answered(502, 'HTTP 502'))).toBe('The server answered with an error (502).');
    expect(refreshWhy(answered(500, '  '))).toBe('The server answered with an error (500).');
  });

  it('has nothing to unfold where the signal dropped: there was no answer', () => {
    expect(refreshWhy(new TypeError('Failed to fetch'))).toBeUndefined();
    expect(refreshWhy(null)).toBeUndefined();
    expect(refreshWhy(undefined)).toBeUndefined();
  });
});
