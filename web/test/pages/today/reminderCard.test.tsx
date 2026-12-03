import { act, cleanup, screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DoneResponse,
  Reminder,
  SkipResponse,
  SnoozeResponse,
  StateResponse,
} from '../../../../src/api/contract';
import {
  answerUnreadable,
  daemonError,
  daemonUnreachable,
  deferred,
  fakeDaemon,
  type FakeDaemon,
} from '../../helpers/fakeApiClient';
import {
  alertTexts,
  announcer,
  cardRegion,
  byWholeText,
  findAlertWithText,
  isBusy,
} from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from '../../helpers/renderToday';
import {
  DELETED_EXERCISE_ID,
  OPEN_REMINDER_ID,
  PLANK_ID,
  configWith,
  exerciseWith,
  inMeetingSince,
  isoFromLocalTime,
  isoTomorrowAt,
  localMoment,
  missedReminderWith,
  plank,
  pushUps,
  reminderWith,
  stateWith,
} from '../../helpers/state';

function withOpenReminder(
  reminder: Partial<Reminder>,
  options: Omit<Parameters<typeof fakeDaemon>[0] & object, 'state'> = {},
): FakeDaemon {
  // A deferred reminder waits in the meeting that deferred it (GH-12 AC 12).
  return fakeDaemon({
    ...options,
    state: stateWith({
      openReminder: reminderWith(reminder),
      nextDueAt: null,
      ...(reminder.status === 'deferred' && {
        meeting: inMeetingSince(isoFromLocalTime(9, 55)),
      }),
    }),
  });
}

function button(name: string): HTMLElement {
  return screen.getByRole('button', { name });
}

function cardButtonNames(region: HTMLElement): string[] {
  return within(region)
    .getAllByRole('button')
    .map((element) => element.textContent.trim());
}

