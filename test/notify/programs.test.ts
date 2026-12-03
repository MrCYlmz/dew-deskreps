import { describe, expect, onTestFinished, test } from 'vitest';

import { CHILD_KILL_GRACE_MS } from '../../src/config.js';
import { runProgram } from '../../src/notify/programs.js';

// GH-4 AC 4 (SR-8): the one place that starts external programs. These tests
// start Node itself as the program, never notify-send or a sound player.

const node = process.execPath;

// SPEC §5 hardening (review S3): output kept per child.
const OUTPUT_CAP_BYTES = 64 * 1024;

function script(source: string, ...args: string[]): string[] {
  return ['-e', source, ...args];
}

const printArguments =
  'process.stdout.write(JSON.stringify(process.argv.slice(1)))';

describe('runProgram (AC 4)', () => {
  test('hands every argument to the program as it is, with no shell to expand it', async () => {
    const run = runProgram(
      node,
      script(printArguments, '$(echo injected)', 'a; rm -rf b', '*', '"q"'),
    );

    const exit = await run.exit;

    expect(exit).toEqual({
      kind: 'exited',
      code: 0,
      stdout: JSON.stringify(['$(echo injected)', 'a; rm -rf b', '*', '"q"']),
    });
  });

  test('reports the exit code and what the program printed', async () => {
    const run = runProgram(
      node,
      script("process.stdout.write('17\\ndone\\n'); process.exitCode = 42"),
    );

    expect(await run.exit).toEqual({
      kind: 'exited',
      code: 42,
      stdout: '17\ndone\n',
    });
  });

  test('adds the given variables to the daemon environment the program inherits', async () => {
    const run = runProgram(
      node,
      script(
        'process.stdout.write(JSON.stringify([process.env.NOTIFY_IGNORE_PORTAL, process.env.PATH]))',
      ),
      { env: { NOTIFY_IGNORE_PORTAL: '1' } },
    );

    const exit = await run.exit;

    expect(exit.kind === 'exited' && JSON.parse(exit.stdout)).toEqual([
      '1',
      process.env.PATH,
    ]);
  });

  // S3: 1 MiB is far beyond a pipe's buffer, so a parent that stopped
  // reading would leave the child blocked on its write and never exiting.
  test('a program printing more than 64 KiB exits normally and at most 64 KiB of its output is kept', async () => {
    const run = runProgram(
      node,
      script(
        "process.stdout.write('x'.repeat(1024 * 1024)); process.exitCode = 3",
      ),
    );

    const exit = await run.exit;

    expect(exit.kind === 'exited' && exit.code).toBe(3);
    expect(
      exit.kind === 'exited' && Buffer.byteLength(exit.stdout),
    ).toBeLessThanOrEqual(OUTPUT_CAP_BYTES);
    expect(exit.kind === 'exited' && exit.stdout.length).toBeGreaterThan(0);
  });

  test('a program that cannot be started is reported as failed, not thrown', async () => {
    const run = runProgram('/nonexistent/deskreps-test/notify-send', [
      '--version',
    ]);

    expect((await run.exit).kind).toBe('failed');
  });

  test('kill sends the signal to the program', async () => {
    const run = runProgram(node, script('setInterval(() => {}, 1000)'));

    run.kill('SIGINT');

    expect(await run.exit).toMatchObject({
      kind: 'signalled',
      signal: 'SIGINT',
    });
  });

  // The program never ends by itself, so only the timeout can end it.
  test('a program still running at its timeout is killed', async () => {
    const run = runProgram(node, script('setInterval(() => {}, 1000)'), {
      timeoutMs: 50,
    });

    expect((await run.exit).kind).toBe('signalled');
  });

  // GH-12 security L1: a program that ignores the timeout's SIGTERM would
  // never settle, so after a short grace it gets SIGKILL. The timeout leaves
  // Node time to install its SIGTERM handler first, even on a slow CI runner:
  // a SIGTERM that comes earlier ends the program before the grace starts.
  const HANDLER_STARTUP_MS = 5_000;
  test(
    'a program that ignores SIGTERM at its timeout is killed with SIGKILL after the grace',
    async () => {
      const run = runProgram(
        node,
        script("process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"),
        { timeoutMs: HANDLER_STARTUP_MS },
      );
      // A run that fails here must not leave the program behind.
      onTestFinished(() => {
        run.kill('SIGKILL');
      });

      expect(await run.exit).toMatchObject({
        kind: 'signalled',
        signal: 'SIGKILL',
      });
    },
    HANDLER_STARTUP_MS + CHILD_KILL_GRACE_MS + 5_000,
  );
});
