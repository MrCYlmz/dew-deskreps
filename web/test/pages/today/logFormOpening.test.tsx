import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Reminder, StateResponse } from '../../../../src/api/contract';
import { App } from '../../../src/App';
import {
  pullUps,
  renderExercises,
  resetRoute,
  wallSit,
} from '../../helpers/exercises';
import {
  deferred,
  fakeDaemon,
  type FakeDaemon,
} from '../../helpers/fakeApiClient';
import {
  findLogForm,
  logFields,
  logForm,
  logStatusLine,
  manualLogButton,
  openLogForms,
  optionNames,
  queryManualLogButton,
  resetTabVisibility,
  setTabVisibility,
} from '../../helpers/logForm';
import { announcer, cardRegion, pauseSection } from '../../helpers/queries';
import {
  faviconHref,
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from '../../helpers/renderToday';
import {
  DELETED_EXERCISE_ID,
  MISSED_REMINDER_ID,
  OPEN_REMINDER_ID,
  OTHER_MISSED_REMINDER_ID,
  PLANK_ID,
  PULL_UPS_ID,
  WALL_SIT_ID,
  isoFromLocalTime,
  localMoment,
  missedReminderWith,
  plank,
  pushUps,
  reminderWith,
  stateWith,
} from '../../helpers/state';

// The open reminder was scheduled and fired at 10:00, the missed one at 10:32;
// it is 11:00 now.
const pushUpsAt1032 = missedReminderWith({});

function withOpen(
  reminder: Partial<Reminder>,
  overrides: Partial<StateResponse> = {},
  options: Omit<Parameters<typeof fakeDaemon>[0] & object, 'state'> = {},
): FakeDaemon {
  return fakeDaemon({
    ...options,
    state: stateWith({
      openReminder: reminderWith(reminder),
      nextDueAt: null,
      ...overrides,
    }),
  });
}

function button(name: string): HTMLElement {
  return screen.getByRole('button', { name });
}

const forOpenReminder = 'Log for the 10:00 reminder';
const forMissedReminder = 'Log for the 10:32 reminder';
const manual = 'Log an exercise';
const markerTitle = '(!) Log form open – DeskReps';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(localMoment(11, 0));
  installFaviconLink();
});

afterEach(() => {
  cleanup();
  removeFaviconLinks();
  resetTabVisibility();
  resetRoute();
  vi.useRealTimers();
});

