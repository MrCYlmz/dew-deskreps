import { cleanup, screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DoneResponse,
  Reminder,
  SkipResponse,
} from '../../../../src/api/contract';
import {
  daemonError,
  daemonUnreachable,
  deferred,
  fakeDaemon,
  type FakeDaemon,
} from '../../helpers/fakeApiClient';
import {
  announcer,
  findAlertWithText,
  isBusy,
  missedSection,
} from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from '../../helpers/renderToday';
import {
  DELETED_EXERCISE_ID,
  MISSED_REMINDER_ID,
  OTHER_MISSED_REMINDER_ID,
  PLANK_ID,
  TODAY,
  exerciseWith,
  isoFromLocalTime,
  localMoment,
  missedReminderWith,
  plank,
  pushUps,
  reminderWith,
  stateWith,
} from '../../helpers/state';

const pushUpsAt1032 = missedReminderWith({});
const noSuggestionAt0905 = missedReminderWith({
  id: OTHER_MISSED_REMINDER_ID,
  scheduledFor: isoFromLocalTime(9, 5),
  fireTime: isoFromLocalTime(9, 5),
  firedAt: isoFromLocalTime(9, 5),
  missedAt: isoFromLocalTime(9, 20),
  suggestion: undefined,
});

function withMissed(missed: Reminder[]): FakeDaemon {
  return fakeDaemon({ missed });
}

function missedItems(): HTMLElement[] {
  return within(missedSection()).getAllByRole('listitem');
}

function missedItem(index: number): HTMLElement {
  const item = missedItems()[index];
  if (!item) throw new Error(`no missed item ${String(index)}`);
  return item;
}

