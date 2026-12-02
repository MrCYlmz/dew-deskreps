import { act, cleanup, screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  PostEntriesResponse,
  RemindersResponse,
} from '../../../../src/api/contract';
import {
  daemonError,
  daemonUnreachable,
  deferred,
  fakeDaemon,
  type FakeDaemon,
} from '../../helpers/fakeApiClient';
import {
  ANY_LOG_STATUS,
  findLogForm,
  logFields,
  logForm,
  logStatusLine,
  logStatusLines,
  manualLogButton,
  openLogForms,
  resetTabVisibility,
} from '../../helpers/logForm';
import {
  alertTexts,
  announcer,
  cardRegion,
  findAlertWithText,
  pauseSection,
} from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from '../../helpers/renderToday';
import {
  NEW_ENTRY_ID,
  OPEN_REMINDER_ID,
  PUSH_UPS_ID,
  exerciseWith,
  isoFromLocalTime,
  localMoment,
  missedReminderWith,
  reminderWith,
  stateWith,
} from '../../helpers/state';

// It is 11:00. The open reminder was scheduled at 10:00, the missed one at
// 10:32.
const openAt1000 = reminderWith({});
const pushUpsAt1032 = missedReminderWith({});
const pending = stateWith({ openReminder: openAt1000, nextDueAt: null });
const noneOpen = stateWith({ nextDueAt: isoFromLocalTime(12, 0) });

const forOpenReminder = 'Log for the 10:00 reminder';
const forMissedReminder = 'Log for the 10:32 reminder';
const manual = 'Log an exercise';
const closedFor1000 =
  'Log form closed: the 10:00 reminder was done or skipped.';
const closedFor1032 =
  'Log form closed: the 10:32 reminder was done or skipped.';

function button(name: string): HTMLElement {
  return screen.getByRole('button', { name });
}

function cardLogOther(): HTMLElement {
  return within(cardRegion('Time to move')).getByRole('button', {
    name: 'Log other…',
  });
}

function minutesField(): HTMLElement {
  return within(pauseSection()).getByRole('spinbutton', { name: 'Minutes' });
}

// The daemon resolves the reminder elsewhere: it sends changed: reminders,
// then the new state (SPEC §7 Events).
async function resolvedElsewhere(
  daemon: FakeDaemon,
  state: typeof pending,
  missed = daemon.missed,
): Promise<void> {
  daemon.state = state;
  daemon.missed = missed;
  await daemon.sendChanged('reminders');
  await daemon.sendState(state);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(localMoment(11, 0));
  installFaviconLink();
});

afterEach(() => {
  cleanup();
  removeFaviconLinks();
  resetTabVisibility();
  vi.useRealTimers();
});

