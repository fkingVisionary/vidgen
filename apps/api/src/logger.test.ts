import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { createLogger, REDACTED_PATHS } from './logger.ts';

/** What the log's net catches, and what it lets through. No output but a string in memory. */
function logged(fields: Record<string, unknown>): Record<string, unknown> {
  let line = '';
  const log = pino({ redact: { paths: REDACTED_PATHS, censor: '[REDACTED]' } }, { write: (text: string) => void (line = text) });
  log.info(fields, 'a line');
  return JSON.parse(line) as Record<string, unknown>;
}

describe('what a log line never carries', () => {
  it('the list is one the logger accepts (a path it cannot read stops the server at start)', () => {
    expect(() => createLogger({ LOG_LEVEL: 'silent', NODE_ENV: 'test' })).not.toThrow();
  });

  it('the password a request came with, and the pass cookie, wherever the request sits in the line', () => {
    const headers = { authorization: 'Basic c2VjcmV0', cookie: 'studio_known=1.abc', accept: 'text/html' };
    const line = logged({ req: { method: 'GET', headers: { ...headers } }, headers: { ...headers }, upstream: { headers: { ...headers } } });
    for (const at of [(line.req as { headers: object }).headers, line.headers, (line.upstream as { headers: object }).headers]) {
      expect(at).toEqual({ authorization: '[REDACTED]', cookie: '[REDACTED]', accept: 'text/html' });
    }
    expect((line.req as { method: string }).method).toBe('GET');
  });

  it("an HTTP client's error: the request it kept, with the key it was sent with", () => {
    const err = Object.assign(new Error('Request failed with status code 500'), {
      config: { url: 'https://api.example.com/v1/thing', headers: { authorization: 'Bearer sk-live', Authorization: 'Bearer sk-live', accept: '*/*' } },
      request: { headers: { authorization: 'Bearer sk-live' } },
      response: { status: 500, headers: { 'set-cookie': ['session=abc'], 'content-type': 'application/json' } },
    });
    const line = logged({ err });
    const text = JSON.stringify(line);
    expect(text).not.toContain('sk-live');
    expect(text).not.toContain('session=abc');
    const said = line.err as { message: string; config: { url: string; headers: Record<string, string> }; response: { status: number; headers: Record<string, string> } };
    expect(said.message).toBe('Request failed with status code 500');
    expect(said.config.url).toBe('https://api.example.com/v1/thing');
    expect(said.config.headers.accept).toBe('*/*');
    expect(said.response).toMatchObject({ status: 500, headers: { 'content-type': 'application/json' } });
  });

  it("a connection's tokens and a client's secret, at the top of the line or one level in, in either spelling", () => {
    const secrets = { password: 'p', apiKey: 'k', secret: 's', token: 't', accessToken: 'a', refreshToken: 'r', clientSecret: 'c', access_token: 'a2', refresh_token: 'r2', client_secret: 'c2' };
    const line = logged({ ...secrets, connection: { ...secrets, channelTitle: 'Say What?' }, answer: { ...secrets, expires_in: 3599 } });
    for (const name of Object.keys(secrets)) {
      expect(line[name], name).toBe('[REDACTED]');
      expect((line.connection as Record<string, unknown>)[name], `connection.${name}`).toBe('[REDACTED]');
      expect((line.answer as Record<string, unknown>)[name], `answer.${name}`).toBe('[REDACTED]');
    }
    expect(line.connection).toMatchObject({ channelTitle: 'Say What?' });
    expect(line.answer).toMatchObject({ expires_in: 3599 });
  });

  it('leaves the fields the logs are read for as they are', () => {
    const fields = { jobId: 'j1', jobType: 'ANIMATION_RENDER', tokens: 1200, inputTokens: 900, costUsd: 0.04, usage: { tokens: 1200, outputTokens: 300 }, address: '192.0.2.1', failures: 20 };
    expect(logged(fields)).toMatchObject(fields);
  });
});