function skipPicker(): HTMLElement {
  return screen.getByRole('group', { name: 'Why skip? (optional)' });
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

describe('Reminder card by status (AC 6)', () => {
  it('shows a pending reminder with its suggestion and Done, Snooze, Skip and Log other…, Done first', async () => {
    await renderToday(withOpenReminder({}));

    const card = cardRegion('Time to move');
    expect(
      within(card).getByRole('heading', { level: 2, name: 'Time to move' }),
    ).toBeInTheDocument();
    expect(within(card).getByText('Push-ups: 15 reps')).toBeInTheDocument();
    expect(cardButtonNames(card)).toEqual([
      'Done',
      'Snooze 10 min',
      'Skip',
      'Log other…',
    ]);
  });

  it('shows the suggestion of the open reminder, not the state’s suggestion for a manual log', async () => {
    const daemon = fakeDaemon({
      state: stateWith({
        openReminder: reminderWith({}),
        nextDueAt: null,
        suggestion: {
          exerciseId: PLANK_ID,
          amount: 45,
          reason: 'Plank: starting amount → try 45.',
        },
      }),
    });

    await renderToday(daemon);

    expect(
      within(cardRegion('Time to move')).getByText('Push-ups: 15 reps'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Plank: 45 seconds')).not.toBeInTheDocument();
  });

  it.each([
    { exercise: plank, amount: 45, text: 'Plank: 45 seconds' },
    { exercise: plank, amount: 1, text: 'Plank: 1 second' },
    {
      exercise: exerciseWith({ name: 'Pull-ups', category: 'pull' }),
      amount: 1,
      text: 'Pull-ups: 1 rep',
    },
    { exercise: pushUps, amount: 1000, text: 'Push-ups: 1000 reps' },
  ])('writes the suggestion as "$text"', async ({ exercise, amount, text }) => {
    await renderToday(
      withOpenReminder(
        {
          suggestion: {
            exerciseId: exercise.id,
            amount,
            reason: 'starting amount',
          },
        },
        { exercises: [exercise] },
      ),
    );

    expect(
      within(cardRegion('Time to move')).getByText(text),
    ).toBeInTheDocument();
  });

  it.each([1, 120])(
    'labels Snooze with snoozeMinutes %i from the config',
    async (snoozeMinutes) => {
      await renderToday(
        withOpenReminder({}, { config: configWith({ snoozeMinutes }) }),
      );

      expect(button(`Snooze ${String(snoozeMinutes)} min`)).toBeInTheDocument();
    },
  );

  it('shows a snoozed reminder with its local snooze end, Done, Skip and Log other…, and no Snooze', async () => {
    await renderToday(
      withOpenReminder({
        status: 'snoozed',
        snoozedUntil: isoFromLocalTime(10, 55),
        snoozeCount: 1,
      }),
    );

    const card = cardRegion('Snoozed until 10:55');
    expect(within(card).getByText('Push-ups: 15 reps')).toBeInTheDocument();
    expect(cardButtonNames(card)).toEqual(['Done', 'Skip', 'Log other…']);
    expect(
      screen.queryByRole('button', { name: /^Snooze/ }),
    ).not.toBeInTheDocument();
  });

  it('adds "tomorrow" to a snooze end on a later local date', async () => {
    vi.setSystemTime(localMoment(23, 58));
    await renderToday(
      withOpenReminder({
        status: 'snoozed',
        snoozedUntil: isoTomorrowAt(0, 5),
        snoozeCount: 1,
      }),
    );

    expect(
      screen.getByRole('heading', {
        level: 2,
        name: 'Snoozed until 00:05 tomorrow',
      }),
    ).toBeInTheDocument();
  });

  it('shows a deferred reminder as waiting for the meeting, with Done, Skip and Log other…, and no Snooze', async () => {
    await renderToday(
      withOpenReminder({ status: 'deferred', deferredBecause: 'meeting' }),
    );

    const card = cardRegion('Waiting for your meeting to end');
    expect(within(card).getByText('Push-ups: 15 reps')).toBeInTheDocument();
    expect(cardButtonNames(card)).toEqual(['Done', 'Skip', 'Log other…']);
  });

  it('shows the card while paused too', async () => {
    await renderToday(
      fakeDaemon({
        state: stateWith({
          openReminder: reminderWith({}),
          nextDueAt: null,
          pause: { until: isoFromLocalTime(12, 30) },
        }),
      }),
    );

    expect(cardButtonNames(cardRegion('Time to move'))).toEqual([
      'Done',
      'Snooze 10 min',
      'Skip',
      'Log other…',
    ]);
  });
});

describe('Reminder card without a usable suggestion (AC 7)', () => {
  it.each([
    {
      case: 'no suggestion',
      reminder: { suggestion: undefined },
      exercises: [pushUps],
    },
    {
      case: 'a deleted exercise',
      reminder: {
        suggestion: {
          exerciseId: DELETED_EXERCISE_ID,
          amount: 15,
          reason: 'starting amount',
        },
      },
      exercises: [pushUps],
    },
    {
      case: 'an archived exercise',
      reminder: {},
      exercises: [exerciseWith({ active: false })],
    },
  ])(
    'shows a pending card with $case without Done and without the suggestion',
    async ({ reminder, exercises }) => {
      await renderToday(withOpenReminder(reminder, { exercises }));

      const card = cardRegion('Time to move');
      expect(
        within(card).getByText('No exercise to suggest.'),
      ).toBeInTheDocument();
      expect(cardButtonNames(card)).toEqual([
        'Snooze 10 min',
        'Skip',
        'Log other…',
      ]);
      expect(within(card).queryByText(/Push-ups/)).not.toBeInTheDocument();
    },
  );

  it('treats a disabled but active exercise as usable', async () => {
    await renderToday(
      withOpenReminder({}, { exercises: [exerciseWith({ disabled: true })] }),
    );

    const card = cardRegion('Time to move');
    expect(within(card).getByText('Push-ups: 15 reps')).toBeInTheDocument();
    expect(cardButtonNames(card)).toEqual([
      'Done',
      'Snooze 10 min',
      'Skip',
      'Log other…',
    ]);
  });

  it.each([
    {
      status: 'snoozed',
      extra: { snoozedUntil: isoFromLocalTime(10, 55) },
      heading: 'Snoozed until 10:55',
    },
    {
      status: 'deferred',
      extra: { deferredBecause: 'meeting' },
      heading: 'Waiting for your meeting to end',
    },
  ] as const)(
    'shows a $status card without a usable suggestion with Skip and Log other… only',
    async ({ status, extra, heading }) => {
      await renderToday(
        withOpenReminder(
          { status, ...extra },
          { exercises: [exerciseWith({ active: false })] },
        ),
      );

      const card = cardRegion(heading);
      expect(cardButtonNames(card)).toEqual(['Skip', 'Log other…']);
      expect(within(card).queryByText(/Push-ups/)).not.toBeInTheDocument();
    },
  );
});

describe('Reminder card actions (AC 8)', () => {
  it('sends Done for the open reminder', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    await renderToday(daemon);

    await user.click(button('Done'));

    expect(daemon.api.done).toHaveBeenCalledOnce();
    expect(daemon.api.done).toHaveBeenCalledWith(OPEN_REMINDER_ID);
  });

  it('sends Snooze for the open reminder', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    await renderToday(daemon);

    await user.click(button('Snooze 10 min'));

    expect(daemon.api.snooze).toHaveBeenCalledOnce();
    expect(daemon.api.snooze).toHaveBeenCalledWith(OPEN_REMINDER_ID);
  });

  it('asks why before skipping, offering the skipReasons presets and a free text field', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    await renderToday(daemon);

    await user.click(button('Skip'));

    const picker = skipPicker();
    expect(
      within(picker)
        .getAllByRole('button')
        .map((element) => element.textContent.trim()),
    ).toEqual(['tired', 'busy', 'injury', 'meeting', 'Skip', 'Cancel']);
    const otherReason = within(picker).getByRole('textbox', {
      name: 'Other reason',
    });
    expect(otherReason).toHaveAttribute('maxlength', '100');
    expect(otherReason).toHaveAccessibleDescription(
      'Up to 100 characters. Leave it empty to skip without a reason.',
    );
    expect(daemon.api.skip).not.toHaveBeenCalled();
  });

  it('skips at once with a preset as the reason', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    await renderToday(daemon);

    await user.click(button('Skip'));
    await user.click(
      within(skipPicker()).getByRole('button', { name: 'busy' }),
    );

    expect(daemon.api.skip).toHaveBeenCalledOnce();
    expect(daemon.api.skip).toHaveBeenCalledWith(OPEN_REMINDER_ID, {
      reason: 'busy',
    });
  });

  it('skips with the free text trimmed as the reason', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    await renderToday(daemon);

    await user.click(button('Skip'));
    const picker = skipPicker();
    await user.type(
      within(picker).getByRole('textbox', { name: 'Other reason' }),
      '  sore wrist  ',
    );
    await user.click(within(picker).getByRole('button', { name: 'Skip' }));

    expect(daemon.api.skip).toHaveBeenCalledOnce();
    expect(daemon.api.skip).toHaveBeenCalledWith(OPEN_REMINDER_ID, {
      reason: 'sore wrist',
    });
  });

  it.each([
    { case: 'empty', typed: '' },
    { case: 'only spaces', typed: '   ' },
  ])(
    'skips without a reason when the free text is $case',
    async ({ typed }) => {
      const user = userEvent.setup();
      const daemon = withOpenReminder({});
      await renderToday(daemon);

      await user.click(button('Skip'));
      const picker = skipPicker();
      if (typed) {
        await user.type(
          within(picker).getByRole('textbox', { name: 'Other reason' }),
          typed,
        );
      }
      await user.click(within(picker).getByRole('button', { name: 'Skip' }));

      expect(daemon.api.skip).toHaveBeenCalledOnce();
      const [, request] = daemon.api.skip.mock.calls[0] ?? [];
      expect(request?.reason).toBeUndefined();
    },
  );

  it('submits the free text with Enter', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    await renderToday(daemon);

    await user.click(button('Skip'));
    await user.type(
      within(skipPicker()).getByRole('textbox', { name: 'Other reason' }),
      'lunch{Enter}',
    );

    expect(daemon.api.skip).toHaveBeenCalledWith(OPEN_REMINDER_ID, {
      reason: 'lunch',
    });
  });

  it('leaves the preset row out when skipReasons is empty', async () => {
    const user = userEvent.setup();
    await renderToday(
      withOpenReminder({}, { config: configWith({ skipReasons: [] }) }),
    );

    await user.click(button('Skip'));

    expect(
      within(skipPicker())
        .getAllByRole('button')
        .map((element) => element.textContent.trim()),
    ).toEqual(['Skip', 'Cancel']);
  });

  it('closes the picker with Cancel, sends nothing, and gives the card its buttons back', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    await renderToday(daemon);

    await user.click(button('Skip'));
    await user.click(
      within(skipPicker()).getByRole('button', { name: 'Cancel' }),
    );

    expect(
      screen.queryByRole('group', { name: 'Why skip? (optional)' }),
    ).not.toBeInTheDocument();
    expect(cardButtonNames(cardRegion('Time to move'))).toEqual([
      'Done',
      'Snooze 10 min',
      'Skip',
      'Log other…',
    ]);
    expect(daemon.api.skip).not.toHaveBeenCalled();
  });
});