describe('Closed from elsewhere (AC 7, FR-9, A39)', () => {
  it('closes the open reminder’s form with a notice when a state shows it resolved', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    await renderToday(daemon);
    await user.click(cardLogOther());

    await daemon.sendState(noneOpen);

    await waitFor(() => {
      expect(openLogForms()).toEqual([]);
    });
    expect(logStatusLine(closedFor1000)).toBeInTheDocument();
    expect(announcer()).toHaveTextContent(closedFor1000);
    expect(manualLogButton()).toBeInTheDocument();
  });

  it('closes a missed reminder’s form with a notice when the refetch after changed: reminders no longer lists it', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ missed: [pushUpsAt1032] });
    await renderToday(daemon);
    await user.click(button('Log other…, 10:32 reminder'));

    daemon.missed = [];
    await daemon.sendChanged('reminders');

    await waitFor(() => {
      expect(openLogForms()).toEqual([]);
    });
    expect(logStatusLine(closedFor1032)).toBeInTheDocument();
    expect(announcer()).toHaveTextContent(closedFor1032);
  });

  it('keeps the form open, with its input, while its reminder is still open', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    await renderToday(daemon);
    await user.click(cardLogOther());
    const amount = logFields(logForm(forOpenReminder)).amount();
    await user.clear(amount);
    await user.type(amount, '30');

    await daemon.sendChanged('reminders');
    await daemon.sendState(
      stateWith({
        openReminder: { ...openAt1000, nagCount: 1 },
        nextDueAt: null,
      }),
    );

    expect(logFields(logForm(forOpenReminder)).amount()).toHaveValue(30);
    expect(logStatusLines(ANY_LOG_STATUS)).toEqual([]);
  });

  it('keeps the form open when its reminder turns snoozed elsewhere', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    await renderToday(daemon);
    await user.click(cardLogOther());

    await resolvedElsewhere(
      daemon,
      stateWith({
        openReminder: {
          ...openAt1000,
          status: 'snoozed',
          snoozedUntil: isoFromLocalTime(11, 10),
          snoozeCount: 1,
        },
        nextDueAt: null,
      }),
    );

    expect(logForm(forOpenReminder)).toBeInTheDocument();
  });

  it('keeps the form open when its reminder turns from open to missed (FR-12)', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    await renderToday(daemon);
    await user.click(cardLogOther());

    await resolvedElsewhere(daemon, noneOpen, [
      { ...openAt1000, status: 'missed', missedAt: isoFromLocalTime(10, 15) },
    ]);

    expect(logForm(forOpenReminder)).toBeInTheDocument();
    expect(logStatusLines(ANY_LOG_STATUS)).toEqual([]);
  });

  it('keeps the form open when the state lands before the missed-list refetch that lists its reminder as missed', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    await renderToday(daemon);
    await user.click(cardLogOther());
    const refetch = deferred<RemindersResponse>();
    daemon.api.getMissedReminders.mockReturnValueOnce(refetch.promise);
    const missedNow = {
      ...openAt1000,
      status: 'missed' as const,
      missedAt: isoFromLocalTime(10, 15),
    };

    await daemon.sendChanged('reminders');
    await daemon.sendState(noneOpen);

    expect(logForm(forOpenReminder)).toBeInTheDocument();
    expect(logStatusLines(ANY_LOG_STATUS)).toEqual([]);

    daemon.missed = [missedNow];
    await act(async () => {
      refetch.resolve({ reminders: [missedNow], total: 1 });
      await refetch.promise;
    });

    expect(logForm(forOpenReminder)).toBeInTheDocument();
    expect(logStatusLines(ANY_LOG_STATUS)).toEqual([]);
  });

  it('closes the form with the notice once the missed-list refetch that the state waited for does not list its reminder', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    await renderToday(daemon);
    await user.click(cardLogOther());
    const refetch = deferred<RemindersResponse>();
    daemon.api.getMissedReminders.mockReturnValueOnce(refetch.promise);

    await daemon.sendChanged('reminders');
    await daemon.sendState(noneOpen);
    expect(logForm(forOpenReminder)).toBeInTheDocument();

    await act(async () => {
      refetch.resolve({ reminders: [], total: 0 });
      await refetch.promise;
    });

    await waitFor(() => {
      expect(openLogForms()).toEqual([]);
    });
    expect(logStatusLine(closedFor1000)).toBeInTheDocument();
  });

  it('keeps a manual form open whatever happens to the reminders', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    await renderToday(daemon);
    await user.click(manualLogButton());

    await resolvedElsewhere(daemon, noneOpen);

    expect(logForm(manual)).toBeInTheDocument();
  });

  it('drops the typed input: Log opens a fresh form afterwards (UI draft Q14)', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    await renderToday(daemon);
    await user.click(cardLogOther());
    const amount = logFields(logForm(forOpenReminder)).amount();
    await user.clear(amount);
    await user.type(amount, '30');
    await resolvedElsewhere(daemon, noneOpen);
    await waitFor(() => {
      expect(openLogForms()).toEqual([]);
    });

    await user.click(manualLogButton());

    expect(logFields(logForm(manual)).amount()).toHaveValue(null);
    expect(logStatusLines(ANY_LOG_STATUS)).toEqual([]);
  });

  it('moves focus to the Log button when it closes while focus was in the form', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    await renderToday(daemon);
    await user.click(cardLogOther());
    await user.click(logFields(logForm(forOpenReminder)).note());

    await resolvedElsewhere(daemon, noneOpen);

    await waitFor(() => {
      expect(manualLogButton()).toHaveFocus();
    });
  });

  it('leaves focus where it was when it closes while focus was outside the form', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    await renderToday(daemon);
    await user.click(cardLogOther());
    await user.click(minutesField());

    await resolvedElsewhere(daemon, noneOpen);

    await waitFor(() => {
      expect(openLogForms()).toEqual([]);
    });
    expect(minutesField()).toHaveFocus();
  });
});

