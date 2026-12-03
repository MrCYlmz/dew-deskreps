import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';
import { z } from 'zod';

import { DEFAULT_CONFIG, type Config } from '../../src/config.js';
import type { Clock, MeetingCheck } from '../../src/domain/ports.js';
import { createMicSource } from '../../src/meetings/mic-source.js';
import type { ProgramExit } from '../../src/notify/programs.js';
import { FakePrograms, onlyOne } from '../helpers/fake-programs.js';
import { RecordingLogger } from '../helpers/recording-logger.js';
import { settle } from '../helpers/sse.js';

// GH-12 AC 3 and AC 4 (SPEC §6 source A, §5, A18, A42, SR-8, SR-10, SR-19):
// the mic source polls pactl, run by fake programs, and reports busy or free.
// The pactl outputs in test/helpers/pactl/ are from the GH-12 spike (§10
// item 27), personal values replaced.

const PACTL = '/opt/test-bin/pactl';
const PACTL_ARGS = ['-f', 'json', 'list', 'source-outputs'];
const CHILD_TIMEOUT_MS = 5_000;
// GH-4: the most output kept from a child.
const MAX_CHILD_OUTPUT_BYTES = 64 * 1024;
const start = new Date('2026-11-19T08:00:00.000Z');

// Runs each timer the way setInterval does: on time, without waiting for the
// run before, so a poll that hangs does not hold the next one back.
class IntervalClock implements Clock {
  #now = new Date(start);
  #timers = new Set<{
    intervalMs: number;
    nextAt: number;
    run: () => Promise<void>;
  }>();

  now(): Date {
    return new Date(this.#now);
  }

  every(intervalMs: number, run: () => Promise<void>): () => void {
    const timer = { intervalMs, nextAt: this.#now.getTime() + intervalMs, run };
    this.#timers.add(timer);
    return () => {
      this.#timers.delete(timer);
    };
  }

  async runFor(ms: number): Promise<void> {
    const end = this.#now.getTime() + ms;
    for (;;) {
      const due = [...this.#timers]
        .filter(({ nextAt }) => nextAt <= end)
        .sort((first, second) => first.nextAt - second.nextAt)[0];
      if (due === undefined) break;
      this.#now = new Date(due.nextAt);
      due.nextAt += due.intervalMs;
      void due.run();
      await settle();
    }
    this.#now = new Date(end);
    await settle();
  }
}

function pactlOutput(name: string): Promise<string> {
  return readFile(
    join(import.meta.dirname, '../helpers/pactl', `${name}.json`),
    'utf8',
  );
}

// Only what the tests change; every other field is kept as pactl printed it.
const SourceOutputsSchema = z.array(
  z.looseObject({ properties: z.record(z.string(), z.string()) }),
);
type SourceOutput = z.infer<typeof SourceOutputsSchema>[number];

async function sourceOutputs(name: string): Promise<SourceOutput[]> {
  return SourceOutputsSchema.parse(JSON.parse(await pactlOutput(name)));
}

// The Chrome capture of the spike, changed.
async function chromeChanged(
  change: (output: SourceOutput) => SourceOutput,
): Promise<string> {
  return JSON.stringify((await sourceOutputs('chrome-unmuted')).map(change));
}

function chromeWithProperties(
  change: (properties: Record<string, string>) => Record<string, string>,
): Promise<string> {
  return chromeChanged((output) => ({
    ...output,
    properties: change({ ...output.properties }),
  }));
}

function withProcessNames(processNames: string[]): Config {
  return {
    ...DEFAULT_CONFIG,
    meetings: {
      ...DEFAULT_CONFIG.meetings,
      mic: { ...DEFAULT_CONFIG.meetings.mic, processNames },
    },
  };
}

function withMic(mic: Partial<Config['meetings']['mic']>): Config {
  return {
    ...DEFAULT_CONFIG,
    meetings: {
      ...DEFAULT_CONFIG.meetings,
      mic: { ...DEFAULT_CONFIG.meetings.mic, ...mic },
    },
  };
}

const stops: (() => void)[] = [];

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

interface SetUpOptions {
  pactl?: string | undefined;
  config?: Config;
  // How pactl answers; undefined keeps it running.
  answer?: () => ProgramExit | undefined;
}

function setUp(options: SetUpOptions = {}) {
  const clock = new IntervalClock();
  const logger = new RecordingLogger();
  let answer = options.answer ?? (() => succeeded('[]'));
  const programs = new FakePrograms((file) =>
    file === PACTL ? answer() : undefined,
  );
  let warningChanges = 0;
  const config = options.config ?? DEFAULT_CONFIG;
  const source = createMicSource({
    pactl: 'pactl' in options ? options.pactl : PACTL,
    run: programs.run,
    clock,
    config: () => config,
    logger,
    onWarningsChanged: () => {
      warningChanges += 1;
    },
  });
  const reports: { check: MeetingCheck; at: number }[] = [];
  stops.push(
    source.start((check) => {
      reports.push({ check, at: clock.now().getTime() });
      return Promise.resolve();
    }),
  );
  const pollMs = config.meetings.mic.pollSeconds * 1000;
  return {
    clock,
    logger,
    programs,
    source,
    reports,
    pollMs,
    warningChanges: () => warningChanges,
    answerWith: (next: () => ProgramExit | undefined) => {
      answer = next;
    },
    // The next poll, pollSeconds on.
    poll: () => clock.runFor(pollMs),
    lastCheck: (): MeetingCheck | undefined => reports.at(-1)?.check,
  };
}

function succeeded(stdout: string): ProgramExit {
  return { kind: 'exited', code: 0, stdout };
}

describe('polling pactl (AC 3, SPEC §6, SR-8, SR-10, A18)', () => {
  test('polls every mic.pollSeconds, the first poll pollSeconds after start', async () => {
    const { clock, programs, pollMs } = setUp({
      config: withMic({ pollSeconds: 20 }),
    });
    expect(pollMs).toBe(20_000);

    await clock.runFor(19_999);
    expect(programs.named('pactl')).toHaveLength(0);
    await clock.runFor(1);
    expect(programs.named('pactl')).toHaveLength(1);
    await clock.runFor(40_000);
    expect(programs.named('pactl')).toHaveLength(3);
  });

  test('runs pactl by the absolute path it was given, with -f json list source-outputs as an argument array', async () => {
    const { programs, poll } = setUp();

    await poll();

    const run = onlyOne(programs.named('pactl'));
    expect(run.file).toBe(PACTL);
    expect(run.args).toEqual(PACTL_ARGS);
  });

  test('gives each poll the 5 s child timeout (A18)', async () => {
    const { programs, poll } = setUp();

    await poll();

    expect(onlyOne(programs.named('pactl')).options.timeoutMs).toBe(
      CHILD_TIMEOUT_MS,
    );
  });

  test('at most one poll runs at a time: a poll still running holds back the next', async () => {
    const { clock, programs, pollMs } = setUp({ answer: () => undefined });

    await clock.runFor(5 * pollMs);

    expect(programs.named('pactl')).toHaveLength(1);
  });

  test('once the running poll ends, the next interval polls again', async () => {
    const { clock, programs, pollMs } = setUp({ answer: () => undefined });
    await clock.runFor(2 * pollMs);
    onlyOne(programs.named('pactl')).end(succeeded('[]'));
    await settle();

    await clock.runFor(pollMs);

    expect(programs.named('pactl')).toHaveLength(2);
  });

  test('polls nothing while mic.enabled is false', async () => {
    const { programs, reports, pollMs, clock } = setUp({
      config: withMic({ enabled: false }),
    });

    await clock.runFor(10 * pollMs);

    expect(programs.started).toEqual([]);
    expect(reports.filter(({ check }) => check.busy)).toEqual([]);
  });

  test('polls no more once stopped', async () => {
    const { programs, clock, pollMs } = setUp();
    await clock.runFor(pollMs);

    for (const stop of stops.splice(0)) stop();
    await clock.runFor(5 * pollMs);

    expect(programs.named('pactl')).toHaveLength(1);
  });
});

describe('busy or free from the source outputs (AC 3, SPEC §6, §10 item 27)', () => {
  test('nothing capturing the mic is free', async () => {
    const output = await pactlOutput('none');
    const { poll, lastCheck } = setUp({ answer: () => succeeded(output) });

    await poll();

    expect(lastCheck()).toEqual({ busy: false });
  });

  test('each poll reports its result, at the time of the poll', async () => {
    const output = await pactlOutput('chrome-unmuted');
    const { poll, reports, pollMs } = setUp({
      answer: () => succeeded(output),
    });

    await poll();
    await poll();

    expect(reports.map(({ at }) => at)).toEqual([
      start.getTime() + pollMs,
      start.getTime() + 2 * pollMs,
    ]);
  });

  test.each([
    ['Google Chrome (deb)', 'chrome-unmuted', 'chrome'],
    ['Google Chrome muted in the call', 'chrome-muted', 'chrome'],
    [
      'Google Chrome with the stream muted in PipeWire',
      'chrome-stream-muted',
      'chrome',
    ],
    ['Chromium (snap)', 'chromium-unmuted', 'chrome'],
    ['Chromium muted in the call', 'chromium-muted', 'chrome'],
    ['Firefox (snap)', 'firefox-unmuted', 'firefox'],
    ['Firefox muted in the call', 'firefox-muted', 'firefox'],
  ])(
    '%s capturing the mic is busy, with the matched name as the reason',
    async (_browser, fixture, name) => {
      const output = await pactlOutput(fixture);
      const { poll, lastCheck } = setUp({ answer: () => succeeded(output) });

      await poll();

      expect(lastCheck()).toEqual({ busy: true, reason: name });
    },
  );

  test('a corked source output still counts as busy', async () => {
    const output = await chromeChanged((source) => ({
      ...source,
      corked: true,
    }));
    const { poll, lastCheck } = setUp({ answer: () => succeeded(output) });

    await poll();

    expect(lastCheck()).toEqual({ busy: true, reason: 'chrome' });
  });

  test('the binary is matched case-insensitively; the reason is the name as configured', async () => {
    const output = await chromeWithProperties((properties) => ({
      ...properties,
      'application.process.binary': 'CHROME',
    }));
    const { poll, lastCheck } = setUp({
      config: withProcessNames(['Chrome']),
      answer: () => succeeded(output),
    });

    await poll();

    expect(lastCheck()).toEqual({ busy: true, reason: 'Chrome' });
  });

  test('a process not in mic.processNames is free', async () => {
    const output = await pactlOutput('firefox-unmuted');
    const { poll, lastCheck } = setUp({
      config: withProcessNames(['chrome']),
      answer: () => succeeded(output),
    });

    await poll();

    expect(lastCheck()).toEqual({ busy: false });
  });

  test.each([
    ['a longer name', 'chrome-sandbox'],
    ['a shorter name', 'chrom'],
    ['a path', '/opt/google/chrome/chrome'],
  ])(
    'the binary must equal a name as a whole value: %s is free',
    async (_case, binary) => {
      const output = await chromeWithProperties((properties) => ({
        ...properties,
        'application.process.binary': binary,
      }));
      const { poll, lastCheck } = setUp({
        config: withProcessNames(['chrome']),
        answer: () => succeeded(output),
      });

      await poll();

      expect(lastCheck()).toEqual({ busy: false });
    },
  );

  test('a source output without application.process.binary never matches, whatever its application.name', async () => {
    const output = await chromeWithProperties((properties) => {
      const without: Record<string, string> = {
        ...properties,
        'application.name': 'chrome',
      };
      delete without['application.process.binary'];
      return without;
    });
    const { poll, lastCheck } = setUp({ answer: () => succeeded(output) });

    await poll();

    expect(lastCheck()).toEqual({ busy: false });
  });

  test('one matching source output among others is busy', async () => {
    const chrome = await sourceOutputs('chrome-unmuted');
    const recorder = chrome.map((output) => ({
      ...output,
      properties: {
        ...output.properties,
        'application.process.binary': 'arecord',
        'application.name': 'arecord',
      },
    }));
    const output = JSON.stringify([...recorder, ...chrome]);
    const { poll, lastCheck } = setUp({ answer: () => succeeded(output) });

    await poll();

    expect(lastCheck()).toEqual({ busy: true, reason: 'chrome' });
  });

  test('processNames is read at each poll', async () => {
    const output = await pactlOutput('firefox-unmuted');
    let config = withProcessNames(['chrome']);
    const clock = new IntervalClock();
    const programs = new FakePrograms(() => succeeded(output));
    const source = createMicSource({
      pactl: PACTL,
      run: programs.run,
      clock,
      config: () => config,
      logger: new RecordingLogger(),
      onWarningsChanged: () => undefined,
    });
    const checks: MeetingCheck[] = [];
    stops.push(
      source.start((check) => {
        checks.push(check);
        return Promise.resolve();
      }),
    );
    const pollMs = config.meetings.mic.pollSeconds * 1000;
    await clock.runFor(pollMs);

    config = withProcessNames(['firefox']);
    await clock.runFor(pollMs);

    expect(checks).toEqual([
      { busy: false },
      { busy: true, reason: 'firefox' },
    ]);
  });
});

describe('pactl missing at startup (AC 4, SPEC §5)', () => {
  test('starts no program, reports free and adds no mic_check_failed', async () => {
    const { programs, reports, clock, pollMs, source } = setUp({
      pactl: undefined,
    });

    await clock.runFor(5 * pollMs);

    expect(programs.started).toEqual([]);
    expect(reports.filter(({ check }) => check.busy)).toEqual([]);
    expect(source.warnings()).toEqual([]);
  });
});

describe('a failing poll (AC 4, A42, SR-19)', () => {
  const failures: [string, () => ProgramExit][] = [
    ['a non-zero exit', () => ({ kind: 'exited', code: 1, stdout: '' })],
    ['a timeout', () => ({ kind: 'signalled', signal: 'SIGTERM', stdout: '' })],
    [
      'a start that failed',
      () => ({ kind: 'failed', message: 'spawn EACCES' }),
    ],
    ['unparsable JSON', () => succeeded('[{"index":126,"driver":')],
    ['JSON that is no list', () => succeeded('{"source_outputs":[]}')],
    ['a list of no source outputs', () => succeeded('[1, "chrome"]')],
  ];

  test.each(failures)(
    '%s adds mic_check_failed and calls onWarningsChanged',
    async (_failure, exit) => {
      const { poll, answerWith, source, warningChanges } = setUp();
      await poll();
      expect(source.warnings()).toEqual([]);

      answerWith(exit);
      await poll();

      expect(source.warnings()).toEqual(['mic_check_failed']);
      expect(warningChanges()).toBe(1);
    },
  );

  test.each(failures)(
    '%s keeps the last result: busy stays busy',
    async (_failure, exit) => {
      const busy = await pactlOutput('chrome-unmuted');
      const { poll, answerWith, lastCheck } = setUp({
        answer: () => succeeded(busy),
      });
      await poll();

      answerWith(exit);
      await poll();
      await poll();

      expect(lastCheck()).toEqual({ busy: true, reason: 'chrome' });
    },
  );

  test('a failure keeps a free result free', async () => {
    const { poll, answerWith, reports } = setUp();
    await poll();

    answerWith(() => ({ kind: 'exited', code: 1, stdout: '' }));
    await poll();

    expect(reports.filter(({ check }) => check.busy)).toEqual([]);
  });

  test('output cut at the output cap counts as a failed poll', async () => {
    const [chrome] = await sourceOutputs('chrome-unmuted');
    const many = JSON.stringify(Array.from({ length: 100 }, () => chrome));
    expect(many.length).toBeGreaterThan(MAX_CHILD_OUTPUT_BYTES);
    const { poll, source } = setUp({
      answer: () => succeeded(many.slice(0, MAX_CHILD_OUTPUT_BYTES)),
    });

    await poll();

    expect(source.warnings()).toEqual(['mic_check_failed']);
  });

  test('the next successful poll clears mic_check_failed and calls onWarningsChanged again', async () => {
    const { poll, answerWith, source, warningChanges, lastCheck } = setUp();
    answerWith(() => ({ kind: 'exited', code: 1, stdout: '' }));
    await poll();
    const busy = await pactlOutput('firefox-unmuted');

    answerWith(() => succeeded(busy));
    await poll();

    expect(source.warnings()).toEqual([]);
    expect(warningChanges()).toBe(2);
    expect(lastCheck()).toEqual({ busy: true, reason: 'firefox' });
  });

  test('is logged as a warning that holds none of the output', async () => {
    const leaked =
      '[{"properties":{"media.name":"Secret review | Microsoft Teams"';
    const { poll, answerWith, logger } = setUp();
    await poll();
    const linesBefore = logger.lines.length;

    answerWith(() => succeeded(leaked));
    await poll();

    const logged = logger.lines.slice(linesBefore);
    expect(logged.map(({ level }) => level)).toEqual(['warn']);
    expect(logged[0]?.message).not.toContain('Secret review');
    expect(logged[0]?.message).not.toContain('media.name');
  });

  test('a non-zero exit is logged without the output it printed', async () => {
    const { poll, answerWith, logger } = setUp();
    await poll();
    const linesBefore = logger.lines.length;

    answerWith(() => ({
      kind: 'exited',
      code: 1,
      stdout: 'Connection failure: host user-laptop',
    }));
    await poll();

    const logged = logger.lines.slice(linesBefore);
    expect(logged.map(({ level }) => level)).toEqual(['warn']);
    expect(logged[0]?.message).not.toContain('user-laptop');
  });
});

describe('what the mic source logs (SPEC §6, SR-19)', () => {
  test('a busy poll logs no property of the output, the page title in media.name included', async () => {
    const output = await pactlOutput('firefox-unmuted');
    const { poll, logger } = setUp({ answer: () => succeeded(output) });

    await poll();
    await poll();

    const text = logger.lines.map(({ message }) => message).join('\n');
    for (const value of [
      'Meeting title',
      'Microsoft Teams',
      '12345',
      '0123456789abcdef0123456789abcdef',
    ]) {
      expect(text).not.toContain(value);
    }
  });
});

// GH-12 review round 1 (decisions.md, backend 2 and 4, security L1).
describe('a poll that ends unusually (review round 1)', () => {
  test('a poll still running when the source is stopped reports nothing once it ends', async () => {
    const busy = await pactlOutput('chrome-unmuted');
    const { poll, programs, reports } = setUp({ answer: () => undefined });
    await poll();
    const running = onlyOne(programs.named('pactl'));

    for (const stop of stops.splice(0)) stop();
    running.end(succeeded(busy));
    await settle();

    expect(reports).toEqual([]);
  });

  test('a poll ended by SIGINT, as the daemon stop ends it, is no failure', async () => {
    const { poll, programs, source, logger, warningChanges, reports } = setUp({
      answer: () => undefined,
    });
    await poll();

    onlyOne(programs.named('pactl')).end({
      kind: 'signalled',
      signal: 'SIGINT',
      stdout: '',
    });
    await settle();

    expect(source.warnings()).toEqual([]);
    expect(warningChanges()).toBe(0);
    expect(logger.messages('warn')).toEqual([]);
    expect(reports).toEqual([]);
  });

  test('a poll killed with SIGKILL after ignoring the timeout counts as failed (security L1)', async () => {
    const { poll, answerWith, source } = setUp();
    await poll();

    answerWith(() => ({ kind: 'signalled', signal: 'SIGKILL', stdout: '' }));
    await poll();

    expect(source.warnings()).toEqual(['mic_check_failed']);
  });
});