describe('Reminder card while an action is in flight (AC 9)', () => {
  it('marks every card button busy while Done is in flight, so a second click sends nothing', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    const answer = deferred<DoneResponse>();
    daemon.api.done.mockReturnValue(answer.promise);
    await renderToday(daemon);

    await user.click(button('Done'));

    for (const name of ['Done', 'Snooze 10 min', 'Skip']) {
      expect(button(name)).toHaveAttribute('aria-disabled', 'true');
    }
    expect(isBusy(cardRegion('Time to move'))).toBe(true);
    await user.click(button('Done'));
    await user.click(button('Snooze 10 min'));
    await user.click(button('Skip'));
    expect(daemon.api.done).toHaveBeenCalledOnce();
    expect(daemon.api.snooze).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('group', { name: 'Why skip? (optional)' }),
    ).not.toBeInTheDocument();
  });

  it('keeps focus on the pressed button while it is busy', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    daemon.api.snooze.mockReturnValue(deferred<SnoozeResponse>().promise);
    await renderToday(daemon);

    await user.click(button('Snooze 10 min'));

    expect(button('Snooze 10 min')).toHaveFocus();
  });

  it('marks the picker’s buttons busy while a skip is in flight', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    daemon.api.skip.mockReturnValue(deferred<{ reminder: Reminder }>().promise);
    await renderToday(daemon);

    await user.click(button('Skip'));
    const picker = skipPicker();
    await user.click(within(picker).getByRole('button', { name: 'tired' }));
    await user.click(within(picker).getByRole('button', { name: 'busy' }));

    for (const element of within(picker).getAllByRole('button')) {
      expect(element).toHaveAttribute('aria-disabled', 'true');
    }
    expect(daemon.api.skip).toHaveBeenCalledOnce();
  });

  it('does not change the card when Done succeeds, but follows the next state', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    await renderToday(daemon);

    await user.click(button('Done'));
    await waitFor(() => {
      expect(button('Done')).not.toHaveAttribute('aria-disabled', 'true');
    });
    expect(
      screen.getByRole('heading', { level: 2, name: 'Time to move' }),
    ).toBeInTheDocument();

    await daemon.sendState(stateWith({ nextDueAt: isoFromLocalTime(11, 5) }));

    expect(
      screen.queryByRole('heading', { name: 'Time to move' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Next reminder at 11:05' }),
    ).toBeInTheDocument();
  });

  it('does not turn the card snoozed when Snooze succeeds, but follows the next state', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    await renderToday(daemon);

    await user.click(button('Snooze 10 min'));
    await waitFor(() => {
      expect(announcer()).toHaveTextContent('Snoozed until 10:15.');
    });
    expect(
      screen.getByRole('heading', { level: 2, name: 'Time to move' }),
    ).toBeInTheDocument();

    await daemon.sendState(
      stateWith({
        openReminder: reminderWith({
          status: 'snoozed',
          snoozedUntil: isoFromLocalTime(10, 15),
          snoozeCount: 1,
        }),
        nextDueAt: null,
      }),
    );

    expect(
      screen.getByRole('heading', { level: 2, name: 'Snoozed until 10:15' }),
    ).toBeInTheDocument();
  });
});