describe('Closed from elsewhere while a log is sent (AC 6, 7; UI draft Q4)', () => {
  it('waits for the answer, then closes with the confirmation, not the notice, when the log itself resolved the reminder', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    const answer = deferred<PostEntriesResponse>();
    daemon.api.logEntries.mockReturnValue(answer.promise);
    await renderToday(daemon);
    await user.click(cardLogOther());
    await user.click(logFields(logForm(forOpenReminder)).submit());

    await resolvedElsewhere(daemon, noneOpen);
    expect(logForm(forOpenReminder)).toBeInTheDocument();

    answer.resolve({
      entries: [
        {
          id: NEW_ENTRY_ID,
          exerciseId: PUSH_UPS_ID,
          amount: 15,
          at: isoFromLocalTime(11, 0),
          reminderId: OPEN_REMINDER_ID,
        },
      ],
      reminder: {
        ...openAt1000,
        status: 'done',
        resolvedAt: isoFromLocalTime(11, 0),
      },
    });

    const confirmation = 'Logged Push-ups: 15 reps for the 10:00 reminder.';
    await waitFor(() => {
      expect(logStatusLine(confirmation)).toBeInTheDocument();
    });
    expect(logStatusLines(closedFor1000)).toEqual([]);
    expect(announcer()).toHaveTextContent(confirmation);
    expect(openLogForms()).toEqual([]);
  });

  it('shows the offer, not the notice, when the reminder was resolved elsewhere while the log was sent', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    const answer = deferred<PostEntriesResponse>();
    daemon.api.logEntries.mockReturnValue(answer.promise);
    await renderToday(daemon);
    await user.click(cardLogOther());
    const fields = logFields(logForm(forOpenReminder));
    await user.type(fields.note(), 'ok');
    await user.click(fields.submit());

    await resolvedElsewhere(daemon, noneOpen);
    answer.reject(daemonError('reminder_not_open', 'The reminder is skipped'));

    const form = await findLogForm(manual);
    expect(
      await findAlertWithText(
        'Couldn’t log it for the 10:00 reminder. The reminder is skipped. You can log it without the reminder.',
        form,
      ),
    ).toBeInTheDocument();
    expect(logFields(form).note()).toHaveValue('ok');
    expect(logStatusLines(closedFor1000)).toEqual([]);
  });

  it('keeps the offer open when the state that shows the reminder resolved arrives after the 409', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    daemon.api.logEntries.mockRejectedValue(
      daemonError('reminder_not_open', 'The reminder is done'),
    );
    await renderToday(daemon);
    await user.click(cardLogOther());
    await user.click(logFields(logForm(forOpenReminder)).submit());
    const form = await findLogForm(manual);

    await resolvedElsewhere(daemon, noneOpen);

    expect(logForm(manual)).toBe(form);
    expect(
      logFields(form).submit('Log without the reminder'),
    ).toBeInTheDocument();
    expect(logStatusLines(closedFor1000)).toEqual([]);
  });

  it('closes with the notice when the reminder went while the log failed for another reason', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    const answer = deferred<PostEntriesResponse>();
    daemon.api.logEntries.mockReturnValue(answer.promise);
    await renderToday(daemon);
    await user.click(cardLogOther());
    await user.click(logFields(logForm(forOpenReminder)).submit());

    await resolvedElsewhere(daemon, noneOpen);
    answer.reject(daemonUnreachable());

    await waitFor(() => {
      expect(logStatusLine(closedFor1000)).toBeInTheDocument();
    });
    expect(openLogForms()).toEqual([]);
  });
});

