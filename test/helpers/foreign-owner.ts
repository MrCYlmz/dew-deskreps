import type { PathLike, Stats } from 'node:fs';
import type * as FsPromises from 'node:fs/promises';

// A test that does not run as root cannot create a file owned by another user,
// and faking process.getuid() makes the folder foreign too. So a test file
// mocks node:fs/promises with these wrappers, and the listed paths report
// another owner while their folder stays the user's own.
const foreignPaths = new Set<string>();

export function reportForeignOwner(path: string): void {
  foreignPaths.add(path);
}

export function clearForeignOwners(): void {
  foreignPaths.clear();
}

function withOwner(path: PathLike, stats: Stats): Stats {
  if (typeof path === 'string' && foreignPaths.has(path)) {
    stats.uid = stats.uid + 1;
  }
  return stats;
}

export function withForeignOwners(actual: typeof FsPromises) {
  return {
    ...actual,
    async stat(path: PathLike): Promise<Stats> {
      return withOwner(path, await actual.stat(path));
    },
    async lstat(path: PathLike): Promise<Stats> {
      return withOwner(path, await actual.lstat(path));
    },
  };
}
