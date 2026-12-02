import { cleanup, screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  PostEntriesResponse,
  Reminder,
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
  findAlertWithText,
  isBusy,
} from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from '../../helpers/renderToday';
import {
  NEW_ENTRY_ID,
  OPEN_REMINDER_ID,
  MISSED_REMINDER_ID,
  PLANK_ID,
  PUSH_UPS_ID,
  isoFromLocalTime,
  localMoment,
  missedReminderWith,
  reminderWith,
  stateWith,
} from '../../helpers/state';

// It is 11:00. The open reminder was scheduled at 10:00 and fired at
// 10:02:40, the missed one at 10:32.
const openAt1000 = reminderWith({
  fireTime: new Date(2026, 10, 19, 10, 2, 40).toISOString(),
  firedAt: new Date(2026, 10, 19, 10, 2, 40).toISOString(),
});
const pushUpsAt1032 = missedReminderWith({});

const forOpenReminder = 'Log for the 10:00 reminder';
const forMissedReminder = 'Log for the 10:32 reminder';
const manual = 'Log an exercise';

function withOpen(reminder: Reminder = openAt1000): FakeDaemon {
  return fakeDaemon({
    state: stateWith({ openReminder: reminder, nextDueAt: null }),
  });
}

function button(name: string): HTMLElement {
  return screen.getByRole('button', { name });
}

async function openManual(user: ReturnType<typeof userEvent.setup>) {
  await user.click(manualLogButton());
  return logFields(logForm(manual));
}

async function openForReminder(user: ReturnType<typeof userEvent.setup>) {
  await user.click(button('Log other…'));
  return logFields(logForm(forOpenReminder));
}

async function replaceValue(
  user: ReturnType<typeof userEvent.setup>,
  field: HTMLElement,
  value: string,
): Promise<void> {
  await user.clear(field);
  if (value !== '') await user.type(field, value);
}

function errorOf(field: HTMLElement): string | null {
  const ids = (field.getAttribute('aria-describedby') ?? '').split(' ');
  const line = ids
    .map((id) => document.getElementById(id))
    .find((element) => element?.textContent.trim().startsWith('Error:'));
  return line ? line.textContent.replace(/\s+/g, ' ').trim() : null;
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

describe('What the log form sends (AC 5)', () => {
  it('sends one entry with the reminder’s id and no time when the time was left as it opened', async () => {
    const user = userEvent.setup();
    const daemon = withOpen();
    await renderToday(daemon);
    const fields = await openForReminder(user);

    await user.click(fields.submit());

    expect(daemon.api.logEntries).toHaveBeenCalledOnce();
    expect(daemon.api.logEntries).toHaveBeenCalledWith({
      entries: [{ exerciseId: PUSH_UPS_ID, amount: 15 }],
      reminderId: OPEN_REMINDER_ID,
    });
  });

  it('sends a manual log without a reminder id', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.type(fields.amount(), '20');

    await user.click(fields.submit());

    expect(daemon.api.logEntries).toHaveBeenCalledWith({
      entries: [{ exerciseId: PUSH_UPS_ID, amount: 20 }],
    });
  });

  it('sends the chosen exercise, amount, sets and the note trimmed', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.selectOptions(fields.exercise(), 'Plank');
    await user.type(fields.amount(), '60');
    await user.type(fields.sets(), '3');
    await user.type(fields.note(), '  felt strong  ');

    await user.click(fields.submit());

    expect(daemon.api.logEntries).toHaveBeenCalledWith({
      entries: [
        { exerciseId: PLANK_ID, amount: 60, sets: 3, note: 'felt strong' },
      ],
    });
  });

  it('leaves out a note of spaces only', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.type(fields.amount(), '20');
    await user.type(fields.note(), '   ');

    await user.click(fields.submit());

    expect(daemon.api.logEntries).toHaveBeenCalledWith({
      entries: [{ exerciseId: PUSH_UPS_ID, amount: 20 }],
    });
  });

  it('sends a changed time as today’s local time in UTC', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.type(fields.amount(), '20');
    await replaceValue(user, fields.time(), '09:15');

    await user.click(fields.submit());

    expect(daemon.api.logEntries).toHaveBeenCalledWith({
      entries: [
        { exerciseId: PUSH_UPS_ID, amount: 20, at: isoFromLocalTime(9, 15) },
      ],
    });
  });

  it('sends no time when the time field was emptied', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.type(fields.amount(), '20');
    await user.clear(fields.time());

    await user.click(fields.submit());

    expect(daemon.api.logEntries).toHaveBeenCalledWith({
      entries: [{ exerciseId: PUSH_UPS_ID, amount: 20 }],
    });
  });

  it('sends the time the form opened with once the clock has moved on, only if the user changed it', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.type(fields.amount(), '20');
    vi.setSystemTime(localMoment(11, 3));

    await user.click(fields.submit());

    expect(daemon.api.logEntries).toHaveBeenCalledWith({
      entries: [{ exerciseId: PUSH_UPS_ID, amount: 20 }],
    });
  });

  it('sends the reminder’s fire time itself for its fire time’s minute (UI draft Q6)', async () => {
    const user = userEvent.setup();
    const daemon = withOpen();
    await renderToday(daemon);
    const fields = await openForReminder(user);
    await replaceValue(user, fields.time(), '10:02');

    await user.click(fields.submit());

    expect(daemon.api.logEntries).toHaveBeenCalledWith({
      entries: [
        { exerciseId: PUSH_UPS_ID, amount: 15, at: openAt1000.fireTime },
      ],
      reminderId: OPEN_REMINDER_ID,
    });
  });

  it('submits with Enter in a field', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    await renderToday(daemon);
    const fields = await openManual(user);

    await user.type(fields.amount(), '20{Enter}');

    expect(daemon.api.logEntries).toHaveBeenCalledOnce();
  });
});

