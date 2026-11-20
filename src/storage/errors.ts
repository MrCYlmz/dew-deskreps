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
