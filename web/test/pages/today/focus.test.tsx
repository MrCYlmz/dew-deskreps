import { act, cleanup, screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Reminder, StateResponse } from '../../../../src/api/contract';
import {
  daemonError,
  daemonUnreachable,
  deferred,
  fakeDaemon,
  type FakeDaemon,
} from '../../helpers/fakeApiClient';
import {
  byWholeText,
  missedSection,
  pauseSection,
} from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from '../../helpers/renderToday';
import {
  OTHER_MISSED_REMINDER_ID,
  isoFromLocalTime,
  localMoment,
  missedReminderWith,
  reminderWith,
  stateWith,
} from '../../helpers/state';

// Focus moves after a successful action and when the card changes under the
// user (UI draft §4).

const pushUpsAt1032 = missedReminderWith({});
const noSuggestionAt0905 = missedReminderWith({
  id: OTHER_MISSED_REMINDER_ID,
  scheduledFor: isoFromLocalTime(9, 5),
  fireTime: isoFromLocalTime(9, 5),
  firedAt: isoFromLocalTime(9, 5),
  missedAt: isoFromLocalTime(9, 20),
  suggestion: undefined,
});

const pending = stateWith({ openReminder: reminderWith({}), nextDueAt: null });
const nextAt1105 = stateWith({ nextDueAt: isoFromLocalTime(11, 5) });
const pausedUntil1230 = stateWith({
  nextDueAt: null,
  pause: { until: isoFromLocalTime(12, 30) },
});
const snoozedUntil1015 = stateWith({
  openReminder: reminderWith({
    status: 'snoozed',
    snoozedUntil: isoFromLocalTime(10, 15),
    snoozeCount: 1,
  }),
  nextDueAt: null,
});

function button(name: string): HTMLElement {
  return screen.getByRole('button', { name });
}

function skipPicker(): HTMLElement {
  return screen.getByRole('group', { name: 'Why skip? (optional)' });
}

function focusedText(): string {
  return (document.activeElement?.textContent ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

// The daemon's data changes as the write lands, and it then sends the new
// state, as it does after every change (SPEC §7).
async function actionChangesState(
  daemon: FakeDaemon,
  next: StateResponse,
  action: () => Promise<void>,
): Promise<void> {
  daemon.changeOnWrite(() => {
    daemon.state = next;
  });
  await action();
  await daemon.sendState(next);
}

async function actionChangesMissed(
  daemon: FakeDaemon,
  missed: Reminder[],
  action: () => Promise<void>,
): Promise<void> {
  daemon.changeOnWrite(() => {
    daemon.missed = missed;
  });
  await action();
  await daemon.sendChanged('reminders');
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(localMoment(10, 5));
  installFaviconLink();
});

afterEach(() => {
  cleanup();
  removeFaviconLinks();
  vi.useRealTimers();
});

describe('Focus after a card action (AC 20, UI draft §4)', () => {
  it('moves focus to the next reminder heading after Done', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    await renderToday(daemon);

    await actionChangesState(daemon, nextAt1105, () =>
      user.click(button('Done')),
    );

    await waitFor(() => {
      expect(
        screen.getByRole('heading', {
          level: 2,
          name: 'Next reminder at 11:05',
        }),
      ).toHaveFocus();
    });
  });

  it('moves focus to the pause status after Done while paused', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({
      state: stateWith({
        openReminder: reminderWith({}),
        nextDueAt: null,
        pause: { until: isoFromLocalTime(12, 30) },
      }),
    });
    await renderToday(daemon);

    await actionChangesState(daemon, pausedUntil1230, () =>
      user.click(button('Done')),
    );

    await waitFor(() => {
      expect(focusedText()).toBe('Paused until 12:30');
    });
  });

  it('moves focus to the next reminder heading after a preset Skip', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    await renderToday(daemon);

    await user.click(button('Skip'));
    await actionChangesState(daemon, nextAt1105, () =>
      user.click(within(skipPicker()).getByRole('button', { name: 'tired' })),
    );

    await waitFor(() => {
      expect(
        screen.getByRole('heading', {
          level: 2,
          name: 'Next reminder at 11:05',
        }),
      ).toHaveFocus();
    });
  });

  it('moves focus to the snoozed heading after Snooze', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    await renderToday(daemon);

    await actionChangesState(daemon, snoozedUntil1015, () =>
      user.click(button('Snooze 10 min')),
    );

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { level: 2, name: 'Snoozed until 10:15' }),
      ).toHaveFocus();
    });
  });

  it('keeps focus on the pressed button when the action fails', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    daemon.api.done.mockRejectedValue(
      daemonError('reminder_not_open', 'The reminder is skipped'),
    );
    await renderToday(daemon);

    await user.click(button('Done'));

    expect(
      await screen.findByText('Couldn’t log it. The reminder is skipped.'),
    ).toBeInTheDocument();
    expect(button('Done')).toHaveFocus();
  });
});