describe('Opening the log form (AC 1)', () => {
  it('opens a manual form from the Log button, with focus on Exercise', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon());

    await user.click(manualLogButton());

    const form = logForm(manual);
    expect(logFields(form).exercise()).toHaveFocus();
    expect(openLogForms()).toEqual([form]);
  });

  it('shows the Log button while no form is open, and not while one is', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon());
    expect(manualLogButton()).toBeInTheDocument();
    expect(openLogForms()).toEqual([]);

    await user.click(manualLogButton());

    expect(queryManualLogButton()).not.toBeInTheDocument();
  });

  it.each([
    { case: 'a pending reminder', reminder: {}, overrides: {} },
    {
      case: 'a snoozed reminder',
      reminder: {
        status: 'snoozed',
        snoozedUntil: isoFromLocalTime(11, 10),
        snoozeCount: 1,
      },
      overrides: {},
    },
    {
      case: 'a deferred reminder',
      reminder: { status: 'deferred', deferredBecause: 'meeting' },
      overrides: {},
    },
    {
      case: 'a pending reminder while paused',
      reminder: {},
      overrides: { pause: { until: isoFromLocalTime(12, 30) } },
    },
    {
      case: 'a reminder without a suggestion',
      reminder: { suggestion: undefined },
      overrides: {},
    },
  ] as const)(
    'opens the form for $case from the card’s Log other…',
    async ({ reminder, overrides }) => {
      const user = userEvent.setup();
      await renderToday(withOpen(reminder, overrides));

      await user.click(button('Log other…'));

      const form = logForm(forOpenReminder);
      expect(logFields(form).exercise()).toHaveFocus();
      expect(openLogForms()).toEqual([form]);
    },
  );

  it('opens the form for a missed reminder from its Log other…', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon({ missed: [pushUpsAt1032] }));

    await user.click(button('Log other…, 10:32 reminder'));

    const form = logForm(forMissedReminder);
    expect(logFields(form).exercise()).toHaveFocus();
  });

  it('opens the form for the open reminder on openLogForm', async () => {
    const daemon = withOpen({});
    await renderToday(daemon);

    await daemon.sendOpenLogForm(OPEN_REMINDER_ID);

    expect(await findLogForm(forOpenReminder)).toBeInTheDocument();
  });

  it('opens the form for a missed reminder of today on openLogForm', async () => {
    const daemon = fakeDaemon({ missed: [pushUpsAt1032] });
    await renderToday(daemon);

    await daemon.sendOpenLogForm(MISSED_REMINDER_ID);

    expect(await findLogForm(forMissedReminder)).toBeInTheDocument();
  });

  it('moves focus to Exercise on openLogForm even when focus was elsewhere (UI draft Q9)', async () => {
    const user = userEvent.setup();
    const daemon = withOpen({});
    await renderToday(daemon);
    await user.click(
      within(pauseSection()).getByRole('spinbutton', { name: 'Minutes' }),
    );

    await daemon.sendOpenLogForm(OPEN_REMINDER_ID);

    const form = await findLogForm(forOpenReminder);
    await waitFor(() => {
      expect(logFields(form).exercise()).toHaveFocus();
    });
  });

  it('opens no form for an openLogForm whose reminder is neither open nor missed today, and says so', async () => {
    const daemon = fakeDaemon({ missed: [pushUpsAt1032] });
    await renderToday(daemon);

    await daemon.sendOpenLogForm(OTHER_MISSED_REMINDER_ID);

    const notice =
      'That reminder is already done or skipped. Use Log to log something.';
    await waitFor(() => {
      expect(logStatusLine(notice)).toBeInTheDocument();
    });
    expect(announcer()).toHaveTextContent(notice);
    expect(openLogForms()).toEqual([]);
    expect(manualLogButton()).toBeInTheDocument();
  });

  it('replaces a manual form with the reminder’s, dropping the input, when Log other… is pressed', async () => {
    const user = userEvent.setup();
    await renderToday(withOpen({}));
    await user.click(manualLogButton());
    const manualForm = logForm(manual);
    await user.selectOptions(logFields(manualForm).exercise(), 'Plank');
    await user.type(logFields(manualForm).amount(), '30');

    await user.click(button('Log other…'));

    const form = logForm(forOpenReminder);
    expect(openLogForms()).toEqual([form]);
    expect(logFields(form).exercise()).toHaveDisplayValue('Push-ups');
    expect(logFields(form).amount()).toHaveValue(15);
  });

  it('replaces the open form with a newer openLogForm’s for another reminder', async () => {
    const user = userEvent.setup();
    const daemon = withOpen({}, {}, { missed: [pushUpsAt1032] });
    await renderToday(daemon);
    await user.click(button('Log other…'));
    const amount = logFields(logForm(forOpenReminder)).amount();
    await user.clear(amount);
    await user.type(amount, '30');

    await daemon.sendOpenLogForm(MISSED_REMINDER_ID);

    const form = await findLogForm(forMissedReminder);
    expect(openLogForms()).toEqual([form]);
    expect(logFields(form).amount()).toHaveValue(15);
  });

  it('replaces one reminder’s form with another’s from a missed item’s Log other…', async () => {
    const user = userEvent.setup();
    await renderToday(withOpen({}, {}, { missed: [pushUpsAt1032] }));
    await user.click(button('Log other…'));

    await user.click(button('Log other…, 10:32 reminder'));

    expect(openLogForms()).toEqual([logForm(forMissedReminder)]);
  });

  it('keeps the form and its input when Log other… is pressed again for the same reminder (UI draft Q3)', async () => {
    const user = userEvent.setup();
    await renderToday(withOpen({}));
    await user.click(button('Log other…'));
    const form = logForm(forOpenReminder);
    const amount = logFields(form).amount();
    await user.clear(amount);
    await user.type(amount, '30');

    await user.click(
      within(cardRegion('Time to move')).getByRole('button', {
        name: 'Log other…',
      }),
    );

    expect(openLogForms()).toEqual([logForm(forOpenReminder)]);
    expect(logFields(logForm(forOpenReminder)).amount()).toHaveValue(30);
    expect(logFields(logForm(forOpenReminder)).exercise()).toHaveFocus();
  });

  it('keeps the form and its input on an openLogForm for the reminder it is open for (UI draft Q3)', async () => {
    const user = userEvent.setup();
    const daemon = withOpen({});
    await renderToday(daemon);
    await user.click(button('Log other…'));
    const amount = logFields(logForm(forOpenReminder)).amount();
    await user.clear(amount);
    await user.type(amount, '30');

    await daemon.sendOpenLogForm(OPEN_REMINDER_ID);

    const form = logForm(forOpenReminder);
    expect(openLogForms()).toEqual([form]);
    expect(logFields(form).amount()).toHaveValue(30);
    await waitFor(() => {
      expect(logFields(form).exercise()).toHaveFocus();
    });
  });

  it('shows no Log button while the view is loading', async () => {
    const daemon = fakeDaemon();
    daemon.api.getState.mockReturnValue(deferred<StateResponse>().promise);
    render(<App api={daemon.api} />);

    expect(await screen.findByText('Loading…')).toBeInTheDocument();
    expect(queryManualLogButton()).not.toBeInTheDocument();
  });
});

