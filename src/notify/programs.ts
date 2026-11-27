import { spawn } from 'node:child_process';

import { MAX_CHILD_OUTPUT_BYTES } from '../config.js';

// The one place that starts external programs (SPEC §5, SR-8): an argument
// array, never a shell.

export interface ProgramOptions {
  // Kills the program with SIGTERM once it has run this long.
  timeoutMs?: number;
  // Added to the environment the daemon passes on.
  env?: Record<string, string>;
}

export type ProgramExit =
  | { kind: 'exited'; code: number; stdout: string }
  | { kind: 'signalled'; signal: NodeJS.Signals; stdout: string }
  // The program could not be started, e.g. ENOENT or EACCES.
  | { kind: 'failed'; message: string };

export interface ProgramRun {
  // Never rejects.
  readonly exit: Promise<ProgramExit>;
  kill(signal: NodeJS.Signals): void;
}

export type RunProgram = (
  file: string,
  args: readonly string[],
  options?: ProgramOptions,
) => ProgramRun;

export const runProgram: RunProgram = (file, args, options = {}) => {
  const child = spawn(file, args, {
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, ...options.env },
    ...(options.timeoutMs !== undefined && { timeout: options.timeoutMs }),
  });
  const chunks: Buffer[] = [];
  let kept = 0;
  // Output past the cap is read and dropped, so the child never blocks on a
  // full pipe.
  child.stdout.on('data', (chunk: Buffer) => {
    if (kept >= MAX_CHILD_OUTPUT_BYTES) return;
    const part = chunk.subarray(0, MAX_CHILD_OUTPUT_BYTES - kept);
    chunks.push(part);
    kept += part.length;
  });
  const exit = new Promise<ProgramExit>((resolve) => {
    // A failed start emits `error`, and may emit `close` after it: the first
    // one settles the exit.
    child.once('error', (error) => {
      resolve({ kind: 'failed', message: error.message });
    });
    child.once('close', (code, signal) => {
      const stdout = Buffer.concat(chunks).toString('utf8');
      if (signal !== null) resolve({ kind: 'signalled', signal, stdout });
      else if (code !== null) resolve({ kind: 'exited', code, stdout });
    });
  });
  return {
    exit,
    kill(signal) {
      child.kill(signal);
    },
  };
};

// For the log: holds no output, which may echo the arguments.
export function describeExit(exit: ProgramExit): string {
  switch (exit.kind) {
    case 'exited':
      return `exit code ${String(exit.code)}`;
    case 'signalled':
      return `ended by ${exit.signal}`;
    case 'failed':
      return `could not start: ${exit.message}`;
  }
}

export interface ProgramGroup {
  run: RunProgram;
  // Sends SIGINT to every program still running, which also closes a
  // notify-send --wait notification (SPEC §5), and resolves once all have
  // exited. Programs started afterwards fail at once.
  interruptAll(): Promise<void>;
  // SIGKILL to every program still running, for one that ignored SIGINT;
  // resolves once all have exited.
  killAll(): Promise<void>;
}

// For the daemon's stop (SPEC §5 lifecycle, AC 16): no child outlives it.
export function groupPrograms(run: RunProgram): ProgramGroup {
  const running = new Set<ProgramRun>();
  let stopped = false;

  function signalAll(signal: NodeJS.Signals): Promise<void> {
    const exits = [...running].map((program) => {
      program.kill(signal);
      return program.exit;
    });
    return Promise.all(exits).then(() => undefined);
  }

  return {
    run(file, args, options) {
      if (stopped) {
        return {
          exit: Promise.resolve({
            kind: 'failed',
            message: 'the daemon is stopping',
          }),
          kill() {
            // Nothing runs.
          },
        };
      }
      const program = run(file, args, options);
      running.add(program);
      void program.exit.then(() => running.delete(program));
      return program;
    },

    interruptAll() {
      stopped = true;
      return signalAll('SIGINT');
    },

    killAll: () => signalAll('SIGKILL'),
  };
}