// The picker closes when a skip fails, so focus goes to the Skip button that
// opened it, next to the error (decisions.md, fix round 1).
describe('Focus after a failed skip (AC 20, UI draft §4)', () => {
  const storageError = () =>
    daemonError('storage_error', 'The data file could not be written');
  const skipErrorText = 'Couldn’t skip. The data file could not be written.';

  it('moves focus to the card’s Skip button after a failed preset Skip', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    daemon.api.skip.mockRejectedValue(storageError());
    await renderToday(daemon);

    await user.click(button('Skip'));
    await user.click(
      within(skipPicker()).getByRole('button', { name: 'tired' }),
    );

    expect(await screen.findByText(skipErrorText)).toBeInTheDocument();
    await waitFor(() => {
      expect(button('Skip')).toHaveFocus();
    });
  });

  it('moves focus to the card’s Skip button after a failed free-text Skip', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    daemon.api.skip.mockRejectedValue(storageError());
    await renderToday(daemon);

    await user.click(button('Skip'));
    await user.type(
      within(skipPicker()).getByRole('textbox', { name: 'Other reason' }),
      'lunch',
    );
    await user.click(
      within(skipPicker()).getByRole('button', { name: 'Skip' }),
    );

    expect(await screen.findByText(skipErrorText)).toBeInTheDocument();
    await waitFor(() => {
      expect(button('Skip')).toHaveFocus();
    });
  });

  it('moves focus to the missed item’s Skip button after a failed preset Skip', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ missed: [pushUpsAt1032, noSuggestionAt0905] });
    daemon.api.skip.mockRejectedValue(storageError());
    await renderToday(daemon);

    await user.click(button('Skip, 10:32 reminder'));
    await user.click(
      within(skipPicker()).getByRole('button', { name: 'busy' }),
    );

    expect(await screen.findByText(skipErrorText)).toBeInTheDocument();
    await waitFor(() => {
      expect(button('Skip, 10:32 reminder')).toHaveFocus();
    });
  });

  it('moves focus to the missed item’s Skip button after a failed free-text Skip', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ missed: [pushUpsAt1032, noSuggestionAt0905] });
    daemon.api.skip.mockRejectedValue(storageError());
    await renderToday(daemon);

    await user.click(button('Skip, 10:32 reminder'));
    await user.type(
      within(skipPicker()).getByRole('textbox', { name: 'Other reason' }),
      'lunch',
    );
    await user.click(
      within(skipPicker()).getByRole('button', { name: 'Skip' }),
    );

    expect(await screen.findByText(skipErrorText)).toBeInTheDocument();
    await waitFor(() => {
      expect(button('Skip, 10:32 reminder')).toHaveFocus();
    });
  });
});

