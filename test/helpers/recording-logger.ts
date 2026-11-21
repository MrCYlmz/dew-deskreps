import type { Logger } from '../../src/domain/ports.js';

export type LogLevel = 'info' | 'warn' | 'error';

export interface LogLine {
  level: LogLevel;
  message: string;
}

// Stands in for the file logger, so a daemon test reads what was logged
// without a log file.
export class RecordingLogger implements Logger {
  readonly lines: LogLine[] = [];

  info(message: string): void {
    this.lines.push({ level: 'info', message });
  }

  warn(message: string): void {
    this.lines.push({ level: 'warn', message });
  }

  error(message: string): void {
    this.lines.push({ level: 'error', message });
  }

  messages(level: LogLevel): string[] {
    return this.lines
      .filter((line) => line.level === level)
      .map(({ message }) => message);
  }
}
