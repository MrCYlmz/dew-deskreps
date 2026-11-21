// `update` rejects with it; the code is the API error code a route answers
// with (SPEC §3.5, A25).
export class StorageError extends Error {
  readonly code: 'storage_error' | 'limit_reached';

  constructor(
    code: 'storage_error' | 'limit_reached',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'StorageError';
    this.code = code;
  }
}

// A one-line refusal to start that the user can fix: the message names the
// cause and the fix, never a value from the file (A57).
export class LoadRefusedError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'LoadRefusedError';
  }
}

// `saveConfig` rejects with it; the message names the first invalid field.
export class ConfigInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigInvalidError';
  }
}

// For a log line (SR-19, A57): the project's own errors name paths and
// fields, never values, so their message is kept; any other error may quote
// its input and is named by its class only.
export function describeForLog(error: unknown): string {
  if (
    error instanceof StorageError ||
    error instanceof LoadRefusedError ||
    error instanceof ConfigInvalidError
  ) {
    return `${error.name}: ${error.message}`;
  }
  return error instanceof Error ? error.name : 'unknown error';
}
