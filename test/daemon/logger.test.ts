import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, test } from 'vitest';

import { createFileLogger } from '../../src/daemon/logger.js';
import { makeTempDir, modeOf, removeTempDir } from '../helpers/data-file.js';
import { FakeClock } from '../helpers/fake-clock.js';
import { hasControlCharacter } from '../helpers/text.js';

// SPEC §2 logs, SR-19, A57.
const MiB = 1024 * 1024;
const start = new Date('2026-11-19T08:00:00.000Z');

let tempDir: string;
let stateDir: string;
let logFile: string;
let clock: FakeClock;

beforeEach(async () => {
  process.umask(0o022);
  tempDir = await makeTempDir();
  stateDir = join(tempDir, 'state', 'deskreps');
  logFile = join(stateDir, 'deskreps.log');
  clock = new FakeClock(start);
});

afterEach(async () => {
  await removeTempDir(tempDir);
});

async function logLines(path = logFile): Promise<string[]> {
  return (await readFile(path, 'utf8')).split('\n').filter(Boolean);
}

async function prepareStateDir(): Promise<void> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
}

test('each event appends one line "<UTC ISO time> <level> <message>"', async () => {
  const logger = createFileLogger({ file: logFile, clock });

  logger.info('listening on http://127.0.0.1:4777');
  clock.advance(1500);
  logger.warn('meeting source failed');
  clock.set(new Date('2026-11-19T09:30:00.250Z'));
  logger.error('storage write failed');

  expect(await readFile(logFile, 'utf8')).toBe(
    '2026-11-19T08:00:00.000Z info listening on http://127.0.0.1:4777\n' +
      '2026-11-19T08:00:01.500Z warn meeting source failed\n' +
      '2026-11-19T09:30:00.250Z error storage write failed\n',
  );
});

test('the logger appends to an existing log', async () => {
  await prepareStateDir();
  await writeFile(logFile, '2026-11-18T08:00:00.000Z info stopping\n', {
    mode: 0o600,
  });
  const logger = createFileLogger({ file: logFile, clock });

  logger.info('started');

  expect(await logLines()).toEqual([
    '2026-11-18T08:00:00.000Z info stopping',
    '2026-11-19T08:00:00.000Z info started',
  ]);
});

test('the log file is 0600 in a 0700 folder, created when missing', async () => {
  const logger = createFileLogger({ file: logFile, clock });

  logger.info('started');

  expect(await modeOf(stateDir)).toBe(0o700);
  expect(await modeOf(logFile)).toBe(0o600);
});

test('a log under the limit does not rotate', async () => {
  await prepareStateDir();
  await writeFile(logFile, 'x'.repeat(10), { mode: 0o600 });
  const logger = createFileLogger({ file: logFile, clock, maxBytes: 100 });

  logger.info('started');

  expect((await readdir(stateDir)).sort()).toEqual(['deskreps.log']);
});

test('a log that reached the limit moves to deskreps.log.1 and the event starts a new log', async () => {
  await prepareStateDir();
  const full = 'x'.repeat(100);
  await writeFile(logFile, full, { mode: 0o600 });
  const logger = createFileLogger({ file: logFile, clock, maxBytes: 100 });

  logger.info('started');

  expect(await readFile(`${logFile}.1`, 'utf8')).toBe(full);
  expect(await logLines()).toEqual(['2026-11-19T08:00:00.000Z info started']);
});

test('the log rotates at 1 MiB by default', async () => {
  await prepareStateDir();
  await writeFile(logFile, 'x'.repeat(MiB), { mode: 0o600 });
  const logger = createFileLogger({ file: logFile, clock });

  logger.info('started');

  expect((await readFile(`${logFile}.1`)).length).toBe(MiB);
  expect(await logLines()).toEqual(['2026-11-19T08:00:00.000Z info started']);
});