describe('After a log is stored (AC 5)', () => {
  it('closes the form, shows the confirmation line, announces it and gives focus to the Log button', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.type(fields.amount(), '20');

    await user.click(fields.submit());

    const confirmation = 'Logged Push-ups: 20 reps.';
    await waitFor(() => {
      expect(logStatusLine(confirmation)).toBeInTheDocument();
    });
    expect(openLogForms()).toEqual([]);
    expect(announcer()).toHaveTextContent(confirmation);
    expect(manualLogButton()).toHaveFocus();
  });

  it('refetches the state and today’s missed reminders', async () => {
    const user = userEvent.setup();
    const daemon = withOpen();
    await renderToday(daemon);
    const fields = await openForReminder(user);
    const stateFetches = daemon.api.getState.mock.calls.length;
    const missedFetches = daemon.api.getMissedReminders.mock.calls.length;

    await user.click(fields.submit());

    await waitFor(() => {
      expect(daemon.api.getState.mock.calls.length).toBe(stateFetches + 1);
    });
    expect(daemon.api.getMissedReminders.mock.calls.length).toBe(
      missedFetches + 1,
    );
  });

  it('shows what the refetched state says: the card is gone once its reminder is logged', async () => {
    const user = userEvent.setup();
    const daemon = withOpen();
    await renderToday(daemon);
    const fields = await openForReminder(user);
    daemon.changeOnWrite(() => {
      daemon.state = stateWith({ nextDueAt: isoFromLocalTime(12, 0) });
    });

    await user.click(fields.submit());

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Next reminder at 12:00',
      }),
    ).toBeInTheDocument();
  });

  it.each([
    {
      case: 'a manual log with the time changed',
      open: 'manual',
      time: '09:15',
      text: 'Logged Push-ups: 20 reps at 09:15.',
    },
    {
      case: 'a log for a reminder',
      open: 'missed',
      time: null,
      text: 'Logged Push-ups: 20 reps for the 10:32 reminder.',
    },
    {
      case: 'a log for a reminder with the time changed',
      open: 'missed',
      time: '10:35',
      text: 'Logged Push-ups: 20 reps at 10:35 for the 10:32 reminder.',
    },
  ] as const)('confirms $case as "$text"', async ({ open, time, text }) => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ missed: [pushUpsAt1032] });
    await renderToday(daemon);
    if (open === 'manual') await user.click(manualLogButton());
    else await user.click(button('Log other…, 10:32 reminder'));
    const fields = logFields(
      logForm(open === 'manual' ? manual : forMissedReminder),
    );
    await replaceValue(user, fields.amount(), '20');
    if (time) await replaceValue(user, fields.time(), time);

    await user.click(fields.submit());

    await waitFor(() => {
      expect(logStatusLine(text)).toBeInTheDocument();
    });
    expect(announcer()).toHaveTextContent(text);
  });

  it('confirms a manual log that resolved the open reminder (FR-6) by naming it', async () => {
    const user = userEvent.setup();
    const daemon = withOpen();
    await renderToday(daemon);
    daemon.api.logEntries.mockResolvedValue({
      entries: [
        {
          id: NEW_ENTRY_ID,
          exerciseId: PUSH_UPS_ID,
          amount: 20,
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
    const fields = await openManual(user);
    await replaceValue(user, fields.amount(), '20');

    await user.click(fields.submit());

    const text = 'Logged Push-ups: 20 reps. It counts for the 10:00 reminder.';
    await waitFor(() => {
      expect(logStatusLine(text)).toBeInTheDocument();
    });
    expect(announcer()).toHaveTextContent(text);
  });

  it('writes one rep and one second in the singular', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.selectOptions(fields.exercise(), 'Plank');
    await user.type(fields.amount(), '1');

    await user.click(fields.submit());

    await waitFor(() => {
      expect(logStatusLine('Logged Plank: 1 second.')).toBeInTheDocument();
    });
  });

  it('keeps the confirmation line until the next form opens (UI draft Q10)', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.type(fields.amount(), '20');
    await user.click(fields.submit());
    const confirmation = 'Logged Push-ups: 20 reps.';
    await waitFor(() => {
      expect(logStatusLine(confirmation)).toBeInTheDocument();
    });

    await daemon.sendState(stateWith({ nextDueAt: isoFromLocalTime(12, 0) }));
    expect(logStatusLine(confirmation)).toBeInTheDocument();

    await user.click(manualLogButton());

    expect(logStatusLines(confirmation)).toEqual([]);
  });
});