describe('Reminder card after a successful action (AC 9, review M2)', () => {
  it('refetches the state after Done, so the card follows it with the stream closed for good', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    await renderToday(daemon);
    await daemon.closeStream();
    daemon.changeOnWrite(() => {
      daemon.state = stateWith({ nextDueAt: isoFromLocalTime(11, 5) });
    });

    await user.click(button('Done'));

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Next reminder at 11:05',
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Time to move' }),
    ).not.toBeInTheDocument();
    expect(daemon.api.getState).toHaveBeenCalledTimes(2);
  });

  it('refetches the state after Snooze, so the card turns snoozed with the stream closed for good', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    await renderToday(daemon);
    await daemon.closeStream();
    daemon.changeOnWrite(() => {
      daemon.state = stateWith({
        openReminder: reminderWith({
          status: 'snoozed',
          snoozedUntil: isoFromLocalTime(10, 15),
          snoozeCount: 1,
        }),
        nextDueAt: null,
      });
    });

    await user.click(button('Snooze 10 min'));

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Snoozed until 10:15',
      }),
    ).toBeInTheDocument();
  });

  it('refetches the state after a skip, so the card goes with the stream closed for good', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    await renderToday(daemon);
    await daemon.closeStream();
    daemon.changeOnWrite(() => {
      daemon.state = stateWith({ nextDueAt: isoFromLocalTime(11, 5) });
    });

    await user.click(button('Skip'));
    await user.click(
      within(skipPicker()).getByRole('button', { name: 'busy' }),
    );

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Next reminder at 11:05',
      }),
    ).toBeInTheDocument();
  });
});

