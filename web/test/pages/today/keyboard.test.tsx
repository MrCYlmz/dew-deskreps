import { cleanup, screen, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDaemon, type FakeDaemon } from '../../helpers/fakeApiClient';
import { manualLogButton } from '../../helpers/logForm';
import {
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from '../../helpers/renderToday';
import {
  MISSED_REMINDER_ID,
  OPEN_REMINDER_ID,
  configWith,
  isoFromLocalTime,
  localMoment,
  missedReminderWith,
  reminderWith,
  stateWith,
} from '../../helpers/state';

function pendingWithMissed(): FakeDaemon {
  return fakeDaemon({
    state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
    missed: [missedReminderWith({})],
  });
}

function button(name: string): HTMLElement {
  return screen.getByRole('button', { name });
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
});

describe('Today view by keyboard (AC 20)', () => {
  it('reaches every control with Tab in page order', async () => {
    const user = userEvent.setup();
    await renderToday(pendingWithMissed());

    // GH-6: the views navigation comes first on every view (UI draft §2),
    // with Stats third since GH-11; GH-23 adds Log other… and the log place (GH-23 UI draft §5).
    const expected = [
      screen.getByRole('link', { name: 'Today' }),
      screen.getByRole('link', { name: 'Exercises' }),
      screen.getByRole('link', { name: 'Stats' }),
      button('Done'),
      button('Snooze 10 min'),
      button('Skip'),
      button('Log other…'),
      manualLogButton(),
      button('Pause 15 min'),
      button('Pause 30 min'),
      button('Pause 60 min'),
      screen.getByRole('spinbutton', { name: 'Minutes' }),
      button('Pause for minutes'),
      screen.getByLabelText('Until'),
      button('Pause until time'),
      button('Done, 10:32 reminder'),
      button('Skip, 10:32 reminder'),
      button('Log other…, 10:32 reminder'),
    ];
    for (const control of expected) {
      await user.tab();
      expect(control).toHaveFocus();
    }
  });

  it('puts Resume first in the pause controls while paused', async () => {
    const user = userEvent.setup();
    await renderToday(
      fakeDaemon({
        state: stateWith({
          nextDueAt: null,
          pause: { until: isoFromLocalTime(12, 30) },
        }),
      }),
    );

    // After the three navigation links (GH-6 UI draft §2, GH-11 UI draft
    // §3.1) and the log place's Log, which sits above the pause control also
    // while paused (GH-23 UI draft §3.1).
    await user.tab();
    await user.tab();
    await user.tab();
    await user.tab();
    await user.tab();

    expect(button('Resume')).toHaveFocus();
  });

  it('sends Done with Enter and Snooze with Space', async () => {
    const user = userEvent.setup();
    const daemon = pendingWithMissed();
    await renderToday(daemon);

    button('Done').focus();
    await user.keyboard('{Enter}');
    button('Snooze 10 min').focus();
    await user.keyboard(' ');

    expect(daemon.api.done).toHaveBeenCalledWith(OPEN_REMINDER_ID);
    expect(daemon.api.snooze).toHaveBeenCalledWith(OPEN_REMINDER_ID);
  });

  it('moves focus to the first preset when Skip opens the picker, and a preset skips with Enter', async () => {
    const user = userEvent.setup();
    const daemon = pendingWithMissed();
    await renderToday(daemon);

    button('Skip').focus();
    await user.keyboard('{Enter}');

    const picker = screen.getByRole('group', { name: 'Why skip? (optional)' });
    expect(within(picker).getByRole('button', { name: 'tired' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(daemon.api.skip).toHaveBeenCalledWith(OPEN_REMINDER_ID, {
      reason: 'tired',
    });
  });

  it('moves focus to Other reason when there are no presets', async () => {
    const user = userEvent.setup();
    await renderToday(
      fakeDaemon({
        state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
        config: configWith({ skipReasons: [] }),
      }),
    );

    await user.click(button('Skip'));

    expect(screen.getByRole('textbox', { name: 'Other reason' })).toHaveFocus();
  });

  it('closes the picker with Escape and puts focus back on Skip', async () => {
    const user = userEvent.setup();
    const daemon = pendingWithMissed();
    await renderToday(daemon);

    await user.click(button('Skip'));
    await user.keyboard('{Escape}');

    expect(
      screen.queryByRole('group', { name: 'Why skip? (optional)' }),
    ).not.toBeInTheDocument();
    expect(button('Skip')).toHaveFocus();
    expect(daemon.api.skip).not.toHaveBeenCalled();
  });

  it('puts focus back on the Skip that opened the picker after Cancel', async () => {
    const user = userEvent.setup();
    await renderToday(pendingWithMissed());

    await user.click(button('Skip, 10:32 reminder'));
    await user.click(button('Cancel'));

    expect(button('Skip, 10:32 reminder')).toHaveFocus();
  });

  it('resolves a missed reminder by keyboard', async () => {
    const user = userEvent.setup();
    const daemon = pendingWithMissed();
    await renderToday(daemon);

    button('Done, 10:32 reminder').focus();
    await user.keyboard('{Enter}');

    expect(daemon.api.done).toHaveBeenCalledWith(MISSED_REMINDER_ID);
  });
});