describe('Cancel and Escape (AC 7)', () => {
  it.each([
    {
      opener: 'the Log button',
      open: () => manualLogButton(),
      heading: manual,
    },
    {
      opener: 'the card’s Log other…',
      open: () => cardLogOther(),
      heading: forOpenReminder,
    },
    {
      opener: 'a missed item’s Log other…',
      open: () => button('Log other…, 10:32 reminder'),
      heading: forMissedReminder,
    },
  ])(
    'closes the form with Cancel, sends nothing and returns focus to $opener',
    async ({ open, heading }) => {
      const user = userEvent.setup();
      const daemon = fakeDaemon({ state: pending, missed: [pushUpsAt1032] });
      await renderToday(daemon);
      await user.click(open());

      await user.click(logFields(logForm(heading)).cancel());

      expect(openLogForms()).toEqual([]);
      expect(open()).toHaveFocus();
      expect(daemon.api.logEntries).not.toHaveBeenCalled();
    },
  );

  it.each([
    { field: 'exercise' },
    { field: 'amount' },
    { field: 'note' },
    { field: 'submit' },
  ] as const)(
    'closes the form with Escape in $field and returns focus to the opener',
    async ({ field }) => {
      const user = userEvent.setup();
      const daemon = fakeDaemon({ state: pending });
      await renderToday(daemon);
      await user.click(cardLogOther());
      logFields(logForm(forOpenReminder))[field]().focus();

      await user.keyboard('{Escape}');

      expect(openLogForms()).toEqual([]);
      expect(cardLogOther()).toHaveFocus();
      expect(daemon.api.logEntries).not.toHaveBeenCalled();
    },
  );

  it('returns focus to the Log button after Cancel on a form opened by openLogForm', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    await renderToday(daemon);
    await daemon.sendOpenLogForm(OPEN_REMINDER_ID);
    const form = await findLogForm(forOpenReminder);

    await user.click(logFields(form).cancel());

    expect(manualLogButton()).toHaveFocus();
  });

  it.each([
    {
      opener: 'the card’s Log other…',
      reminderId: OPEN_REMINDER_ID,
      press: () => cardLogOther(),
      heading: forOpenReminder,
    },
    {
      opener: 'a missed item’s Log other…',
      reminderId: pushUpsAt1032.id,
      press: () => button('Log other…, 10:32 reminder'),
      heading: forMissedReminder,
    },
  ])(
    'returns focus to $opener after Cancel when it was pressed on the form openLogForm opened for its reminder',
    async ({ reminderId, press, heading }) => {
      const user = userEvent.setup();
      const daemon = fakeDaemon({ state: pending, missed: [pushUpsAt1032] });
      await renderToday(daemon);
      await daemon.sendOpenLogForm(reminderId);
      await findLogForm(heading);
      await user.click(press());

      await user.click(logFields(logForm(heading)).cancel());

      expect(openLogForms()).toEqual([]);
      expect(press()).toHaveFocus();
    },
  );

  it('returns focus to the Log button when the opener is gone', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    await renderToday(daemon);
    await user.click(cardLogOther());
    await resolvedElsewhere(daemon, noneOpen, [
      { ...openAt1000, status: 'missed', missedAt: isoFromLocalTime(10, 15) },
    ]);
    const form = logForm(forOpenReminder);

    await user.click(logFields(form).cancel());

    expect(manualLogButton()).toHaveFocus();
  });

  it('closes the form with Escape after a failed submit', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ state: pending });
    daemon.api.logEntries.mockRejectedValue(daemonUnreachable());
    await renderToday(daemon);
    await user.click(cardLogOther());
    await user.click(logFields(logForm(forOpenReminder)).submit());
    await waitFor(() => {
      expect(alertTexts(logForm(forOpenReminder))).toHaveLength(1);
    });

    await user.keyboard('{Escape}');

    expect(openLogForms()).toEqual([]);
    expect(cardLogOther()).toHaveFocus();
  });

  it('closes the form with Cancel in the no-exercise state and returns focus to the Log button', async () => {
    const user = userEvent.setup();
    await renderToday(
      fakeDaemon({ exercises: [exerciseWith({ active: false })] }),
    );
    await user.click(manualLogButton());

    await user.click(logFields(logForm(manual)).cancel());

    expect(openLogForms()).toEqual([]);
    expect(manualLogButton()).toHaveFocus();
  });

  it('keeps no confirmation or notice after Cancel', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon());
    await user.click(manualLogButton());

    await user.click(logFields(logForm(manual)).cancel());

    expect(logStatusLines(ANY_LOG_STATUS)).toEqual([]);
  });
});

describe('Log form keyboard order (AC 8)', () => {
  it('tabs through Exercise, Amount, Sets, Time, Note, Log and Cancel', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon());
    await user.click(manualLogButton());
    const fields = logFields(logForm(manual));
    expect(fields.exercise()).toHaveFocus();

    for (const next of [
      fields.amount,
      fields.sets,
      fields.time,
      fields.note,
      () => fields.submit(),
      fields.cancel,
    ]) {
      await user.tab();
      expect(next()).toHaveFocus();
    }
  });

  it('puts the log place between the card and the pause control', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon({ state: pending }));
    cardLogOther().focus();

    await user.tab();

    expect(manualLogButton()).toHaveFocus();
    await user.tab();
    expect(pauseSection().contains(document.activeElement)).toBe(true);
  });
});

describe('Data shows as text only (AC 8, SR-23)', () => {
  const markup = '<img src=x onerror=alert(1)>Push';

  it('shows an exercise name with markup as text in the options and the confirmation', async () => {
    const user = userEvent.setup();
    await renderToday(
      fakeDaemon({ exercises: [exerciseWith({ name: markup })] }),
    );
    await user.click(manualLogButton());
    const fields = logFields(logForm(manual));

    expect(
      within(fields.exercise()).getByRole('option', { name: markup }),
    ).toBeInTheDocument();
    await user.type(fields.amount(), '20');
    await user.click(fields.submit());

    await waitFor(() => {
      expect(logStatusLine(`Logged ${markup}: 20 reps.`)).toBeInTheDocument();
    });
    expect(document.querySelector('img')).toBeNull();
  });

  it('shows a daemon message with markup as text', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    daemon.api.logEntries.mockRejectedValue(
      daemonError('limit_reached', '<b>full</b>'),
    );
    await renderToday(daemon);
    await user.click(manualLogButton());
    const fields = logFields(logForm(manual));
    await user.type(fields.amount(), '20');

    await user.click(fields.submit());

    expect(
      await findAlertWithText('Couldn’t log it. <b>full</b>.', logForm(manual)),
    ).toBeInTheDocument();
    expect(document.querySelector('b')).toBeNull();
  });
});