function skipPicker(container: HTMLElement): HTMLElement {
  return within(container).getByRole('group', { name: 'Why skip? (optional)' });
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

describe('Missed today list (AC 16)', () => {
  it('lists today’s missed reminders in the order the daemon sends them, with local time and suggestion', async () => {
    await renderToday(withMissed([pushUpsAt1032, noSuggestionAt0905]));

    expect(missedItems()).toHaveLength(2);
    expect(within(missedItem(0)).getByText('10:32')).toBeInTheDocument();
    expect(
      within(missedItem(0)).getByText('Push-ups: 15 reps'),
    ).toBeInTheDocument();
    expect(within(missedItem(1)).getByText('09:05')).toBeInTheDocument();
    expect(
      within(missedItem(1)).getByText('No exercise to suggest.'),
    ).toBeInTheDocument();
  });

  it('gives each item Done, Skip and Log other… named with its time, and never Snooze', async () => {
    await renderToday(withMissed([pushUpsAt1032]));

    const item = missedItem(0);
    expect(within(item).getAllByRole('button')).toEqual([
      within(item).getByRole('button', { name: 'Done, 10:32 reminder' }),
      within(item).getByRole('button', { name: 'Skip, 10:32 reminder' }),
      within(item).getByRole('button', { name: 'Log other…, 10:32 reminder' }),
    ]);
    expect(button('Done, 10:32 reminder')).toHaveTextContent(/^Done$/);
    expect(button('Skip, 10:32 reminder')).toHaveTextContent(/^Skip$/);
    expect(button('Log other…, 10:32 reminder')).toHaveTextContent(
      /^Log other…$/,
    );
    expect(
      within(missedSection()).queryByRole('button', { name: /Snooze/ }),
    ).not.toBeInTheDocument();
  });

  it.each([
    {
      case: 'no suggestion',
      reminder: noSuggestionAt0905,
      time: '09:05',
      exercises: [pushUps],
    },
    {
      case: 'a deleted exercise',
      reminder: missedReminderWith({
        suggestion: {
          exerciseId: DELETED_EXERCISE_ID,
          amount: 15,
          reason: 'r',
        },
      }),
      time: '10:32',
      exercises: [pushUps],
    },
    {
      case: 'an archived exercise',
      reminder: pushUpsAt1032,
      time: '10:32',
      exercises: [exerciseWith({ active: false })],
    },
  ])(
    'leaves Done out for an item with $case, and keeps Log other…',
    async ({ reminder, time, exercises }) => {
      await renderToday(fakeDaemon({ missed: [reminder], exercises }));

      const item = missedItem(0);
      expect(
        within(item).getByText('No exercise to suggest.'),
      ).toBeInTheDocument();
      expect(within(item).getAllByRole('button')).toEqual([
        within(item).getByRole('button', { name: `Skip, ${time} reminder` }),
        within(item).getByRole('button', {
          name: `Log other…, ${time} reminder`,
        }),
      ]);
    },
  );

  it('shows the suggestion of a disabled but active exercise, with Done', async () => {
    await renderToday(
      fakeDaemon({
        missed: [
          missedReminderWith({
            suggestion: { exerciseId: PLANK_ID, amount: 30, reason: 'r' },
          }),
        ],
        exercises: [{ ...plank, disabled: true }],
      }),
    );

    expect(screen.getByText('Plank: 30 seconds')).toBeInTheDocument();
    expect(button('Done, 10:32 reminder')).toBeInTheDocument();
  });

  it('shows the empty state when nothing was missed today', async () => {
    await renderToday(withMissed([]));

    expect(
      within(missedSection()).getByText('No missed reminders today.'),
    ).toBeInTheDocument();
    expect(within(missedSection()).queryAllByRole('listitem')).toEqual([]);
  });

  it('keeps the missed list apart from the open reminder', async () => {
    await renderToday(
      fakeDaemon({
        state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
        missed: [pushUpsAt1032],
      }),
    );

    expect(missedItems()).toHaveLength(1);
    expect(
      screen.getByRole('region', { name: 'Time to move' }),
    ).toBeInTheDocument();
  });
});

describe('Missed reminder actions (AC 16, 8)', () => {
  it('sends Done for that missed reminder', async () => {
    const user = userEvent.setup();
    const daemon = withMissed([pushUpsAt1032, noSuggestionAt0905]);
    await renderToday(daemon);

    await user.click(button('Done, 10:32 reminder'));

    expect(daemon.api.done).toHaveBeenCalledOnce();
    expect(daemon.api.done).toHaveBeenCalledWith(MISSED_REMINDER_ID);
  });

  it('asks why before skipping, inside the item, and skips that reminder with a preset', async () => {
    const user = userEvent.setup();
    const daemon = withMissed([pushUpsAt1032, noSuggestionAt0905]);
    await renderToday(daemon);

    await user.click(button('Skip, 09:05 reminder'));
    const item = missedItem(1);
    expect(daemon.api.skip).not.toHaveBeenCalled();
    await user.click(
      within(skipPicker(item)).getByRole('button', { name: 'meeting' }),
    );

    expect(daemon.api.skip).toHaveBeenCalledOnce();
    expect(daemon.api.skip).toHaveBeenCalledWith(OTHER_MISSED_REMINDER_ID, {
      reason: 'meeting',
    });
  });

  it('skips with the free text, or without a reason when it is left empty', async () => {
    const user = userEvent.setup();
    const daemon = withMissed([pushUpsAt1032]);
    await renderToday(daemon);

    await user.click(button('Skip, 10:32 reminder'));
    const picker = skipPicker(missedItem(0));
    expect(
      within(picker).getByRole('textbox', { name: 'Other reason' }),
    ).toHaveAttribute('maxlength', '100');
    await user.click(within(picker).getByRole('button', { name: 'Skip' }));

    expect(daemon.api.skip).toHaveBeenCalledOnce();
    const [reminderId, request] = daemon.api.skip.mock.calls[0] ?? [];
    expect(reminderId).toBe(MISSED_REMINDER_ID);
    expect(request?.reason).toBeUndefined();
  });

  it('marks the item’s buttons busy while Done is in flight, so a second click sends nothing', async () => {
    const user = userEvent.setup();
    const daemon = withMissed([pushUpsAt1032]);
    daemon.api.done.mockReturnValue(deferred<DoneResponse>().promise);
    await renderToday(daemon);

    await user.click(button('Done, 10:32 reminder'));
    await user.click(button('Done, 10:32 reminder'));
    await user.click(button('Skip, 10:32 reminder'));

    expect(button('Done, 10:32 reminder')).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(button('Skip, 10:32 reminder')).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(isBusy(missedItem(0))).toBe(true);
    expect(daemon.api.done).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole('group', { name: 'Why skip? (optional)' }),
    ).not.toBeInTheDocument();
  });

  it('drops an item another client resolved when the list refetches on changed: reminders', async () => {
    const daemon = withMissed([pushUpsAt1032, noSuggestionAt0905]);
    await renderToday(daemon);
    expect(missedItems()).toHaveLength(2);

    daemon.missed = [noSuggestionAt0905];
    await daemon.sendChanged('reminders');

    await waitFor(() => {
      expect(missedItems()).toHaveLength(1);
    });
    expect(
      screen.queryByRole('button', { name: 'Done, 10:32 reminder' }),
    ).not.toBeInTheDocument();
  });

  it('shows the empty state once the last missed reminder is resolved and the list refetches', async () => {
    const daemon = withMissed([pushUpsAt1032]);
    await renderToday(daemon);

    daemon.missed = [];
    await daemon.sendChanged('reminders');

    expect(
      await within(missedSection()).findByText('No missed reminders today.'),
    ).toBeInTheDocument();
  });

  it.each([
    {
      case: 'Done answers 409 reminder_not_open',
      act: 'Done, 10:32 reminder',
      error: () => daemonError('reminder_not_open', 'The reminder is done'),
      text: 'Couldn’t log it. The reminder is done.',
    },
    {
      case: 'Done answers 409 exercise_archived',
      act: 'Done, 10:32 reminder',
      error: () =>
        daemonError('exercise_archived', 'The suggested exercise is archived'),
      text: 'Couldn’t log it. The suggested exercise is archived.',
    },
    {
      case: 'Done cannot reach the daemon',
      act: 'Done, 10:32 reminder',
      error: () => daemonUnreachable(),
      text: 'Couldn’t log it. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    },
  ])(
    'shows the error inside the item when $case, and gives the buttons back',
    async ({ act, error, text }) => {
      const user = userEvent.setup();
      const daemon = withMissed([pushUpsAt1032, noSuggestionAt0905]);
      daemon.api.done.mockRejectedValue(error());
      await renderToday(daemon);

      await user.click(button(act));

      const item = missedItem(0);
      expect(await findAlertWithText(text, item)).toBeInTheDocument();
      expect(button(act)).not.toHaveAttribute('aria-disabled', 'true');
      expect(within(missedItem(1)).queryByRole('alert')).toBeNull();
    },
  );

  it('shows a failed skip inside the item', async () => {
    const user = userEvent.setup();
    const daemon = withMissed([pushUpsAt1032]);
    daemon.api.skip.mockRejectedValue(
      daemonError('storage_error', 'The data file could not be written'),
    );
    await renderToday(daemon);

    await user.click(button('Skip, 10:32 reminder'));
    await user.click(
      within(skipPicker(missedItem(0))).getByRole('button', {
        name: 'tired',
      }),
    );

    expect(
      await findAlertWithText(
        'Couldn’t skip. The data file could not be written.',
        missedItem(0),
      ),
    ).toBeInTheDocument();
  });

  it('clears a failed Done inside the item when Done is pressed again, while the retry is in flight', async () => {
    const user = userEvent.setup();
    const daemon = withMissed([pushUpsAt1032]);
    daemon.api.done
      .mockRejectedValueOnce(daemonUnreachable())
      .mockReturnValueOnce(deferred<DoneResponse>().promise);
    await renderToday(daemon);

    await user.click(button('Done, 10:32 reminder'));
    await findAlertWithText(
      'Couldn’t log it. Can’t reach the daemon. Check that DeskReps is running, then try again.',
      missedItem(0),
    );

    await user.click(button('Done, 10:32 reminder'));

    await waitFor(() => {
      expect(daemon.api.done).toHaveBeenCalledTimes(2);
    });
    expect(within(missedItem(0)).queryAllByRole('alert')).toEqual([]);
    expect(
      within(missedItem(0)).getByText('Push-ups: 15 reps'),
    ).toBeInTheDocument();
  });

  it('clears a failed Done inside the item when a skip with a reason starts on it', async () => {
    const user = userEvent.setup();
    const daemon = withMissed([pushUpsAt1032]);
    daemon.api.done.mockRejectedValue(
      daemonError('exercise_archived', 'The suggested exercise is archived'),
    );
    daemon.api.skip.mockReturnValue(deferred<SkipResponse>().promise);
    await renderToday(daemon);

    await user.click(button('Done, 10:32 reminder'));
    await findAlertWithText(
      'Couldn’t log it. The suggested exercise is archived.',
      missedItem(0),
    );

    await user.click(button('Skip, 10:32 reminder'));
    await user.click(
      within(skipPicker(missedItem(0))).getByRole('button', {
        name: 'tired',
      }),
    );

    await waitFor(() => {
      expect(daemon.api.skip).toHaveBeenCalledTimes(1);
    });
    expect(within(missedItem(0)).queryAllByRole('alert')).toEqual([]);
    expect(
      within(missedItem(0)).getByText('Push-ups: 15 reps'),
    ).toBeInTheDocument();
  });

  it('keeps an error inside the item when its Skip picker opens', async () => {
    const user = userEvent.setup();
    const daemon = withMissed([pushUpsAt1032]);
    daemon.api.done.mockRejectedValue(
      daemonError('exercise_archived', 'The suggested exercise is archived'),
    );
    await renderToday(daemon);

    await user.click(button('Done, 10:32 reminder'));
    await findAlertWithText(
      'Couldn’t log it. The suggested exercise is archived.',
      missedItem(0),
    );
    await user.click(button('Skip, 10:32 reminder'));

    expect(skipPicker(missedItem(0))).toBeInTheDocument();
    expect(
      within(missedItem(0))
        .getAllByRole('alert')
        .map((alert) => alert.textContent.trim()),
    ).toEqual(['Couldn’t log it. The suggested exercise is archived.']);
  });

  it('closes the item’s picker after a failed skip and shows the error by its buttons, until the next action starts', async () => {
    const user = userEvent.setup();
    const daemon = withMissed([pushUpsAt1032]);
    daemon.api.skip.mockRejectedValue(
      daemonError('storage_error', 'The data file could not be written'),
    );
    daemon.api.done.mockReturnValue(deferred<DoneResponse>().promise);
    await renderToday(daemon);

    await user.click(button('Skip, 10:32 reminder'));
    await user.click(
      within(skipPicker(missedItem(0))).getByRole('button', {
        name: 'tired',
      }),
    );
    await findAlertWithText(
      'Couldn’t skip. The data file could not be written.',
      missedItem(0),
    );

    expect(
      within(missedItem(0)).queryByRole('group', {
        name: 'Why skip? (optional)',
      }),
    ).not.toBeInTheDocument();
    expect(button('Done, 10:32 reminder')).toBeInTheDocument();
    expect(button('Skip, 10:32 reminder')).toBeInTheDocument();

    await user.click(button('Done, 10:32 reminder'));
    await waitFor(() => {
      expect(daemon.api.done).toHaveBeenCalledOnce();
    });
    expect(within(missedItem(0)).queryAllByRole('alert')).toEqual([]);
  });

  it('announces a Done on a missed reminder with its time', async () => {
    const user = userEvent.setup();
    await renderToday(withMissed([pushUpsAt1032]));

    await user.click(button('Done, 10:32 reminder'));

    await waitFor(() => {
      expect(announcer()).toHaveTextContent(
        /^Logged Push-ups: 15 reps for the 10:32 reminder\.$/,
      );
    });
  });

  it('announces a Skip on a missed reminder with its time', async () => {
    const user = userEvent.setup();
    await renderToday(withMissed([pushUpsAt1032]));

    await user.click(button('Skip, 10:32 reminder'));
    await user.click(
      within(skipPicker(missedItem(0))).getByRole('button', {
        name: 'busy',
      }),
    );

    await waitFor(() => {
      expect(announcer()).toHaveTextContent(/^Skipped the 10:32 reminder\.$/);
    });
  });
});

describe('Missed reminders after a successful action (AC 16, review M2)', () => {
  it('refetches the missed list and the state after Done, so the item goes with the stream closed for good', async () => {
    const user = userEvent.setup();
    const daemon = withMissed([pushUpsAt1032, noSuggestionAt0905]);
    await renderToday(daemon);
    await daemon.closeStream();
    daemon.changeOnWrite(() => {
      daemon.missed = [noSuggestionAt0905];
      daemon.state = stateWith({ nextDueAt: isoFromLocalTime(11, 30) });
    });

    await user.click(button('Done, 10:32 reminder'));

    await waitFor(() => {
      expect(missedItems()).toHaveLength(1);
    });
    expect(
      screen.queryByRole('button', { name: 'Done, 10:32 reminder' }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Next reminder at 11:30',
      }),
    ).toBeInTheDocument();
    expect(daemon.api.getMissedReminders).toHaveBeenCalledTimes(2);
    expect(daemon.api.getMissedReminders).toHaveBeenLastCalledWith(TODAY);
    expect(daemon.api.getState).toHaveBeenCalledTimes(2);
  });

  it('refetches the missed list after a skip, so the empty state shows with the stream closed for good', async () => {
    const user = userEvent.setup();
    const daemon = withMissed([pushUpsAt1032]);
    await renderToday(daemon);
    await daemon.closeStream();
    daemon.changeOnWrite(() => {
      daemon.missed = [];
    });

    await user.click(button('Skip, 10:32 reminder'));
    await user.click(
      within(skipPicker(missedItem(0))).getByRole('button', {
        name: 'injury',
      }),
    );

    expect(
      await within(missedSection()).findByText('No missed reminders today.'),
    ).toBeInTheDocument();
  });
});