describe('Log form while the log is sent (AC 5)', () => {
  it('marks the form busy and its buttons aria-disabled, so a second click sends nothing', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    const answer = deferred<PostEntriesResponse>();
    daemon.api.logEntries.mockReturnValue(answer.promise);
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.type(fields.amount(), '20');

    await user.click(fields.submit());
    await user.click(fields.submit());

    const form = logForm(manual);
    expect(isBusy(form)).toBe(true);
    expect(fields.submit()).toHaveAttribute('aria-disabled', 'true');
    expect(fields.cancel()).toHaveAttribute('aria-disabled', 'true');
    expect(fields.submit()).toHaveFocus();
    expect(fields.amount()).toHaveValue(20);
    expect(daemon.api.logEntries).toHaveBeenCalledOnce();
  });

  it('ignores Cancel and Escape while the log is sent', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    const answer = deferred<PostEntriesResponse>();
    daemon.api.logEntries.mockReturnValue(answer.promise);
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.type(fields.amount(), '20');
    await user.click(fields.submit());

    await user.keyboard('{Escape}');
    await user.click(fields.cancel());

    expect(logForm(manual)).toBeInTheDocument();
  });
});

// A form being sent is not replaced; the opener waits until the answer
// arrives (product owner, 2026-12-02).
describe.each([
  {
    opener: 'a missed item’s Log other…',
    open: async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(button('Log other…, 10:32 reminder'));
    },
  },
  {
    opener: 'an openLogForm for another reminder',
    open: async (
      _user: ReturnType<typeof userEvent.setup>,
      daemon: FakeDaemon,
    ) => {
      await daemon.sendOpenLogForm(MISSED_REMINDER_ID);
    },
  },
])('$opener while a reminder’s log is sent (AC 1, 6)', ({ open }) => {
  async function sendingForOpenReminder() {
    const user = userEvent.setup();
    const daemon = fakeDaemon({
      state: stateWith({ openReminder: openAt1000, nextDueAt: null }),
      missed: [pushUpsAt1032],
    });
    const answer = deferred<PostEntriesResponse>();
    daemon.api.logEntries.mockReturnValue(answer.promise);
    await renderToday(daemon);
    const fields = await openForReminder(user);
    await user.type(fields.note(), 'ok');
    await user.click(fields.submit());
    return { user, daemon, answer };
  }

  it('does not replace the form being sent', async () => {
    const { user, daemon } = await sendingForOpenReminder();

    await open(user, daemon);

    const form = logForm(forOpenReminder);
    expect(openLogForms()).toEqual([form]);
    expect(isBusy(form)).toBe(true);
    expect(logFields(form).note()).toHaveValue('ok');
  });

  // The open request is dropped, not queued (team lead, 2026-12-02).
  it('closes the sent form with its confirmation on 201 and opens no other form', async () => {
    const { user, daemon, answer } = await sendingForOpenReminder();
    await open(user, daemon);

    answer.resolve({
      entries: [
        {
          id: NEW_ENTRY_ID,
          exerciseId: PUSH_UPS_ID,
          amount: 15,
          at: isoFromLocalTime(11, 0),
          note: 'ok',
          reminderId: OPEN_REMINDER_ID,
        },
      ],
      reminder: {
        ...openAt1000,
        status: 'done',
        resolvedAt: isoFromLocalTime(11, 0),
      },
    });

    await waitFor(() => {
      expect(
        logStatusLine('Logged Push-ups: 15 reps for the 10:00 reminder.'),
      ).toBeInTheDocument();
    });
    expect(openLogForms()).toEqual([]);
    expect(manualLogButton()).toBeInTheDocument();
  });

  it.each([
    {
      case: 'a 500',
      error: daemonError('internal_error', 'Something went wrong.'),
      text: 'Couldn’t log it. Something went wrong.',
    },
    {
      case: 'a network failure',
      error: daemonUnreachable(),
      text: 'Couldn’t log it. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    },
  ])(
    'shows $case above the form that was sent, with its input kept',
    async ({ error, text }) => {
      const { user, daemon, answer } = await sendingForOpenReminder();
      await open(user, daemon);

      answer.reject(error);

      const form = logForm(forOpenReminder);
      expect(await findAlertWithText(text, form)).toBeInTheDocument();
      expect(openLogForms()).toEqual([form]);
      expect(logFields(form).note()).toHaveValue('ok');
      expect(isBusy(form)).toBe(false);
    },
  );
});

describe('Log form input checks before sending (AC 4)', () => {
  it.each(['', '0', '10001', '1.5'])(
    'refuses the amount "%s" without sending',
    async (amount) => {
      const user = userEvent.setup();
      const daemon = fakeDaemon();
      await renderToday(daemon);
      const fields = await openManual(user);
      await replaceValue(user, fields.amount(), amount);

      await user.click(fields.submit());

      expect(errorOf(fields.amount())).toBe(
        'Error: Enter a whole number from 1 to 10000.',
      );
      expect(fields.amount()).toHaveAttribute('aria-invalid', 'true');
      expect(fields.amount()).toHaveFocus();
      expect(daemon.api.logEntries).not.toHaveBeenCalled();
    },
  );

  it.each(['1', '10000'])('accepts the amount %s', async (amount) => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    await renderToday(daemon);
    const fields = await openManual(user);
    await replaceValue(user, fields.amount(), amount);

    await user.click(fields.submit());

    expect(daemon.api.logEntries).toHaveBeenCalledWith({
      entries: [{ exerciseId: PUSH_UPS_ID, amount: Number(amount) }],
    });
  });

  it.each(['0', '101', '2.5'])(
    'refuses the sets "%s" without sending',
    async (sets) => {
      const user = userEvent.setup();
      const daemon = fakeDaemon();
      await renderToday(daemon);
      const fields = await openManual(user);
      await user.type(fields.amount(), '20');
      await user.type(fields.sets(), sets);

      await user.click(fields.submit());

      expect(errorOf(fields.sets())).toBe(
        'Error: Enter a whole number from 1 to 100, or leave it empty.',
      );
      expect(fields.sets()).toHaveFocus();
      expect(daemon.api.logEntries).not.toHaveBeenCalled();
    },
  );

  it('accepts 100 sets', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.type(fields.amount(), '20');
    await user.type(fields.sets(), '100');

    await user.click(fields.submit());

    expect(daemon.api.logEntries).toHaveBeenCalledWith({
      entries: [{ exerciseId: PUSH_UPS_ID, amount: 20, sets: 100 }],
    });
  });

  it('refuses a time after the current minute, naming now', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.type(fields.amount(), '20');
    await replaceValue(user, fields.time(), '11:01');

    await user.click(fields.submit());

    expect(errorOf(fields.time())).toBe(
      'Error: Enter a time no later than now, 11:00.',
    );
    expect(fields.time()).toHaveFocus();
    expect(daemon.api.logEntries).not.toHaveBeenCalled();
  });

  it('accepts the current minute', async () => {
    const user = userEvent.setup();
    vi.setSystemTime(localMoment(10, 59, 30));
    const daemon = fakeDaemon();
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.type(fields.amount(), '20');
    vi.setSystemTime(localMoment(11, 0, 30));
    await replaceValue(user, fields.time(), '11:00');

    await user.click(fields.submit());

    expect(daemon.api.logEntries).toHaveBeenCalledWith({
      entries: [
        { exerciseId: PUSH_UPS_ID, amount: 20, at: isoFromLocalTime(11, 0) },
      ],
    });
  });

  it('refuses a time before the reminder’s fire time minute (A22)', async () => {
    const user = userEvent.setup();
    const daemon = withOpen();
    await renderToday(daemon);
    const fields = await openForReminder(user);
    await replaceValue(user, fields.time(), '10:01');

    await user.click(fields.submit());

    expect(errorOf(fields.time())).toBe(
      'Error: Enter 10:02 or later. The reminder came at 10:02.',
    );
    expect(fields.time()).toHaveFocus();
    expect(daemon.api.logEntries).not.toHaveBeenCalled();
  });

  it('allows any earlier time today in a manual form', async () => {
    const user = userEvent.setup();
    const daemon = withOpen();
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.type(fields.amount(), '20');
    await replaceValue(user, fields.time(), '08:00');

    await user.click(fields.submit());

    expect(daemon.api.logEntries).toHaveBeenCalledWith({
      entries: [
        { exerciseId: PUSH_UPS_ID, amount: 20, at: isoFromLocalTime(8, 0) },
      ],
    });
  });

  it.each([
    { case: 'a tab', note: 'felt\tgood' },
    { case: 'another control character', note: 'felt\u0007good' },
    { case: 'a C1 control character', note: 'felt\u0085good' },
  ])('refuses a note with $case (A32)', async ({ note }) => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.type(fields.amount(), '20');
    await user.click(fields.note());
    await user.paste(note);

    await user.click(fields.submit());

    expect(errorOf(fields.note())).toBe(
      'Error: Remove the tab or other control character.',
    );
    expect(fields.note()).toHaveFocus();
    expect(daemon.api.logEntries).not.toHaveBeenCalled();
  });

  it('shows every invalid field’s error and focuses the first in form order', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.type(fields.sets(), '0');
    await replaceValue(user, fields.time(), '11:30');

    await user.click(fields.submit());

    expect(errorOf(fields.amount())).toBe(
      'Error: Enter a whole number from 1 to 10000.',
    );
    expect(errorOf(fields.sets())).toBe(
      'Error: Enter a whole number from 1 to 100, or leave it empty.',
    );
    expect(errorOf(fields.time())).toBe(
      'Error: Enter a time no later than now, 11:00.',
    );
    expect(fields.amount()).toHaveFocus();
  });

  it('clears a field’s error when that field changes, and only that one', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.type(fields.sets(), '0');
    await user.click(fields.submit());

    await user.type(fields.amount(), '2');

    expect(errorOf(fields.amount())).toBeNull();
    expect(fields.amount()).not.toHaveAttribute('aria-invalid');
    expect(errorOf(fields.sets())).toBe(
      'Error: Enter a whole number from 1 to 100, or leave it empty.',
    );
  });

  it('refuses an exercise archived while the form is open, keeping it chosen (UI draft Q12)', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.type(fields.amount(), '20');

    daemon.exercises = daemon.exercises.map((exercise) =>
      exercise.id === PUSH_UPS_ID ? { ...exercise, active: false } : exercise,
    );
    await daemon.sendChanged('exercises');
    await waitFor(() => {
      expect(daemon.api.getExercises).toHaveBeenCalledTimes(2);
    });

    expect(fields.exercise()).toHaveDisplayValue('Push-ups');
    await user.click(fields.submit());

    expect(errorOf(fields.exercise())).toBe(
      'Error: This exercise is archived. Choose another one.',
    );
    expect(fields.exercise()).toHaveFocus();
    expect(daemon.api.logEntries).not.toHaveBeenCalled();
  });
});

