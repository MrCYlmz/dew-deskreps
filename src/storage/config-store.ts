import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import type { z } from 'zod';

import {
  ConfigSchema,
  DEFAULT_CONFIG,
  RETIRED_CONFIG_KEYS,
  type Config,
} from '../config.js';
import {
  ConfigInvalidError,
  LoadRefusedError,
  StorageError,
} from './errors.js';
import {
  PRIVATE_DIRECTORY_MODE,
  PRIVATE_FILE_MODE,
  claimPrivate,
  statIfPresent,
  writeFileAtomic,
} from './files.js';
import { issuePath, plainIssueMessage } from '../domain/issues.js';

const CONFIG_FILE = 'config.json';

// SPEC §3.5 config file. Writes nothing and creates no folder: the caller
// writes the defaults when the startup order allows (A47).
export async function loadConfig(
  configDir: string,
  retiredKeys: readonly string[] = RETIRED_CONFIG_KEYS,
): Promise<{ config: Config; missing: boolean }> {
  const configPath = join(configDir, CONFIG_FILE);
  let text: string | undefined;
  try {
    text = await readOwnConfig(configDir, configPath);
  } catch (error) {
    if (error instanceof Error && 'code' in error) {
      throw new LoadRefusedError(
        `cannot read ${configPath}: ${error.message}`,
        { cause: error },
      );
    }
    throw error;
  }
  if (text === undefined) {
    return { config: structuredClone(DEFAULT_CONFIG), missing: true };
  }

  let stored: unknown;
  try {
    stored = JSON.parse(text);
  } catch {
    // The parser's message quotes the file's content (A57).
    throw new LoadRefusedError(
      `${CONFIG_FILE}: the file is not valid JSON; fix or remove ${configPath}`,
    );
  }

  const current = retiredKeys.reduce(
    (config, key) => withoutKey(config, key.split('.')),
    stored,
  );
  // A missing field takes its default, so a newer DeskReps reads an older file.
  const result = ConfigSchema.safeParse(withDefaults(current, DEFAULT_CONFIG), {
    error: plainIssueMessage,
  });
  if (!result.success) {
    throw new LoadRefusedError(describeIssue(result.error));
  }
  return { config: result.data, missing: false };
}

async function readOwnConfig(
  configDir: string,
  configPath: string,
): Promise<string | undefined> {
  const dirStats = await statIfPresent(configDir);
  if (dirStats === undefined) return undefined;
  await claimPrivate(configDir, dirStats, PRIVATE_DIRECTORY_MODE);
  const fileStats = await statIfPresent(configPath);
  if (fileStats === undefined) return undefined;
  await claimPrivate(configPath, fileStats, PRIVATE_FILE_MODE);
  return readFile(configPath, 'utf8');
}

// The whole config, nothing filled in (§3.2, PUT /api/config).
export async function saveConfig(
  configDir: string,
  config: unknown,
): Promise<void> {
  const result = ConfigSchema.safeParse(config, { error: plainIssueMessage });
  if (!result.success) {
    throw new ConfigInvalidError(describeIssue(result.error));
  }
  const configPath = join(configDir, CONFIG_FILE);
  try {
    await mkdir(configDir, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
    await claimPrivate(
      configDir,
      await stat(configDir),
      PRIVATE_DIRECTORY_MODE,
    );
    // Indented: the user may edit the file by hand.
    await writeFileAtomic(
      configPath,
      `${JSON.stringify(result.data, null, 2)}\n`,
    );
  } catch (error) {
    if (error instanceof LoadRefusedError) throw error;
    throw new StorageError(
      'storage_error',
      `writing ${configPath} failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      { cause: error },
    );
  }
}

// A15, A57: names the first invalid field, never its value.
function describeIssue(error: z.ZodError): string {
  const [issue] = error.issues;
  if (issue === undefined) return `${CONFIG_FILE}: the file is invalid`;
  const path = issuePath(issue);
  return `${CONFIG_FILE}: ${path === '' ? 'the file' : path} ${issue.message}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// A44: a retired key is dropped on load, so an upgrade never refuses the
// start.
function withoutKey(value: unknown, path: string[]): unknown {
  const [key, ...rest] = path;
  if (
    key === undefined ||
    !isPlainObject(value) ||
    !Object.hasOwn(value, key)
  ) {
    return value;
  }
  if (rest.length === 0) {
    return Object.fromEntries(
      Object.entries(value).filter(([name]) => name !== key),
    );
  }
  return { ...value, [key]: withoutKey(value[key], rest) };
}

// Fills every field missing from the stored object, at any depth; a field of
// the wrong type is kept for the schema to refuse.
function withDefaults(stored: unknown, defaults: unknown): unknown {
  if (!isPlainObject(stored) || !isPlainObject(defaults)) return stored;
  const filled = { ...stored };
  for (const [key, value] of Object.entries(defaults)) {
    filled[key] = Object.hasOwn(stored, key)
      ? withDefaults(stored[key], value)
      : structuredClone(value);
  }
  return filled;
}
