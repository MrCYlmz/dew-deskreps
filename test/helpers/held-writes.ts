import type * as FsPromises from 'node:fs/promises';

// A test file mocks node:fs/promises with this wrapper to keep a data file
// write pending: while a hold is armed, the rename that finishes a write
// over data.json waits until the test releases it.

interface Hold {
  reached: PromiseWithResolvers<undefined>;
  released: PromiseWithResolvers<undefined>;
}

let hold: Hold | undefined;

export interface HeldWrite {
  // Settles once a write is waiting at its final rename.
  reached: Promise<void>;
  release(): void;
}

export function holdDataWrites(): HeldWrite {
  const armed: Hold = {
    reached: Promise.withResolvers<undefined>(),
    released: Promise.withResolvers<undefined>(),
  };
  hold = armed;
  return {
    reached: armed.reached.promise,
    release() {
      hold = undefined;
      armed.released.resolve(undefined);
    },
  };
}

export function releaseHeldWrites(): void {
  hold?.released.resolve(undefined);
  hold = undefined;
}

export function withHeldWrites<Fs extends Pick<typeof FsPromises, 'rename'>>(
  actual: Fs,
): Fs {
  return {
    ...actual,
    async rename(from: string, to: string): Promise<void> {
      const armed = hold;
      if (armed !== undefined && to.endsWith('data.json')) {
        armed.reached.resolve(undefined);
        await armed.released.promise;
      }
      return actual.rename(from, to);
    },
  };
}