describe('Focus when the card changes elsewhere (AC 20, UI draft §4)', () => {
  it('moves focus to the card place heading when the card goes while focus is in the Skip picker', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    await renderToday(daemon);

    await user.click(button('Skip'));
    expect(
      within(skipPicker()).getByRole('button', { name: 'tired' }),
    ).toHaveFocus();
    await daemon.sendState(nextAt1105);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', {
          level: 2,
          name: 'Next reminder at 11:05',
        }),
      ).toHaveFocus();
    });
  });

  it('moves focus to the card heading when the card turns snoozed while focus is on its buttons', async () => {
    const daemon = fakeDaemon({ state: pending });
    await renderToday(daemon);

    button('Done').focus();
    await daemon.sendState(snoozedUntil1015);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { level: 2, name: 'Snoozed until 10:15' }),
      ).toHaveFocus();
    });
  });

  it('takes no focus for a new reminder while nothing is focused', async () => {
    const daemon = fakeDaemon({ state: stateWith({}) });
    await renderToday(daemon);
    expect(document.activeElement).toBe(document.body);

    await daemon.sendState(pending);

    expect(
      screen.getByRole('heading', { level: 2, name: 'Time to move' }),
    ).toBeInTheDocument();
    expect(document.activeElement).toBe(document.body);
  });

  it('leaves focus in the pause control for a new reminder', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: stateWith({}) });
    await renderToday(daemon);

    await user.type(
      within(pauseSection()).getByRole('spinbutton', { name: 'Minutes' }),
      '4',
    );
    await daemon.sendState(pending);

    expect(
      screen.getByRole('heading', { level: 2, name: 'Time to move' }),
    ).toBeInTheDocument();
    expect(
      within(pauseSection()).getByRole('spinbutton', { name: 'Minutes' }),
    ).toHaveFocus();
  });
});

describe('Focus after a missed reminder is resolved (AC 20, UI draft §4)', () => {
  it('moves focus to the next item’s first button', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ missed: [pushUpsAt1032, noSuggestionAt0905] });
    await renderToday(daemon);

    await actionChangesMissed(daemon, [noSuggestionAt0905], () =>
      user.click(button('Done, 10:32 reminder')),
    );

    await waitFor(() => {
      expect(button('Skip, 09:05 reminder')).toHaveFocus();
    });
  });

  it('moves focus to the previous item’s first button when the last item goes', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ missed: [pushUpsAt1032, noSuggestionAt0905] });
    await renderToday(daemon);

    await user.click(button('Skip, 09:05 reminder'));
    await actionChangesMissed(daemon, [pushUpsAt1032], () =>
      user.click(within(skipPicker()).getByRole('button', { name: 'busy' })),
    );

    await waitFor(() => {
      expect(button('Done, 10:32 reminder')).toHaveFocus();
    });
  });

  it('moves focus to the Missed today heading when the only item goes', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ missed: [pushUpsAt1032] });
    await renderToday(daemon);

    await actionChangesMissed(daemon, [], () =>
      user.click(button('Done, 10:32 reminder')),
    );

    await waitFor(() => {
      expect(
        within(missedSection()).getByRole('heading', {
          level: 2,
          name: 'Missed today',
        }),
      ).toHaveFocus();
    });
  });

  it('keeps focus on the pressed button when the action fails', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ missed: [pushUpsAt1032] });
    daemon.api.done.mockRejectedValue(daemonUnreachable());
    await renderToday(daemon);

    await user.click(button('Done, 10:32 reminder'));

    expect(
      await screen.findByText(
        'Couldn’t log it. Can’t reach the daemon. Check that DeskReps is running, then try again.',
      ),
    ).toBeInTheDocument();
    expect(button('Done, 10:32 reminder')).toHaveFocus();
  });
});

