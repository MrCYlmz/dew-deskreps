// Preact's debug build reports children that share a key, which renders
// duplicate skipReasons (allowed by the contract) unreliably (review m3).
import 'preact/debug';
import { cleanup, screen, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDaemon } from '../../helpers/fakeApiClient';
import {
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from '../../helpers/renderToday';
import {
  configWith,
  localMoment,
  missedReminderWith,
  reminderWith,
  stateWith,
} from '../../helpers/state';

function duplicateKeyReports(errors: unknown[][]): unknown[][] {
  return errors.filter(([message]) =>
    String(message).includes('two or more children with the same key'),
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(localMoment(11, 0));
  installFaviconLink();
});

afterEach(() => {
  cleanup();
  removeFaviconLinks();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Skip picker with duplicate skipReasons (AC 8, review m3)', () => {
  it('renders a preset button for each entry without sharing keys, on the card and on a missed item', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const user = userEvent.setup();
    await renderToday(
      fakeDaemon({
        state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
        missed: [missedReminderWith({})],
        config: configWith({ skipReasons: ['tired', 'tired', 'busy'] }),
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Skip' }));
    const cardPicker = screen.getByRole('group', {
      name: 'Why skip? (optional)',
    });
    expect(
      within(cardPicker).getAllByRole('button', { name: 'tired' }),
    ).toHaveLength(2);
    await user.click(
      within(cardPicker).getByRole('button', { name: 'Cancel' }),
    );
    await user.click(
      screen.getByRole('button', { name: 'Skip, 10:32 reminder' }),
    );
    const itemPicker = screen.getByRole('group', {
      name: 'Why skip? (optional)',
    });
    expect(
      within(itemPicker).getAllByRole('button', { name: 'tired' }),
    ).toHaveLength(2);

    expect(duplicateKeyReports(consoleError.mock.calls)).toEqual([]);
  });
});