describe('Log form fields and prefill (AC 2, 4)', () => {
  it('names the reminder by its scheduled local time, not its fire time', async () => {
    const user = userEvent.setup();
    await renderToday(
      withOpen({
        scheduledFor: isoFromLocalTime(10, 0),
        fireTime: isoFromLocalTime(10, 2),
        firedAt: isoFromLocalTime(10, 2),
      }),
    );

    await user.click(button('Log other…'));

    expect(
      screen.getByRole('heading', { level: 2, name: forOpenReminder }),
    ).toBeInTheDocument();
  });

  it('prefills a reminder’s form with its suggestion and leaves Sets and Note empty, Time at now', async () => {
    const user = userEvent.setup();
    await renderToday(withOpen({}));

    await user.click(button('Log other…'));

    const fields = logFields(logForm(forOpenReminder));
    expect(fields.exercise()).toHaveDisplayValue('Push-ups');
    expect(fields.amount()).toHaveValue(15);
    expect(fields.sets()).toHaveValue(null);
    expect(fields.time()).toHaveValue('11:00');
    expect(fields.note()).toHaveValue('');
  });

  it('prefills a reminder’s form with a suggestion of another exercise than the first', async () => {
    const user = userEvent.setup();
    await renderToday(
      withOpen({
        suggestion: { exerciseId: PLANK_ID, amount: 45, reason: 'r' },
      }),
    );

    await user.click(button('Log other…'));

    const fields = logFields(logForm(forOpenReminder));
    expect(fields.exercise()).toHaveDisplayValue('Plank');
    expect(fields.amount()).toHaveValue(45);
  });

  it('prefills a missed reminder’s form with its own suggestion, not the state’s', async () => {
    const user = userEvent.setup();
    await renderToday(
      fakeDaemon({
        state: stateWith({
          suggestion: { exerciseId: PLANK_ID, amount: 45, reason: 'r' },
        }),
        missed: [pushUpsAt1032],
      }),
    );

    await user.click(button('Log other…, 10:32 reminder'));

    const fields = logFields(logForm(forMissedReminder));
    expect(fields.exercise()).toHaveDisplayValue('Push-ups');
    expect(fields.amount()).toHaveValue(15);
  });

  it('prefills with a disabled but active exercise’s suggestion (A2)', async () => {
    const user = userEvent.setup();
    await renderToday(
      withOpen(
        { suggestion: { exerciseId: PULL_UPS_ID, amount: 6, reason: 'r' } },
        {},
        { exercises: [pushUps, pullUps] },
      ),
    );

    await user.click(button('Log other…'));

    const fields = logFields(logForm(forOpenReminder));
    expect(fields.exercise()).toHaveDisplayValue('Pull-ups');
    expect(fields.amount()).toHaveValue(6);
  });

  it.each([
    { case: 'no suggestion', suggestion: undefined },
    {
      case: 'a suggestion of a deleted exercise',
      suggestion: { exerciseId: DELETED_EXERCISE_ID, amount: 15, reason: 'r' },
    },
    {
      case: 'a suggestion of an archived exercise',
      suggestion: { exerciseId: WALL_SIT_ID, amount: 60, reason: 'r' },
    },
  ])(
    'prefills a reminder’s form with $case with the first active exercise and an empty amount',
    async ({ suggestion }) => {
      const user = userEvent.setup();
      await renderToday(
        withOpen({ suggestion }, {}, { exercises: [wallSit, plank, pushUps] }),
      );

      await user.click(button('Log other…'));

      const fields = logFields(logForm(forOpenReminder));
      expect(fields.exercise()).toHaveDisplayValue('Plank');
      expect(fields.amount()).toHaveValue(null);
    },
  );

  it('prefills a manual form with the state’s suggestion', async () => {
    const user = userEvent.setup();
    await renderToday(
      fakeDaemon({
        state: stateWith({
          suggestion: { exerciseId: PLANK_ID, amount: 45, reason: 'r' },
        }),
      }),
    );

    await user.click(manualLogButton());

    const fields = logFields(logForm(manual));
    expect(fields.exercise()).toHaveDisplayValue('Plank');
    expect(fields.amount()).toHaveValue(45);
    expect(fields.sets()).toHaveValue(null);
    expect(fields.time()).toHaveValue('11:00');
    expect(fields.note()).toHaveValue('');
  });

  it.each([
    { case: 'no state suggestion', suggestion: null },
    {
      case: 'a state suggestion of an archived exercise',
      suggestion: { exerciseId: WALL_SIT_ID, amount: 60, reason: 'r' },
    },
  ])(
    'prefills a manual form with $case with the first active exercise and an empty amount',
    async ({ suggestion }) => {
      const user = userEvent.setup();
      await renderToday(
        fakeDaemon({
          state: stateWith({ suggestion }),
          exercises: [wallSit, plank, pushUps],
        }),
      );

      await user.click(manualLogButton());

      const fields = logFields(logForm(manual));
      expect(fields.exercise()).toHaveDisplayValue('Plank');
      expect(fields.amount()).toHaveValue(null);
    },
  );

  it('offers the active exercises in the daemon’s order, disabled ones included and archived ones never (A2)', async () => {
    const user = userEvent.setup();
    await renderToday(
      fakeDaemon({ exercises: [plank, wallSit, pullUps, pushUps] }),
    );

    await user.click(manualLogButton());

    expect(optionNames(logFields(logForm(manual)).exercise())).toEqual([
      'Plank',
      'Pull-ups',
      'Push-ups',
    ]);
  });

  it('gives each field its hint, the amount’s naming the chosen exercise’s unit', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon());
    await user.click(manualLogButton());
    const fields = logFields(logForm(manual));

    expect(fields.amount()).toHaveAccessibleDescription('Reps, 1 to 10000.');
    expect(fields.sets()).toHaveAccessibleDescription('Optional, 1 to 100.');
    expect(fields.time()).toHaveAccessibleDescription(
      'Today, up to now. Left unchanged, it logs the moment you submit.',
    );
    expect(fields.note()).toHaveAccessibleDescription(
      'Optional, one line, up to 500 characters.',
    );

    await user.selectOptions(fields.exercise(), 'Plank');

    expect(fields.amount()).toHaveAccessibleDescription('Seconds, 1 to 10000.');
  });

  it('names the fire time in the Time hint for a reminder that fired today (A22)', async () => {
    const user = userEvent.setup();
    await renderToday(
      withOpen({
        fireTime: isoFromLocalTime(10, 2),
        firedAt: isoFromLocalTime(10, 2),
      }),
    );

    await user.click(button('Log other…'));

    expect(
      logFields(logForm(forOpenReminder)).time(),
    ).toHaveAccessibleDescription(
      'Today, from 10:02 to now. Left unchanged, it logs the moment you submit.',
    );
  });

  it('gives the Time hint without a fire time for a reminder that fired on an earlier day', async () => {
    const user = userEvent.setup();
    vi.setSystemTime(new Date(2026, 10, 20, 0, 10));
    await renderToday(
      withOpen({
        scheduledFor: isoFromLocalTime(23, 50),
        fireTime: isoFromLocalTime(23, 50),
        firedAt: isoFromLocalTime(23, 50),
      }),
    );

    await user.click(button('Log other…'));

    expect(
      logFields(logForm('Log for the 23:50 reminder')).time(),
    ).toHaveAccessibleDescription(
      'Today, up to now. Left unchanged, it logs the moment you submit.',
    );
  });

  it('limits the inputs as the fields’ rules say (§3.3)', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon());
    await user.click(manualLogButton());
    const fields = logFields(logForm(manual));

    expect(fields.amount()).toHaveAttribute('min', '1');
    expect(fields.amount()).toHaveAttribute('max', '10000');
    expect(fields.amount()).toHaveAttribute('step', '1');
    expect(fields.sets()).toHaveAttribute('min', '1');
    expect(fields.sets()).toHaveAttribute('max', '100');
    expect(fields.sets()).toHaveAttribute('step', '1');
    expect(fields.time()).toHaveAttribute('type', 'time');
    expect(fields.note()).toHaveAttribute('maxlength', '500');
  });

  it('opens a form with only a line and Cancel when no exercise is active, with focus on Cancel', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon({ exercises: [wallSit] }));

    await user.click(manualLogButton());

    const form = logForm(manual);
    expect(
      within(form).getByText(
        'No exercise to log. Add one under Exercises first.',
      ),
    ).toBeInTheDocument();
    expect(within(form).queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(form).queryByRole('spinbutton')).not.toBeInTheDocument();
    expect(
      within(form)
        .getAllByRole('button')
        .map((element) => element.textContent.trim()),
    ).toEqual(['Cancel']);
    expect(logFields(form).cancel()).toHaveFocus();
  });
});