describe('Focus after a pause action (AC 20, UI draft §4)', () => {
  it('moves focus to the pause status after the user’s own pause', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: stateWith({}) });
    await renderToday(daemon);

    await actionChangesState(daemon, pausedUntil1230, () =>
      user.click(button('Pause 15 min')),
    );

    await waitFor(() => {
      expect(focusedText()).toBe('Paused until 12:30');
    });
  });

  it('moves focus to the new pause status after the user changes the pause', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pausedUntil1230 });
    await renderToday(daemon);

    await user.type(
      within(pauseSection()).getByRole('spinbutton', { name: 'Minutes' }),
      '200',
    );
    const pausedUntil1325 = stateWith({
      nextDueAt: null,
      pause: { until: isoFromLocalTime(13, 25) },
    });
    daemon.api.pause.mockImplementation(() => {
      daemon.state = pausedUntil1325;
      return Promise.resolve({ pause: { until: isoFromLocalTime(13, 25) } });
    });
    await user.click(button('Pause for minutes'));
    await daemon.sendState(pausedUntil1325);

    await waitFor(() => {
      expect(focusedText()).toBe('Paused until 13:25');
    });
  });

  it('moves focus to the pause status after the user’s own pause leaves the end as it was', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pausedUntil1230 });
    await renderToday(daemon);

    await user.type(within(pauseSection()).getByLabelText('Until'), '12:30');
    await actionChangesState(daemon, pausedUntil1230, () =>
      user.click(button('Pause until time')),
    );

    await waitFor(() => {
      expect(focusedText()).toBe('Paused until 12:30');
    });
  });

  it('takes no focus for another client’s pause change after the user’s own pause left the end as it was', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pausedUntil1230 });
    await renderToday(daemon);

    await user.type(within(pauseSection()).getByLabelText('Until'), '12:30');
    await actionChangesState(daemon, pausedUntil1230, () =>
      user.click(button('Pause until time')),
    );
    await waitFor(() => {
      expect(daemon.api.getState).toHaveBeenCalledTimes(2);
    });
    const minutes = within(pauseSection()).getByRole('spinbutton', {
      name: 'Minutes',
    });
    await user.type(minutes, '4');
    await daemon.sendState(
      stateWith({ nextDueAt: null, pause: { until: isoFromLocalTime(13, 0) } }),
    );

    expect(
      within(pauseSection()).getByText(byWholeText('Paused until 13:00')),
    ).toBeInTheDocument();
    expect(minutes).toHaveFocus();
  });

  it('takes no focus for a later pause change from another client after the user’s own pause whose state refetch failed', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({
      state: stateWith({}),
      missed: [pushUpsAt1032],
    });
    await renderToday(daemon);
    await daemon.closeStream();
    daemon.api.getState.mockRejectedValueOnce(daemonUnreachable());

    await user.click(button('Pause 15 min'));
    await waitFor(() => {
      expect(daemon.api.getState).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(button('Pause 15 min')).not.toHaveAttribute(
        'aria-disabled',
        'true',
      );
    });

    // The own pause has long ended when another client pauses; the view
    // sees it in the state refetched after a Done on the missed list.
    vi.setSystemTime(localMoment(11, 0));
    const refetchedState = deferred<StateResponse>();
    daemon.api.getState.mockReturnValueOnce(refetchedState.promise);
    daemon.changeOnWrite(() => {
      daemon.missed = [];
    });
    await user.click(button('Done, 10:32 reminder'));
    expect(
      await within(missedSection()).findByText('No missed reminders today.'),
    ).toBeInTheDocument();
    const minutes = within(pauseSection()).getByRole('spinbutton', {
      name: 'Minutes',
    });
    await user.click(minutes);
    await act(async () => {
      refetchedState.resolve(pausedUntil1230);
      await refetchedState.promise;
    });

    expect(
      within(pauseSection()).getByText(byWholeText('Paused until 12:30')),
    ).toBeInTheDocument();
    expect(minutes).toHaveFocus();
  });

  it('moves focus to the Pause reminders heading after Resume', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pausedUntil1230 });
    await renderToday(daemon);

    await actionChangesState(daemon, nextAt1105, () =>
      user.click(button('Resume')),
    );

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { level: 2, name: 'Pause reminders' }),
      ).toHaveFocus();
    });
  });

  it('keeps focus on the pressed button when the pause fails', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: stateWith({}) });
    daemon.api.pause.mockRejectedValue(daemonUnreachable());
    await renderToday(daemon);

    await user.click(button('Pause 30 min'));

    expect(
      await screen.findByText(
        'Couldn’t pause. Can’t reach the daemon. Check that DeskReps is running, then try again.',
      ),
    ).toBeInTheDocument();
    expect(button('Pause 30 min')).toHaveFocus();
  });
});
