import { randomUUID } from 'node:crypto';
import {
  chmod,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type {
  DataFile,
  Exercise,
  LogEntry,
  Reminder,
} from '../../src/domain/types.js';

// Every storage test runs in its own folder, never the user's data directory.
export function makeTempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'deskreps-storage-'));
}

// A test that made a folder read-only gives the owner write access back first,
// or the folder cannot be removed.
export async function removeTempDir(dir: string): Promise<void> {
  await chmod(dir, 0o700).catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
}

export async function modeOf(path: string): Promise<number> {
  return (await stat(path)).mode & 0o777;
}

export function exercise(overrides: Partial<Exercise> = {}): Exercise {
  return {
    id: randomUUID(),
    name: 'Push-ups',
    unit: 'reps',
    category: 'push',
    defaultTarget: 15,
    favorite: false,
    disabled: false,
    active: true,
    createdAt: '2026-11-01T08:00:00.000Z',
    ...overrides,
  };
}

export function entry(
  exerciseId: string,
  overrides: Partial<LogEntry> = {},
): LogEntry {
  return {
    id: randomUUID(),
    exerciseId,
    amount: 15,
    at: '2026-11-19T09:00:00.000Z',
    ...overrides,
  };
}

export function reminder(overrides: Partial<Reminder> = {}): Reminder {
  return {
    id: randomUUID(),
    scheduledFor: '2026-11-19T09:00:00.000Z',
    fireTime: '2026-11-19T09:00:00.000Z',
    status: 'pending',
    snoozeCount: 0,
    nagCount: 0,
    ...overrides,
  };
}

export function dataFile(contents: Partial<DataFile> = {}): DataFile {
  return {
    schemaVersion: 1,
    exercises: [],
    entries: [],
    reminders: [],
    ...contents,
  };
}

export async function writeDataFile(
  dataDir: string,
  contents: unknown,
): Promise<void> {
  await writeFile(join(dataDir, 'data.json'), JSON.stringify(contents), {
    mode: 0o600,
  });
}

export async function readDataFile(dataDir: string): Promise<unknown> {
  return JSON.parse(await readFile(join(dataDir, 'data.json'), 'utf8'));
}