describe('Reminder card announcements (AC 20)', () => {
  it('announces a Done with what was logged', async () => {
    const user = userEvent.setup();
    await renderToday(withOpenReminder({}));

    await user.click(button('Done'));

    await waitFor(() => {
      expect(announcer()).toHaveTextContent(/^Logged Push-ups: 15 reps\.$/);
    });
  });

  it('announces a Snooze with the snooze end from the answer', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    daemon.api.snooze.mockResolvedValue({
      reminder: reminderWith({
        status: 'snoozed',
        snoozedUntil: isoFromLocalTime(10, 25),
        snoozeCount: 1,
      }),
    });
    await renderToday(daemon);

    await user.click(button('Snooze 10 min'));

    await waitFor(() => {
      expect(announcer()).toHaveTextContent(/^Snoozed until 10:25\.$/);
    });
  });

  it('announces a Skip', async () => {
    const user = userEvent.setup();
    await renderToday(withOpenReminder({}));

    await user.click(button('Skip'));
    await user.click(
      within(skipPicker()).getByRole('button', { name: 'tired' }),
    );

    await waitFor(() => {
      expect(announcer()).toHaveTextContent(/^Skipped\.$/);
    });
  });
});

describe('Reminder card errors (AC 10)', () => {
  it.each([
    {
      case: '409 reminder_not_open',
      error: () => daemonError('reminder_not_open', 'The reminder is skipped'),
      text: 'Couldn’t log it. The reminder is skipped.',
    },
    {
      case: '409 no_suggestion',
      error: () =>
        daemonError('no_suggestion', 'The reminder has no suggestion to log'),
      text: 'Couldn’t log it. The reminder has no suggestion to log.',
    },
    {
      case: '409 exercise_archived',
      error: () =>
        daemonError('exercise_archived', 'The suggested exercise is archived'),
      text: 'Couldn’t log it. The suggested exercise is archived.',
    },
    {
      case: '409 limit_reached',
      error: () =>
        daemonError('limit_reached', 'At most 50000 entries can be stored'),
      text: 'Couldn’t log it. At most 50000 entries can be stored.',
    },
    {
      case: '500 storage_error',
      error: () =>
        daemonError('storage_error', 'The data file could not be written'),
      text: 'Couldn’t log it. The data file could not be written.',
    },
    {
      case: 'a network failure',
      error: () => daemonUnreachable(),
      text: 'Couldn’t log it. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    },
    {
      case: 'an answer that breaks the contract',
      error: () => answerUnreadable(),
      text: 'Couldn’t log it. The daemon’s answer could not be read. Reload the page; if it happens again, update DeskReps.',
    },
  ])(
    'shows a failed Done ($case) at the card, gives the buttons back and keeps the card',
    async ({ error, text }) => {
      const user = userEvent.setup();
      const daemon = withOpenReminder({});
      daemon.api.done.mockRejectedValue(error());
      await renderToday(daemon);

      await user.click(button('Done'));

      const card = cardRegion('Time to move');
      expect(await findAlertWithText(text, card)).toBeInTheDocument();
      expect(within(card).getByText('Push-ups: 15 reps')).toBeInTheDocument();
      for (const name of ['Done', 'Snooze 10 min', 'Skip']) {
        expect(button(name)).not.toHaveAttribute('aria-disabled', 'true');
      }
      expect(isBusy(card)).toBe(false);
    },
  );

  it('names Snooze in a failed snooze', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    daemon.api.snooze.mockRejectedValue(daemonUnreachable());
    await renderToday(daemon);

    await user.click(button('Snooze 10 min'));

    expect(
      await findAlertWithText(
        'Couldn’t snooze. Can’t reach the daemon. Check that DeskReps is running, then try again.',
        cardRegion('Time to move'),
      ),
    ).toBeInTheDocument();
  });

  it('names Skip in a failed skip', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    daemon.api.skip.mockRejectedValue(
      daemonError('storage_error', 'The data file could not be written'),
    );
    await renderToday(daemon);

    await user.click(button('Skip'));
    await user.click(
      within(skipPicker()).getByRole('button', { name: 'tired' }),
    );

    expect(
      await findAlertWithText(
        'Couldn’t skip. The data file could not be written.',
        cardRegion('Time to move'),
      ),
    ).toBeInTheDocument();
  });

  it.each(['Already skipped.', 'Already skipped!', 'Already skipped?'])(
    'adds no second full stop to the message "%s"',
    async (message) => {
      const user = userEvent.setup();
      const daemon = withOpenReminder({});
      daemon.api.snooze.mockRejectedValue(
        daemonError('reminder_not_open', message),
      );
      await renderToday(daemon);

      await user.click(button('Snooze 10 min'));

      expect(
        await findAlertWithText(
          `Couldn’t snooze. ${message}`,
          cardRegion('Time to move'),
        ),
      ).toBeInTheDocument();
    },
  );

  it('keeps showing the card as the state says after a failed action', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    daemon.api.done.mockRejectedValue(
      daemonError('reminder_not_open', 'The reminder is skipped'),
    );
    await renderToday(daemon);

    await user.click(button('Done'));
    await findAlertWithText(
      'Couldn’t log it. The reminder is skipped.',
      cardRegion('Time to move'),
    );

    await daemon.sendState(stateWith({ nextDueAt: isoFromLocalTime(11, 5) }));

    expect(
      screen.getByRole('heading', { level: 2, name: 'Next reminder at 11:05' }),
    ).toBeInTheDocument();
    expect(alertTexts()).not.toContain(
      'Couldn’t log it. The reminder is skipped.',
    );
  });

  it('clears a failed Done when Done is pressed again, while the retry is in flight', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    daemon.api.done
      .mockRejectedValueOnce(daemonUnreachable())
      .mockReturnValueOnce(deferred<DoneResponse>().promise);
    await renderToday(daemon);

    await user.click(button('Done'));
    const card = cardRegion('Time to move');
    await findAlertWithText(
      'Couldn’t log it. Can’t reach the daemon. Check that DeskReps is running, then try again.',
      card,
    );

    await user.click(button('Done'));

    await waitFor(() => {
      expect(daemon.api.done).toHaveBeenCalledTimes(2);
    });
    expect(alertTexts(card)).toEqual([]);
    expect(within(card).getByText('Push-ups: 15 reps')).toBeInTheDocument();
    expect(button('Done')).toHaveAttribute('aria-disabled', 'true');
  });

  it('clears a failed Done when Snooze starts on the same card', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    daemon.api.done.mockRejectedValue(
      daemonError('limit_reached', 'At most 50000 entries can be stored'),
    );
    daemon.api.snooze.mockReturnValue(deferred<SnoozeResponse>().promise);
    await renderToday(daemon);

    await user.click(button('Done'));
    const card = cardRegion('Time to move');
    await findAlertWithText(
      'Couldn’t log it. At most 50000 entries can be stored.',
      card,
    );

    await user.click(button('Snooze 10 min'));

    await waitFor(() => {
      expect(daemon.api.snooze).toHaveBeenCalledTimes(1);
    });
    expect(alertTexts(card)).toEqual([]);
    expect(within(card).getByText('Push-ups: 15 reps')).toBeInTheDocument();
  });

  it('clears a failed snooze when a skip with a reason starts on the same card', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    daemon.api.snooze.mockRejectedValue(
      daemonError('reminder_not_open', 'The reminder is skipped'),
    );
    daemon.api.skip.mockReturnValue(deferred<SkipResponse>().promise);
    await renderToday(daemon);

    await user.click(button('Snooze 10 min'));
    const card = cardRegion('Time to move');
    await findAlertWithText('Couldn’t snooze. The reminder is skipped.', card);

    await user.click(button('Skip'));
    await user.click(
      within(skipPicker()).getByRole('button', { name: 'tired' }),
    );

    await waitFor(() => {
      expect(daemon.api.skip).toHaveBeenCalledTimes(1);
    });
    expect(alertTexts(card)).toEqual([]);
    expect(within(card).getByText('Push-ups: 15 reps')).toBeInTheDocument();
  });

  it('keeps an error shown when the Skip picker opens', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    daemon.api.done.mockRejectedValue(
      daemonError('exercise_archived', 'The suggested exercise is archived'),
    );
    await renderToday(daemon);

    await user.click(button('Done'));
    const card = cardRegion('Time to move');
    await findAlertWithText(
      'Couldn’t log it. The suggested exercise is archived.',
      card,
    );
    await user.click(button('Skip'));

    expect(skipPicker()).toBeInTheDocument();
    expect(alertTexts(card)).toEqual([
      'Couldn’t log it. The suggested exercise is archived.',
    ]);
    expect(daemon.api.skip).not.toHaveBeenCalled();
  });

  it('clears an error when the free-text skip is sent', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    daemon.api.done.mockRejectedValue(
      daemonError('exercise_archived', 'The suggested exercise is archived'),
    );
    daemon.api.skip.mockReturnValue(deferred<SkipResponse>().promise);
    await renderToday(daemon);

    await user.click(button('Done'));
    const card = cardRegion('Time to move');
    await findAlertWithText(
      'Couldn’t log it. The suggested exercise is archived.',
      card,
    );
    await user.click(button('Skip'));
    await user.click(
      within(skipPicker()).getByRole('button', { name: 'Skip' }),
    );

    await waitFor(() => {
      expect(daemon.api.skip).toHaveBeenCalledOnce();
    });
    expect(alertTexts(card)).toEqual([]);
  });

  it('closes the picker after a failed skip and shows the error by the card’s buttons', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    daemon.api.skip.mockRejectedValue(
      daemonError('storage_error', 'The data file could not be written'),
    );
    await renderToday(daemon);

    await user.click(button('Skip'));
    await user.click(
      within(skipPicker()).getByRole('button', { name: 'tired' }),
    );

    const card = cardRegion('Time to move');
    expect(
      await findAlertWithText(
        'Couldn’t skip. The data file could not be written.',
        card,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('group', { name: 'Why skip? (optional)' }),
    ).not.toBeInTheDocument();
    expect(cardButtonNames(card)).toEqual([
      'Done',
      'Snooze 10 min',
      'Skip',
      'Log other…',
    ]);
  });

  it('keeps a failed skip’s error when the picker opens again, and clears it when the next action starts', async () => {
    const user = userEvent.setup();
    const daemon = withOpenReminder({});
    daemon.api.skip.mockRejectedValue(
      daemonError('storage_error', 'The data file could not be written'),
    );
    daemon.api.snooze.mockReturnValue(deferred<SnoozeResponse>().promise);
    await renderToday(daemon);

    await user.click(button('Skip'));
    await user.click(
      within(skipPicker()).getByRole('button', { name: 'tired' }),
    );
    const card = cardRegion('Time to move');
    await findAlertWithText(
      'Couldn’t skip. The data file could not be written.',
      card,
    );
    await user.click(button('Skip'));
    expect(alertTexts(card)).toEqual([
      'Couldn’t skip. The data file could not be written.',
    ]);
    await user.click(
      within(skipPicker()).getByRole('button', { name: 'Cancel' }),
    );
    await user.click(button('Snooze 10 min'));

    await waitFor(() => {
      expect(daemon.api.snooze).toHaveBeenCalledOnce();
    });
    expect(alertTexts(card)).toEqual([]);
  });
});