describe('Errors from the daemon (AC 6)', () => {
  it.each([
    {
      field: 'exercise',
      message: 'entries.0.exerciseId must be a UUID',
      text: 'Error: Exercise must be a UUID.',
    },
    {
      field: 'amount',
      message: 'entries.0.amount must be at most 10000',
      text: 'Error: Amount must be at most 10000.',
    },
    {
      field: 'sets',
      message: 'entries.0.sets must be at most 100',
      text: 'Error: Sets must be at most 100.',
    },
    {
      field: 'time',
      message: 'entries.0.at must not be in the future',
      text: 'Error: Time must not be in the future.',
    },
    {
      field: 'note',
      message: 'entries.0.note must not contain control characters',
      text: 'Error: Note must not contain control characters.',
    },
  ] as const)(
    'shows invalid_request for entries.0 at $field with the field’s label (UI draft Q13)',
    async ({ field, message, text }) => {
      const user = userEvent.setup();
      const daemon = fakeDaemon();
      daemon.api.logEntries.mockRejectedValue(
        daemonError('invalid_request', message),
      );
      await renderToday(daemon);
      const fields = await openManual(user);
      await user.type(fields.amount(), '20');
      await user.type(fields.sets(), '2');
      await user.type(fields.note(), 'ok');

      await user.click(fields.submit());

      await waitFor(() => {
        expect(errorOf(fields[field]())).toBe(text);
      });
      expect(fields[field]()).toHaveAttribute('aria-invalid', 'true');
      expect(fields[field]()).toHaveFocus();
      expect(alertTexts(logForm(manual))).toEqual([]);
      expect(fields.amount()).toHaveValue(20);
      expect(fields.note()).toHaveValue('ok');
    },
  );

  it('shows the daemon’s fire-time refusal at Time', async () => {
    const user = userEvent.setup();
    const daemon = withOpen();
    daemon.api.logEntries.mockRejectedValue(
      daemonError(
        'invalid_request',
        "entries.0.at must not be before the reminder's fire time",
      ),
    );
    await renderToday(daemon);
    const fields = await openForReminder(user);

    await user.click(fields.submit());

    await waitFor(() => {
      expect(errorOf(fields.time())).toBe(
        "Error: Time must not be before the reminder's fire time.",
      );
    });
  });

  it.each([
    {
      code: 'unknown_exercise',
      message: 'No exercise has this id',
      text: 'Error: This exercise no longer exists. Choose another one.',
    },
    {
      code: 'exercise_archived',
      message: 'The exercise is archived',
      text: 'Error: This exercise is archived. Choose another one.',
    },
  ] as const)(
    'shows $code at Exercise and keeps the input',
    async ({ code, message, text }) => {
      const user = userEvent.setup();
      const daemon = fakeDaemon();
      daemon.api.logEntries.mockRejectedValue(daemonError(code, message));
      await renderToday(daemon);
      const fields = await openManual(user);
      await user.type(fields.amount(), '20');

      await user.click(fields.submit());

      await waitFor(() => {
        expect(errorOf(fields.exercise())).toBe(text);
      });
      expect(fields.exercise()).toHaveFocus();
      expect(fields.exercise()).toHaveDisplayValue('Push-ups');
      expect(fields.amount()).toHaveValue(20);
    },
  );

  it.each([
    {
      case: 'invalid_request for another field',
      error: daemonError(
        'invalid_request',
        'entries must contain at least 1 item',
      ),
      text: 'Couldn’t log it. entries must contain at least 1 item.',
    },
    {
      case: 'limit_reached',
      error: daemonError(
        'limit_reached',
        'At most 50000 entries can be stored',
      ),
      text: 'Couldn’t log it. At most 50000 entries can be stored.',
    },
    {
      case: 'not_found',
      error: daemonError('not_found', 'No such reminder'),
      text: 'Couldn’t log it. No such reminder.',
    },
    {
      case: 'storage_error',
      error: daemonError(
        'storage_error',
        'The data could not be saved; nothing changed',
      ),
      text: 'Couldn’t log it. The data could not be saved; nothing changed.',
    },
    {
      case: 'internal_error',
      error: daemonError('internal_error', 'Something went wrong.'),
      text: 'Couldn’t log it. Something went wrong.',
    },
    {
      case: 'a network failure',
      error: daemonUnreachable(),
      text: 'Couldn’t log it. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    },
    {
      case: 'an answer that breaks the contract',
      error: answerUnreadable(),
      text: 'Couldn’t log it. The daemon’s answer could not be read. Reload the page; if it happens again, update DeskReps.',
    },
  ])(
    'shows $case above the form, keeps the input and focus on Log',
    async ({ error, text }) => {
      const user = userEvent.setup();
      const daemon = fakeDaemon();
      daemon.api.logEntries.mockRejectedValue(error);
      await renderToday(daemon);
      const fields = await openManual(user);
      await user.type(fields.amount(), '20');
      await user.type(fields.note(), 'ok');

      await user.click(fields.submit());

      const form = logForm(manual);
      expect(await findAlertWithText(text, form)).toBeInTheDocument();
      expect(alertTexts(form)).toEqual([text]);
      expect(fields.submit()).toHaveFocus();
      expect(fields.amount()).toHaveValue(20);
      expect(fields.note()).toHaveValue('ok');
      expect(isBusy(form)).toBe(false);
    },
  );

  it('places the alert below the heading and above the fields', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    daemon.api.logEntries.mockRejectedValue(daemonUnreachable());
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.type(fields.amount(), '20');

    await user.click(fields.submit());

    const form = logForm(manual);
    const [alert] = await within(form).findAllByRole('alert');
    const heading = within(form).getByRole('heading', { level: 2 });
    expect(
      heading.compareDocumentPosition(alert ?? heading) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      (alert ?? fields.exercise()).compareDocumentPosition(fields.exercise()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('sends again after a failure and clears the alert on success', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon();
    daemon.api.logEntries.mockRejectedValueOnce(daemonUnreachable());
    await renderToday(daemon);
    const fields = await openManual(user);
    await user.type(fields.amount(), '20');
    await user.click(fields.submit());
    await findAlertWithText(
      'Couldn’t log it. Can’t reach the daemon. Check that DeskReps is running, then try again.',
      logForm(manual),
    );

    await user.click(fields.submit());

    await waitFor(() => {
      expect(logStatusLine('Logged Push-ups: 20 reps.')).toBeInTheDocument();
    });
    expect(daemon.api.logEntries).toHaveBeenCalledTimes(2);
  });
});

describe('Offer to log without the reminder after reminder_not_open (AC 6)', () => {
  async function refusedForReminder(user: ReturnType<typeof userEvent.setup>) {
    const daemon = fakeDaemon({ missed: [pushUpsAt1032] });
    daemon.api.logEntries.mockRejectedValueOnce(
      daemonError('reminder_not_open', 'The reminder is done'),
    );
    await renderToday(daemon);
    await user.click(button('Log other…, 10:32 reminder'));
    const fields = logFields(logForm(forMissedReminder));
    await replaceValue(user, fields.amount(), '20');
    await user.type(fields.sets(), '2');
    await user.type(fields.note(), 'ok');
    await user.click(fields.submit());
    return daemon;
  }

  const offerText =
    'Couldn’t log it for the 10:32 reminder. The reminder is done. You can log it without the reminder.';

  it('says the reminder was resolved and turns the form into a manual one with the input kept', async () => {
    const user = userEvent.setup();
    await refusedForReminder(user);

    const form = await screen.findByRole('region', { name: manual });
    expect(await findAlertWithText(offerText, form)).toBeInTheDocument();
    const fields = logFields(form);
    expect(fields.submit('Log without the reminder')).toHaveFocus();
    expect(fields.cancel()).toBeInTheDocument();
    expect(fields.exercise()).toHaveDisplayValue('Push-ups');
    expect(fields.amount()).toHaveValue(20);
    expect(fields.sets()).toHaveValue(2);
    expect(fields.note()).toHaveValue('ok');
    expect(fields.time()).toHaveAccessibleDescription(
      'Today, up to now. Left unchanged, it logs the moment you submit.',
    );
  });

  it('sends the same entry without the reminder id from Log without the reminder', async () => {
    const user = userEvent.setup();
    const daemon = await refusedForReminder(user);
    const form = await screen.findByRole('region', { name: manual });

    await user.click(logFields(form).submit('Log without the reminder'));

    expect(daemon.api.logEntries).toHaveBeenCalledTimes(2);
    expect(daemon.api.logEntries).toHaveBeenNthCalledWith(1, {
      entries: [{ exerciseId: PUSH_UPS_ID, amount: 20, sets: 2, note: 'ok' }],
      reminderId: MISSED_REMINDER_ID,
    });
    expect(daemon.api.logEntries).toHaveBeenLastCalledWith({
      entries: [{ exerciseId: PUSH_UPS_ID, amount: 20, sets: 2, note: 'ok' }],
    });
    await waitFor(() => {
      expect(logStatusLine('Logged Push-ups: 20 reps.')).toBeInTheDocument();
    });
  });

  it('drops the fire-time check once the form is manual', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ missed: [pushUpsAt1032] });
    daemon.api.logEntries.mockRejectedValueOnce(
      daemonError('reminder_not_open', 'The reminder is skipped'),
    );
    await renderToday(daemon);
    await user.click(button('Log other…, 10:32 reminder'));
    const fields = logFields(logForm(forMissedReminder));
    await user.click(fields.submit());
    const form = await screen.findByRole('region', { name: manual });
    const manualFields = logFields(form);
    await replaceValue(user, manualFields.time(), '09:00');

    await user.click(manualFields.submit('Log without the reminder'));

    expect(daemon.api.logEntries).toHaveBeenLastCalledWith({
      entries: [
        { exerciseId: PUSH_UPS_ID, amount: 15, at: isoFromLocalTime(9, 0) },
      ],
    });
  });
});
