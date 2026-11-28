import { z } from 'zod';

import { plainText } from './domain/types.js';

// SPEC §3.2. Every default is a named constant here.
export const DEFAULT_INTERVAL_MINUTES = 60;
export const DEFAULT_SNOOZE_MINUTES = 10;
export const DEFAULT_NAG_REPEAT_MINUTES = 5;
export const DEFAULT_MAX_NAGS = 3;
export const DEFAULT_SKIP_REASONS = ['tired', 'busy', 'injury', 'meeting'];
export const DEFAULT_SOUND_ENABLED = true;
export const DEFAULT_SOUND_VOLUME = 0.8;
export const DEFAULT_MEETING_RESUME_DELAY_MINUTES = 2;
export const DEFAULT_MIC_ENABLED = true;
export const DEFAULT_MIC_POLL_SECONDS = 30;
export const DEFAULT_MIC_RELEASE_MINUTES = 2;
export const DEFAULT_MIC_STUCK_WARNING_MINUTES = 180;
export const DEFAULT_MIC_PROCESS_NAMES = [
  'chrome',
  'chromium',
  'firefox',
  'msedge',
];
export const DEFAULT_PORT = 4777;

// Fixed values of SPEC §3.3, not settings.
export const SCHEDULER_TICK_MS = 15_000;
export const NO_TAB_GRACE_MS = 60_000;
export const SSE_HEARTBEAT_MS = 25_000;
export const MAX_SSE_STREAMS = 8;
export const WAKE_GAP_MS = 60_000;
export const DAILY_BACKUPS = 7;
export const SET_ASIDE_INVALID_FILES = 5;

// SPEC §5 degraded operation (A18): short-lived external programs are killed
// after this.
export const CHILD_TIMEOUT_MS = 5_000;
// Security L1 (GH-12): how long a program may outlive its timeout's SIGTERM
// before it gets SIGKILL.
export const CHILD_KILL_GRACE_MS = 2_000;
// AC 16: how long the stop waits for children after SIGINT before SIGKILL.
export const CHILD_STOP_WAIT_MS = 5_000;
// SR-8: the most output kept from a child; the tools print a few lines.
export const MAX_CHILD_OUTPUT_BYTES = 64 * 1024;
// SPEC §5: notify-send needs libnotify 0.8 or later for --print-id.
export const MIN_NOTIFY_SEND_VERSION = { major: 0, minor: 8 } as const;

// FR-4: the longest pause, by minutes or by `until`.
export const MAX_PAUSE_MINUTES = 1440;

// Fixed values of SPEC §2 logs and the clean stop (decision Q4).
export const LOG_ROTATE_BYTES = 1024 * 1024;
export const LOG_FILES = 3;
export const STOP_WRITE_WAIT_MS = 5_000;

// Dot paths of keys a later version removed or renamed: dropped on load so an
// upgrade never refuses the start (A44).
export const RETIRED_CONFIG_KEYS: readonly string[] = ['streakMinReminders'];

function boundedInteger(min: number, max: number) {
  const range = `must be between ${String(min)} and ${String(max)}`;
  return z
    .number()
    .int({ error: 'must be a whole number' })
    .min(min, { error: range })
    .max(max, { error: range });
}

const SoundFileSchema = plainText(1, 4096).regex(/^\/.*\.(oga|ogg|wav)$/, {
  error: 'must be an absolute path ending in .oga, .ogg or .wav',
});

export const MeetingConfigSchema = z.strictObject({
  resumeDelayMinutes: boundedInteger(0, 30),
  mic: z.strictObject({
    enabled: z.boolean(),
    pollSeconds: boundedInteger(5, 300),
    releaseMinutes: boundedInteger(0, 30),
    stuckWarningMinutes: boundedInteger(30, 1440),
    processNames: z.array(plainText(1, 64)).min(1).max(20),
  }),
});
export type MeetingConfig = z.infer<typeof MeetingConfigSchema>;

// The whole config, nothing filled in: what a save must provide (§7).
export const ConfigSchema = z.strictObject({
  intervalMinutes: boundedInteger(5, 480),
  snoozeMinutes: boundedInteger(1, 120),
  nagRepeatMinutes: boundedInteger(1, 60),
  maxNags: boundedInteger(0, 10),
  skipReasons: z.array(plainText(1, 40)).max(10),
  sound: z.strictObject({
    enabled: z.boolean(),
    file: SoundFileSchema.optional(),
    nagFile: SoundFileSchema.optional(),
    volume: z
      .number()
      .min(0, { error: 'must be between 0 and 1' })
      .max(1, { error: 'must be between 0 and 1' }),
  }),
  meetings: MeetingConfigSchema,
  port: boundedInteger(1024, 65535),
});
export type Config = z.infer<typeof ConfigSchema>;

export const DEFAULT_CONFIG: Config = {
  intervalMinutes: DEFAULT_INTERVAL_MINUTES,
  snoozeMinutes: DEFAULT_SNOOZE_MINUTES,
  nagRepeatMinutes: DEFAULT_NAG_REPEAT_MINUTES,
  maxNags: DEFAULT_MAX_NAGS,
  skipReasons: DEFAULT_SKIP_REASONS,
  sound: { enabled: DEFAULT_SOUND_ENABLED, volume: DEFAULT_SOUND_VOLUME },
  meetings: {
    resumeDelayMinutes: DEFAULT_MEETING_RESUME_DELAY_MINUTES,
    mic: {
      enabled: DEFAULT_MIC_ENABLED,
      pollSeconds: DEFAULT_MIC_POLL_SECONDS,
      releaseMinutes: DEFAULT_MIC_RELEASE_MINUTES,
      stuckWarningMinutes: DEFAULT_MIC_STUCK_WARNING_MINUTES,
      processNames: DEFAULT_MIC_PROCESS_NAMES,
    },
  },
  port: DEFAULT_PORT,
};
