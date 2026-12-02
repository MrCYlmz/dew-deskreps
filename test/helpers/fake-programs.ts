import { basename } from 'node:path';

import { expect } from 'vitest';

import type {
  ProgramExit,
  ProgramOptions,
  ProgramRun,
  RunProgram,
} from '../../src/notify/programs.js';

// Stands in for starting external programs (notify-send, pw-play, paplay,
// xdg-open), so no test runs a real one (GH-4 AC 19, GH-49 AC 7). Each start
// is recorded with its arguments and options; a program runs until the test
// ends it, a signal ends it, or `respond` answers it at once.

// How a program answers on its own, or undefined to keep it running.
export type Respond = (
  file: string,
  args: readonly string[],
) => ProgramExit | undefined;

export class StartedProgram implements ProgramRun {
  readonly file: string;
  readonly args: readonly string[];
  readonly options: ProgramOptions;
  readonly signals: NodeJS.Signals[] = [];
  readonly exit: Promise<ProgramExit>;
  #resolve: (exit: ProgramExit) => void;
  #ended = false;

  constructor(file: string, args: readonly string[], options: ProgramOptions) {
    this.file = file;
    this.args = [...args];
    this.options = options;
    const { promise, resolve } = Promise.withResolvers<ProgramExit>();
    this.exit = promise;
    this.#resolve = resolve;
  }

  get name(): string {
    return basename(this.file);
  }

  get ended(): boolean {
    return this.#ended;
  }

  // A reminder notification, as opposed to a version check.
  get waits(): boolean {
    return this.args.includes('--wait');
  }

  // A hung program: every signal but SIGKILL is recorded and ignored.
  hangs = false;

  // notify-send --wait closes its notification on SIGINT and exits with 0,
  // printing no action (SPEC §5, GH-4 spike); a signal ends any other
  // program as signalled.
  kill(signal: NodeJS.Signals): void {
    this.signals.push(signal);
    if (this.hangs && signal !== 'SIGKILL') return;
    this.end(
      signal === 'SIGINT' && this.name === 'notify-send'
        ? { kind: 'exited', code: 0, stdout: '' }
        : { kind: 'signalled', signal, stdout: '' },
    );
  }

  end(exit: ProgramExit): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#resolve(exit);
  }

  // The user chose an action: notify-send --print-id prints the id, then the
  // action, and exits.
  choose(action: string): void {
    this.end({ kind: 'exited', code: 0, stdout: `7\n${action}\n` });
  }

  // Closed with its close button: only the id is printed.
  dismiss(): void {
    this.end({ kind: 'exited', code: 0, stdout: '7\n' });
  }
}

// notify-send --version answers at once with this version; every other
// program keeps running.
export function answersVersion(version: string): Respond {
  return (file, args) =>
    basename(file) === 'notify-send' && args.includes('--version')
      ? { kind: 'exited', code: 0, stdout: `notify-send ${version}\n` }
      : undefined;
}

export class FakePrograms {
  readonly started: StartedProgram[] = [];
  readonly #respond: Respond;

  constructor(respond: Respond = answersVersion('0.8.3')) {
    this.#respond = respond;
  }

  readonly #waiting: (() => void)[] = [];

  readonly run: RunProgram = (file, args, options = {}) => {
    const program = new StartedProgram(file, args, options);
    this.started.push(program);
    const answer = this.#respond(file, args);
    if (answer !== undefined) program.end(answer);
    for (const wake of this.#waiting.splice(0)) wake();
    return program;
  };

  // Resolves once the started programs meet `condition`, for a program the
  // daemon starts after other async work (a sound after its file check).
  async until(condition: () => boolean): Promise<void> {
    while (!condition()) {
      await new Promise<void>((resolve) => {
        this.#waiting.push(resolve);
      });
    }
  }

  named(name: string): StartedProgram[] {
    return this.started.filter((program) => program.name === name);
  }

  // The reminder notifications shown so far.
  notifications(): StartedProgram[] {
    return this.named('notify-send').filter(({ waits }) => waits);
  }

  // notify-send runs that are neither a reminder notification nor the
  // version check, such as the no-tab hint GH-49 removed.
  otherNotifications(): StartedProgram[] {
    return this.named('notify-send').filter(
      ({ waits, args }) => !waits && !args.includes('--version'),
    );
  }

  browserOpens(): StartedProgram[] {
    return this.named('xdg-open');
  }

  sounds(): StartedProgram[] {
    return this.started.filter(
      ({ name }) => name === 'pw-play' || name === 'paplay',
    );
  }
}

export function onlyOne(programs: StartedProgram[]): StartedProgram {
  expect(programs).toHaveLength(1);
  const [program] = programs;
  if (program === undefined) throw new Error('no program was started');
  return program;
}

// The positional arguments after `--` (SR-8) and the options before it.
export function splitAtDashes(args: readonly string[]): {
  options: string[];
  positional: string[];
} {
  const dashes = args.indexOf('--');
  expect(dashes, `-- is among ${JSON.stringify(args)}`).not.toBe(-1);
  return {
    options: args.slice(0, dashes),
    positional: args.slice(dashes + 1),
  };
}
