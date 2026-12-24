import { pino, type Logger } from 'pino';
import type { Env } from './env.ts';

/**
 * What a log line never carries. Nothing in the code logs these today; the list is the net under a careless
 * `log.error({ err })` or `log.info({ req })` later: an HTTP client's error keeps the request it sent (its headers, the
 * password among them), and a connection row or an OAuth answer keeps its tokens. A `*` stands for one level only.
 */
export const REDACTED_PATHS = [
  'req.headers.authorization', 'req.headers.cookie', 'headers.authorization', 'headers.cookie', '*.headers.authorization', '*.headers.cookie',
  'err.config.headers.authorization', 'err.config.headers.Authorization', 'err.request.headers.authorization', 'err.response.headers["set-cookie"]',
  'res.headers["set-cookie"]',
  ...['password', 'apiKey', 'secret', 'token', 'accessToken', 'refreshToken', 'clientSecret', 'access_token', 'refresh_token', 'client_secret']
    .flatMap((name) => [name, `*.${name}`]),
];

/** Structured JSON logs (Railway-friendly); pretty-printed in local development. */
export function createLogger(env: Pick<Env, 'LOG_LEVEL' | 'NODE_ENV'>, name = 'api'): Logger {
  const pretty = env.NODE_ENV === 'development' && process.stdout.isTTY;
  return pino({
    name,
    level: env.LOG_LEVEL,
    redact: {
      paths: REDACTED_PATHS,
      censor: '[REDACTED]',
    },
    ...(pretty ? { transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } } } : {}),
  });
}
