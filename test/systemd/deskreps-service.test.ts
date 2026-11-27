import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { expect, test } from 'vitest';

// GH-17 AC 8: the user unit carries the hardening of AC 2 (SR-28), the clean
// stop of AC 5 and the restart policy of AC 6, and nothing SR-28 forbids.

const UNIT_FILE = resolve(
  import.meta.dirname,
  '../../assets/systemd/deskreps.service',
);
// SPEC §5 and A18: the daemon's child process timeout, the longest it waits
// for a child on stop (AC 5).
const DAEMON_CHILD_WAIT_SECONDS = 5;

interface Assignment {
  section: string;
  key: string;
  value: string;
}

// systemd.syntax(7): `#` and `;` start a comment line, a trailing backslash
// continues the line, and a key may be assigned more than once.
async function readUnit(): Promise<Assignment[]> {
  const text = await readFile(UNIT_FILE, 'utf8');
  const assignments: Assignment[] = [];
  let section = '';
  let pending = '';
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (pending === '' && (line.startsWith('#') || line.startsWith(';'))) {
      continue;
    }
    if (line.endsWith('\\')) {
      pending += `${line.slice(0, -1)} `;
      continue;
    }
    const logical = (pending + line).trim();
    pending = '';
    if (logical === '') continue;
    if (logical.startsWith('[') && logical.endsWith(']')) {
      section = logical.slice(1, -1);
      continue;
    }
    const equals = logical.indexOf('=');
    if (equals === -1) continue;
    assignments.push({
      section,
      key: logical.slice(0, equals).trim(),
      value: logical.slice(equals + 1).trim(),
    });
  }
  return assignments;
}

// The value systemd uses for a single-valued directive: the last assignment.
function serviceValue(unit: Assignment[], key: string): string | undefined {
  return unit.filter((a) => a.section === 'Service' && a.key === key).at(-1)
    ?.value;
}

function keysAnywhere(unit: Assignment[], key: string): Assignment[] {
  return unit.filter((a) => a.key === key);
}

const SECONDS_PER_UNIT: Record<string, number> = {
  '': 1,
  us: 1e-6,
  usec: 1e-6,
  ms: 1e-3,
  msec: 1e-3,
  s: 1,
  sec: 1,
  second: 1,
  seconds: 1,
  m: 60,
  min: 60,
  minute: 60,
  minutes: 60,
  h: 3600,
  hr: 3600,
  hour: 3600,
  hours: 3600,
};

// systemd.time(7) time span: a bare number is seconds; parts like `1min 30s`
// add up. A missing or unreadable span is NaN, which no bound accepts.
function timeSpanSeconds(span: string | undefined): number {
  if (span === undefined) return Number.NaN;
  const compact = span.replace(/\s+/g, '');
  if (!/^(\d+(\.\d+)?[a-z]*)+$/.test(compact)) return Number.NaN;
  let total = 0;
  for (const part of compact.split(/(?<=[a-z])(?=\d)/)) {
    const unit = part.replace(/^[\d.]+/, '');
    const factor = SECONDS_PER_UNIT[unit];
    if (factor === undefined) return Number.NaN;
    total += Number(part.slice(0, part.length - unit.length)) * factor;
  }
  return total;
}

test('the files the service creates are private: UMask=0077 (SR-28)', async () => {
  expect(serviceValue(await readUnit(), 'UMask')).toBe('0077');
});

test('the daemon cannot gain privileges: NoNewPrivileges=yes (SR-28)', async () => {
  expect(serviceValue(await readUnit(), 'NoNewPrivileges')).toBe('yes');
});

test('the system directories are read-only: ProtectSystem=strict (SR-28)', async () => {
  expect(serviceValue(await readUnit(), 'ProtectSystem')).toBe('strict');
});

test('the home folder is read-only: ProtectHome=read-only (SR-28)', async () => {
  expect(serviceValue(await readUnit(), 'ProtectHome')).toBe('read-only');
});

test('only the data, config and state directories of SPEC §2 and the runtime directory are writable (SR-28)', async () => {
  const unit = await readUnit();
  // An empty assignment clears the list; a `-` prefix only makes an entry optional.
  const writable: string[] = [];
  for (const { value } of unit.filter(
    (a) => a.section === 'Service' && a.key === 'ReadWritePaths',
  )) {
    if (value === '') writable.length = 0;
    else writable.push(...value.split(/\s+/).map((p) => p.replace(/^-/, '')));
  }
  expect(writable.toSorted()).toEqual(
    [
      '%h/.config/deskreps',
      '%h/.local/share/deskreps',
      '%h/.local/state/deskreps',
      '%t',
    ].toSorted(),
  );
});

test('V8 keeps its executable memory: no MemoryDenyWriteExecute (SR-28)', async () => {
  expect(keysAnywhere(await readUnit(), 'MemoryDenyWriteExecute')).toEqual([]);
});

test('no environment is set in the unit, so no secret can sit there (SR-28)', async () => {
  expect(keysAnywhere(await readUnit(), 'Environment')).toEqual([]);
});

test('stop sends SIGTERM to the daemon only, not to its children: KillMode=mixed (AC 5)', async () => {
  const unit = await readUnit();
  expect(serviceValue(unit, 'KillMode')).toBe('mixed');
  // SIGTERM is systemd's default stop signal; the unit must not replace it.
  expect(keysAnywhere(unit, 'KillSignal')).toEqual([]);
});

test('the stop timeout outlasts the daemon’s bounded child wait (AC 5)', async () => {
  const timeout = serviceValue(await readUnit(), 'TimeoutStopSec');
  expect(timeSpanSeconds(timeout)).toBeGreaterThan(DAEMON_CHILD_WAIT_SECONDS);
});

test('a failed daemon is restarted: Restart=on-failure (AC 6)', async () => {
  expect(serviceValue(await readUnit(), 'Restart')).toBe('on-failure');
});

test('a restart waits a delay first: RestartSec is set and above zero (AC 6)', async () => {
  const delay = serviceValue(await readUnit(), 'RestartSec');
  expect(timeSpanSeconds(delay)).toBeGreaterThan(0);
});

test('systemd’s default start limit stops a daemon that keeps failing: no start limit is overridden (AC 6)', async () => {
  const unit = await readUnit();
  const overrides = [
    'StartLimitIntervalSec',
    'StartLimitInterval',
    'StartLimitBurst',
  ].flatMap((key) => keysAnywhere(unit, key));
  expect(overrides).toEqual([]);
});