describe('Reminder card errors while the state stays the same (AC 10, review n1)', () => {
  const snoozeError = 'Couldn’t snooze. The data file could not be written.';

  async function cardWithFailedSnooze(): Promise<FakeDaemon> {
    const user = userEvent.setup();
    const daemon = withOpenReminder({}, { missed: [missedReminderWith({})] });
    daemon.api.snooze.mockRejectedValue(
      daemonError('storage_error', 'The data file could not be written'),
    );
    await renderToday(daemon);
    await user.click(button('Snooze 10 min'));
    await findAlertWithText(snoozeError, cardRegion('Time to move'));
    return daemon;
  }

  it('keeps the card’s error when the state refetched after a Done on a missed reminder is unchanged', async () => {
    const user = userEvent.setup();
    const daemon = await cardWithFailedSnooze();
    const refetchedState = deferred<StateResponse>();
    daemon.api.getState.mockReturnValueOnce(refetchedState.promise);
    daemon.changeOnWrite(() => {
      daemon.missed = [];
    });

    await user.click(button('Done, 10:32 reminder'));
    await waitFor(() => {
      expect(daemon.api.getState).toHaveBeenCalledTimes(2);
    });
    await act(async () => {
      refetchedState.resolve(structuredClone(daemon.state));
      await refetchedState.promise;
    });

    expect(
      await screen.findByText('No missed reminders today.'),
    ).toBeInTheDocument();
    expect(alertTexts(cardRegion('Time to move'))).toEqual([snoozeError]);
  });

  it('keeps the card’s error when a state event leaves the state as it was', async () => {
    const daemon = await cardWithFailedSnooze();

    await daemon.sendState(structuredClone(daemon.state));

    expect(alertTexts(cardRegion('Time to move'))).toEqual([snoozeError]);
  });
});

