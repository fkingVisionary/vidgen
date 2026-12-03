/**
 * A channel configuration that cannot be resolved: a project or channel that
 * does not exist (404), or a configuration that is inconsistent or cannot be
 * read (409). It carries the status and code the API answers with, since this
 * package depends on no pipeline package, and it says it is not retryable: a
 * misconfigured channel does not fix itself, so a stage fails at once with the
 * reason instead of trying again.
 */
export class ChannelConfigError extends Error {
  readonly retryable = false;
  readonly code: 'NOT_FOUND' | 'CONFLICT';

  constructor(
    message: string,
    readonly httpStatus: 404 | 409 = 409,
  ) {
    super(message);
    this.name = 'ChannelConfigError';
    this.code = httpStatus === 404 ? 'NOT_FOUND' : 'CONFLICT';
  }
}

export const notFound = (what: string, id: string) => new ChannelConfigError(`${what} ${id} not found`, 404);