describe('Tab marker for a log form opened in the background (AC 3)', () => {
  it('shows the marker title and the pending icon when openLogForm arrives in a hidden tab', async () => {
    const daemon = fakeDaemon({ missed: [pushUpsAt1032] });
    await renderToday(daemon);
    await setTabVisibility('hidden');

    await daemon.sendOpenLogForm(MISSED_REMINDER_ID);

    await waitFor(() => {
      expect(document.title).toBe(markerTitle);
    });
    expect(faviconHref()).toBe('/favicon-pending.svg');
  });

  it('clears the marker when the tab is shown, and the form stays open', async () => {
    const daemon = fakeDaemon({ missed: [pushUpsAt1032] });
    await renderToday(daemon);
    await setTabVisibility('hidden');
    await daemon.sendOpenLogForm(MISSED_REMINDER_ID);
    await waitFor(() => {
      expect(document.title).toBe(markerTitle);
    });

    await setTabVisibility('visible');

    await waitFor(() => {
      expect(document.title).toBe('DeskReps');
    });
    expect(faviconHref()).toBe('/favicon.svg');
    expect(logForm(forMissedReminder)).toBeInTheDocument();
  });

  it('clears the marker when the form closes while the tab is hidden', async () => {
    const daemon = fakeDaemon({ missed: [pushUpsAt1032] });
    await renderToday(daemon);
    await setTabVisibility('hidden');
    await daemon.sendOpenLogForm(MISSED_REMINDER_ID);
    await waitFor(() => {
      expect(document.title).toBe(markerTitle);
    });

    daemon.missed = [];
    await daemon.sendChanged('reminders');

    await waitFor(() => {
      expect(openLogForms()).toEqual([]);
    });
    expect(document.title).toBe('DeskReps');
    expect(faviconHref()).toBe('/favicon.svg');
  });

  it('shows the marker over a pending reminder’s title, and the pending title again once the tab is shown', async () => {
    const daemon = withOpen({});
    await renderToday(daemon);
    await setTabVisibility('hidden');

    await daemon.sendOpenLogForm(OPEN_REMINDER_ID);

    await waitFor(() => {
      expect(document.title).toBe(markerTitle);
    });
    expect(faviconHref()).toBe('/favicon-pending.svg');

    await setTabVisibility('visible');

    await waitFor(() => {
      expect(document.title).toBe('(!) DeskReps');
    });
    expect(faviconHref()).toBe('/favicon-pending.svg');
  });

  it('sets no marker for an openLogForm in a visible tab', async () => {
    const daemon = fakeDaemon({ missed: [pushUpsAt1032] });
    await renderToday(daemon);
    await setTabVisibility('visible');

    await daemon.sendOpenLogForm(MISSED_REMINDER_ID);

    expect(await findLogForm(forMissedReminder)).toBeInTheDocument();
    expect(document.title).toBe('DeskReps');
    expect(faviconHref()).toBe('/favicon.svg');
  });

  it('sets no marker for a manual form opened in a hidden tab', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon());
    await setTabVisibility('hidden');

    await user.click(manualLogButton());

    expect(logForm(manual)).toBeInTheDocument();
    expect(document.title).toBe('DeskReps');
    expect(faviconHref()).toBe('/favicon.svg');
  });
});

describe('openLogForm on the Exercises view (UI draft Q15)', () => {
  it('switches the tab to Today and opens the form there, with focus on Exercise', async () => {
    const daemon = withOpen({});
    await renderExercises(daemon);

    await daemon.sendOpenLogForm(OPEN_REMINDER_ID);

    const form = await findLogForm(forOpenReminder);
    expect(window.location.hash).toBe('#/');
    expect(
      screen.queryByRole('heading', { level: 2, name: 'Exercises' }),
    ).not.toBeInTheDocument();
    await waitFor(() => {
      expect(logFields(form).exercise()).toHaveFocus();
    });
  });

  it('shows the marker when it arrives in a hidden tab on the Exercises view', async () => {
    const daemon = fakeDaemon({ missed: [pushUpsAt1032] });
    await renderExercises(daemon);
    await setTabVisibility('hidden');

    await daemon.sendOpenLogForm(MISSED_REMINDER_ID);

    expect(await findLogForm(forMissedReminder)).toBeInTheDocument();
    await waitFor(() => {
      expect(document.title).toBe(markerTitle);
    });
    expect(faviconHref()).toBe('/favicon-pending.svg');
  });
});