describe('Card place without an open reminder (AC 11)', () => {
  it('shows the next reminder time in local time', async () => {
    await renderToday(
      fakeDaemon({ state: stateWith({ nextDueAt: isoFromLocalTime(10, 45) }) }),
    );

    expect(
      screen.getByRole('heading', { level: 2, name: 'Next reminder at 10:45' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Done' }),
    ).not.toBeInTheDocument();
  });

  it('adds "tomorrow" to a next reminder time on a later local date', async () => {
    vi.setSystemTime(localMoment(22, 0));
    await renderToday(
      fakeDaemon({ state: stateWith({ nextDueAt: isoTomorrowAt(8, 15) }) }),
    );

    expect(
      screen.getByRole('heading', {
        level: 2,
        name: 'Next reminder at 08:15 tomorrow',
      }),
    ).toBeInTheDocument();
  });

  it('shows that no reminder is scheduled, and no time, when nextDueAt is null without a pause', async () => {
    await renderToday(
      fakeDaemon({
        state: stateWith({
          nextDueAt: null,
          warnings: [
            {
              code: 'data_limit_reached',
              message:
                'The data file holds the most reminders it can; no new reminder is created',
            },
          ],
        }),
      }),
    );

    expect(
      screen.getByRole('heading', { level: 2, name: 'No reminder scheduled.' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: /^Next reminder/ }),
    ).not.toBeInTheDocument();
  });

  it('shows neither the next reminder nor "No reminder scheduled." while paused', async () => {
    await renderToday(
      fakeDaemon({
        state: stateWith({
          nextDueAt: null,
          pause: { until: isoFromLocalTime(12, 30) },
        }),
      }),
    );

    expect(
      screen.queryByRole('heading', { name: /^Next reminder/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'No reminder scheduled.' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(byWholeText('Paused until 12:30')),
    ).toBeInTheDocument();
  });
});
