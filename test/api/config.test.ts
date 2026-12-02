import { afterEach, describe, expect, test } from 'vitest';

import { ConfigResponseSchema } from '../../src/api/contract.js';
import { DEFAULT_CONFIG, type Config } from '../../src/config.js';
import {
  openTestApp,
  testConfig,
  type TestApp,
  type TestAppOptions,
} from '../helpers/app.js';

// AC 18: GET /api/config answers the Config (SPEC §7). GH-51 AC 3: built
// from the constants in src/config.ts, in the same shape as before.

let harness: TestApp | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function open(options: TestAppOptions = {}): Promise<TestApp> {
  harness = await openTestApp(options);
  return harness;
}

describe('GET /api/config', () => {
  test('answers the config built from the constants in the contract’s Config shape', async () => {
    const app = await open({ config: DEFAULT_CONFIG });

    const response = await app.send('/api/config');

    expect(response.status).toBe(200);
    expect(ConfigResponseSchema.parse(await response.json())).toEqual(
      DEFAULT_CONFIG,
    );
  });

  test('answers the daemon’s config', async () => {
    const config: Config = {
      ...testConfig,
      intervalMinutes: 45,
      skipReasons: ['meeting', 'lunch'],
      sound: {
        enabled: false,
        file: '/home/user/sounds/ding.oga',
        volume: 0.3,
      },
    };
    const app = await open({ config });

    const response = await app.send('/api/config');

    expect(response.status).toBe(200);
    expect(ConfigResponseSchema.parse(await response.json())).toEqual(config);
  });

  test('answers the config as it is now', async () => {
    const app = await open();
    const changed = { ...testConfig, snoozeMinutes: 25 };
    app.setConfig(changed);

    const response = await app.send('/api/config');

    expect(ConfigResponseSchema.parse(await response.json())).toEqual(changed);
  });
});
