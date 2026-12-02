import { expect, test } from 'vitest';

import { ConfigSchema, DEFAULT_CONFIG } from '../src/config.js';

// GH-51 AC 2, SPEC §3.2: there is no config file; the config is built from
// the constants in src/config.ts and must pass the Config schema. Startup does
// not check it, so this test does.

test('the config built from the constants passes the Config schema', () => {
  const result = ConfigSchema.safeParse(DEFAULT_CONFIG);

  expect(result.error?.issues).toBeUndefined();
});

test('the config built from the constants holds the defaults of SPEC §3.2, mic check on', () => {
  expect(DEFAULT_CONFIG).toEqual({
    intervalMinutes: 60,
    snoozeMinutes: 10,
    nagRepeatMinutes: 5,
    maxNags: 3,
    skipReasons: ['tired', 'busy', 'injury', 'meeting'],
    sound: { enabled: true, volume: 0.8 },
    meetings: {
      resumeDelayMinutes: 2,
      mic: {
        enabled: true,
        pollSeconds: 30,
        releaseMinutes: 2,
        stuckWarningMinutes: 180,
        processNames: ['chrome', 'chromium', 'firefox', 'msedge'],
      },
    },
    port: 4777,
  });
});
