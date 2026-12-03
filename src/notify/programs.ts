import { spawn } from 'node:child_process';

import { CHILD_KILL_GRACE_MS, MAX_CHILD_OUTPUT_BYTES } from '../config.js';
import type {
  ProgramExit,
  ProgramRun,
  RunProgram,
  StopSignal,
} from '../domain/ports.js';

export type {
  ProgramExit,
  ProgramOptions,
  ProgramRun,
  RunProgram,
} from '../domain/ports.js';

// The one place that starts external programs (SPEC §5, SR-8): an argument
// array, never a shell.

export const runProgram: RunProgram = (file, args, options = {}) => {
  const child = spawn(file, args, {
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, ...options.env },
    ...(options.timeoutMs !== undefined && { timeout: options.timeoutMs }),
  });
  // Security L1 (GH-12): a program that ignores the timeout's SIGTERM would
  // never settle its exit, so it gets SIGKILL once the grace has passed.
  if (options.timeoutMs !== undefined) {
    const killAt = AbortSignal.timeout(options.timeoutMs + CHILD_KILL_GRACE_MS);
    const kill = () => {
      child.kill('SIGKILL');
    };
    killAt.addEventListener('abort', kill, { once: true });
    child.once('close', () => {
      killAt.removeEventListener('abort', kill);
    });
  }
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

  function signalAll(signal: StopSignal): Promise<void> {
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