test('rotation keeps at most 3 files: .1 moves to .2 and the oldest is dropped', async () => {
  await prepareStateDir();
  await writeFile(`${logFile}.2`, 'a'.repeat(100), { mode: 0o600 });
  await writeFile(`${logFile}.1`, 'b'.repeat(100), { mode: 0o600 });
  await writeFile(logFile, 'c'.repeat(100), { mode: 0o600 });
  const logger = createFileLogger({ file: logFile, clock, maxBytes: 100 });

  logger.info('started');

  expect((await readdir(stateDir)).sort()).toEqual([
    'deskreps.log',
    'deskreps.log.1',
    'deskreps.log.2',
  ]);
  expect(await readFile(`${logFile}.2`, 'utf8')).toBe('b'.repeat(100));
  expect(await readFile(`${logFile}.1`, 'utf8')).toBe('c'.repeat(100));
  expect(await logLines()).toEqual(['2026-11-19T08:00:00.000Z info started']);
});

test('a long run of events never leaves more than 3 log files', async () => {
  const logger = createFileLogger({ file: logFile, clock, maxBytes: 100 });

  for (let event = 0; event < 40; event++)
    logger.info(`event ${String(event)}`);

  expect((await readdir(stateDir)).sort()).toEqual([
    'deskreps.log',
    'deskreps.log.1',
    'deskreps.log.2',
  ]);
  const newestFirst = [
    ...(await logLines()).reverse(),
    ...(await logLines(`${logFile}.1`)).reverse(),
    ...(await logLines(`${logFile}.2`)).reverse(),
  ];
  expect(newestFirst[0]).toBe('2026-11-19T08:00:00.000Z info event 39');
  const numbers = newestFirst.map((line) => Number(line.split(' event ')[1]));
  expect(numbers).toEqual(numbers.map((_number, index) => 39 - index));
});

test('control characters in a message are escaped, so one event stays one line', async () => {
  const logger = createFileLogger({ file: logFile, clock });

  logger.warn('first\nsecond\r\u001b[31mthird\u0007\u0085fourth\ttab');

  const text = await readFile(logFile, 'utf8');
  const lines = text.split('\n');
  expect(lines).toHaveLength(2);
  expect(lines[1]).toBe('');
  const [line = ''] = lines;
  expect(hasControlCharacter(line)).toBe(false);
  expect(line.startsWith('2026-11-19T08:00:00.000Z warn first')).toBe(true);
  for (const part of ['second', 'third', 'fourth', 'tab']) {
    expect(line).toContain(part);
  }
});

// Security L2, SR-14: loose modes are fixed at startup, the log included.
test('an existing log file with a loose mode is tightened to 0600', async () => {
  await prepareStateDir();
  await writeFile(logFile, '2026-11-18T08:00:00.000Z info stopping\n');
  await chmod(logFile, 0o644);
  const logger = createFileLogger({ file: logFile, clock });

  logger.info('started');

  expect(await modeOf(logFile)).toBe(0o600);
});

test('a loose log that rotates is 0600 as deskreps.log.1', async () => {
  await prepareStateDir();
  await writeFile(logFile, 'x'.repeat(100));
  await chmod(logFile, 0o644);
  const logger = createFileLogger({ file: logFile, clock, maxBytes: 100 });

  logger.info('started');

  expect(await modeOf(`${logFile}.1`)).toBe(0o600);
  expect(await modeOf(logFile)).toBe(0o600);
});

// Security L4, A57: format characters (bidi overrides and isolates,
// zero-width), line and paragraph separators would reorder or split the line
// in a terminal or the journal.
test.each([
  ['a bidi override', '‮'],
  ['a bidi isolate', '⁦'],
  ['a pop directional isolate', '⁩'],
  ['a zero-width space', '​'],
  ['a byte order mark', '﻿'],
  ['a line separator', ' '],
  ['a paragraph separator', ' '],
])('%s in a message is escaped', async (_name, character) => {
  const logger = createFileLogger({ file: logFile, clock });

  logger.warn(`before${character}after`);

  const [line = ''] = await logLines();
  expect(line).not.toContain(character);
  expect(line.startsWith('2026-11-19T08:00:00.000Z warn before')).toBe(true);
  expect(line).toContain('after');
});
