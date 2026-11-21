import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

import { LOG_FILES, LOG_ROTATE_BYTES } from '../config.js';
import { escapeControlCharacters } from '../domain/issues.js';
import type { Clock, Logger } from '../domain/ports.js';
import {
  PRIVATE_DIRECTORY_MODE,
  PRIVATE_FILE_MODE,
  isErrorCode,
} from '../storage/files.js';

export interface FileLoggerOptions {
  file: string;
  clock: Clock;
  maxBytes?: number;
}

type Level = 'info' | 'warn' | 'error';

// SPEC §2 logs: `<UTC ISO time> <level> <message>`, rotated to `<file>.1`
// and `<file>.2`. Synchronous, so a line logged just before the process
// exits is on disk.
export function createFileLogger({
  file,
  clock,
  maxBytes = LOG_ROTATE_BYTES,
}: FileLoggerOptions): Logger {
  function write(level: Level, message: string): void {
    // A57: one event stays one line, whatever the message holds.
    const line = `${clock.now().toISOString()} ${level} ${escapeControlCharacters(message)}\n`;
    try {
      mkdirSync(dirname(file), {
        recursive: true,
        mode: PRIVATE_DIRECTORY_MODE,
      });
      if (sizeOf(file) >= maxBytes) rotate(file);
      appendFileSync(file, line, { mode: PRIVATE_FILE_MODE });
    } catch {
      // The log is best effort: a full disk must not stop the daemon, and
      // startup failures reach the journal through stderr anyway (A30).
    }
  }

  return {
    info: (message) => {
      write('info', message);
    },
    warn: (message) => {
      write('warn', message);
    },
    error: (message) => {
      write('error', message);
    },
  };
}

function sizeOf(file: string): number {
  try {
    return statSync(file).size;
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) return 0;
    throw error;
  }
}

// The oldest file is overwritten, so at most LOG_FILES remain.
function rotate(file: string): void {
  for (let generation = LOG_FILES - 1; generation >= 1; generation--) {
    const from = generation === 1 ? file : `${file}.${String(generation - 1)}`;
    try {
      renameSync(from, `${file}.${String(generation)}`);
    } catch (error) {
      if (!isErrorCode(error, 'ENOENT')) throw error;
    }
  }
}
