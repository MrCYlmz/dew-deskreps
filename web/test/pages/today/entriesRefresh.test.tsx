import { act, cleanup, screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntriesResponse } from '../../../../src/api/contract';
import {
  NEW_ENTRY_ID_AT_1059,
  dayQuery,
  entriesRefreshFailed,
  entriesSection,
  entryButton,
  entryRowTexts,
  entryRows,
  entryWith,
  plankAt0958,
  pushUpsAt0840,
  pushUpsAt1035,
  todaysEntries,
  totalsLines,
} from '../../helpers/entries';
import {
  answerUnreadable,
  daemonUnreachable,
  deferred,
  fakeDaemon,
} from '../../helpers/fakeApiClient';
import { logFields, logForm, manualLogButton } from '../../helpers/logForm';
import {
  alertTexts,
  alertWithText,
  findAlertWithText,
} from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from '../../helpers/renderToday';
import {
  MISSED_REMINDER_ID,
  PUSH_UPS_ID,
  TODAY,
  TOMORROW,
  exerciseWith,
  isoFromLocalTime,
  localMoment,
  missedReminderWith,
  plank,
  reminderWith,
  stateWith,
} from '../../helpers/state';

const liveUpdatesStopped =
  'Live updates stopped. Close other DeskReps tabs, then reload this page.';

// What the daemon stores when the open or missed reminder's Done logs 15
// push-ups at 10:59.
const doneAt1059 = entryWith({
  id: NEW_ENTRY_ID_AT_1059,
  amount: 15,
  at: isoFromLocalTime(10, 59),
});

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

describe('Today’s entries refetch (AC 9, UI draft §3.2)', () => {
  it('refetches on changed: entries and shows the new list and totals', async () => {
    const daemon = fakeDaemon({ entries: [pushUpsAt1035] });
    await renderToday(daemon);

    daemon.entries = todaysEntries;
    await daemon.sendChanged('entries');

    await waitFor(() => {
      expect(entryRows()).toHaveLength(3);
    });
    expect(totalsLines()).toEqual(['Plank 45 seconds', 'Push-ups 45 reps']);
    expect(daemon.api.getEntries).toHaveBeenCalledTimes(2);
    expect(daemon.api.getEntries).toHaveBeenLastCalledWith(dayQuery(TODAY));
  });

  it('shows the empty line once the last entry is gone after a refetch', async () => {
    const daemon = fakeDaemon({ entries: [pushUpsAt1035] });
    await renderToday(daemon);

    daemon.entries = [];
    await daemon.sendChanged('entries');

    expect(
      await within(entriesSection()).findByText('Nothing logged today.'),
    ).toBeInTheDocument();
  });

  it('refetches after the stream reconnects', async () => {
    const daemon = fakeDaemon({ entries: [pushUpsAt1035] });
    await renderToday(daemon);

    daemon.entries = todaysEntries;
    await daemon.reconnectStream();

    await waitFor(() => {
      expect(entryRows()).toHaveLength(3);
    });
    expect(daemon.api.getEntries).toHaveBeenLastCalledWith(dayQuery(TODAY));
  });

  it('follows a rename of the exercise on changed: exercises', async () => {
    const daemon = fakeDaemon({ entries: [pushUpsAt1035] });
    await renderToday(daemon);

    daemon.exercises = [exerciseWith({ name: 'Knee push-ups' }), plank];
    await daemon.sendChanged('exercises');

    await waitFor(() => {
      expect(entryRowTexts()).toEqual([
        '10:35 Knee push-ups: 20 reps · 2 sets Slow tempo, full range',
      ]);
    });
    expect(totalsLines()).toEqual(['Knee push-ups 20 reps']);
  });

  it('replaces the list only with a complete set of pages', async () => {
    const daemon = fakeDaemon({ entries: [pushUpsAt0840] });
    await renderToday(daemon);
    const secondPage = deferred<EntriesResponse>();
    daemon.api.getEntries
      .mockResolvedValueOnce({ entries: [pushUpsAt1035], total: 2 })
      .mockReturnValueOnce(secondPage.promise);

    await daemon.sendChanged('entries');
    await waitFor(() => {
      expect(daemon.api.getEntries).toHaveBeenCalledTimes(3);
    });

    expect(entryRowTexts()).toEqual(['08:40 Push-ups: 25 reps']);
    expect(daemon.api.getEntries).toHaveBeenLastCalledWith(dayQuery(TODAY, 1));

    await act(() => {
      secondPage.resolve({ entries: [plankAt0958], total: 2 });
    });

    await waitFor(() => {
      expect(entryRows()).toHaveLength(2);
    });
    expect(totalsLines()).toEqual(['Plank 45 seconds', 'Push-ups 20 reps']);
  });

  it('shows the refetch that started later, dropping an older one still running', async () => {
    const daemon = fakeDaemon({ entries: [pushUpsAt0840] });
    await renderToday(daemon);
    const older = deferred<EntriesResponse>();
    const newer = deferred<EntriesResponse>();
    daemon.api.getEntries
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);

    await daemon.sendChanged('entries');
    await daemon.sendChanged('entries');
    await act(() => {
      newer.resolve({ entries: [plankAt0958], total: 1 });
    });
    await waitFor(() => {
      expect(entryRowTexts()).toEqual(['09:58 Plank: 45 seconds']);
    });
    await act(() => {
      older.resolve({ entries: [pushUpsAt1035], total: 1 });
    });

    expect(entryRowTexts()).toEqual(['09:58 Plank: 45 seconds']);
  });

  it.each([
    { case: 'cannot reach the daemon', error: daemonUnreachable() },
    {
      case: 'gets an answer that breaks the contract',
      error: answerUnreadable(),
    },
  ])(
    'keeps the last list and totals with one alert when a refetch $case, until one succeeds',
    async ({ error }) => {
      const daemon = fakeDaemon({ entries: todaysEntries });
      await renderToday(daemon);
      daemon.api.getEntries.mockRejectedValueOnce(error);
      daemon.api.getEntries.mockRejectedValueOnce(daemonUnreachable());

      await daemon.sendChanged('entries');
      expect(await findAlertWithText(entriesRefreshFailed)).toBeInTheDocument();
      await daemon.sendChanged('entries');
      await waitFor(() => {
        expect(daemon.api.getEntries).toHaveBeenCalledTimes(3);
      });

      expect(alertWithText(entriesRefreshFailed)).toBeInTheDocument();
      expect(entryRows()).toHaveLength(3);
      expect(totalsLines()).toEqual(['Plank 45 seconds', 'Push-ups 45 reps']);

      await daemon.sendChanged('entries');
      await waitFor(() => {
        expect(alertTexts()).not.toContain(entriesRefreshFailed);
      });
    },
  );

  it('shows the refetch alert when a later page fails, and keeps the last complete list', async () => {
    const daemon = fakeDaemon({ entries: [pushUpsAt0840] });
    await renderToday(daemon);
    daemon.api.getEntries
      .mockResolvedValueOnce({ entries: [pushUpsAt1035], total: 2 })
      .mockRejectedValueOnce(daemonUnreachable());

    await daemon.sendChanged('entries');

    expect(await findAlertWithText(entriesRefreshFailed)).toBeInTheDocument();
    expect(entryRowTexts()).toEqual(['08:40 Push-ups: 25 reps']);
  });

  it('places the refetch alert at the top of main', async () => {
    const daemon = fakeDaemon({ entries: todaysEntries });
    await renderToday(daemon);
    daemon.api.getEntries.mockRejectedValueOnce(daemonUnreachable());

    await daemon.sendChanged('entries');

    const alert = await findAlertWithText(entriesRefreshFailed);
    expect(entriesSection().contains(alert)).toBe(false);
    expect(
      alert.compareDocumentPosition(entriesSection()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe('Today’s entries after this view’s own writes (AC 9, UI draft §3.2)', () => {
  it('refetches after the card’s Done, with the stream closed for good', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({
      state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
      entries: [pushUpsAt0840],
    });
    await renderToday(daemon);
    await daemon.closeStream();
    await findAlertWithText(liveUpdatesStopped);
    daemon.changeOnWrite(() => {
      daemon.entries = [doneAt1059, pushUpsAt0840];
    });

    await user.click(screen.getByRole('button', { name: 'Done' }));

    await waitFor(() => {
      expect(entryRowTexts()).toEqual([
        '10:59 Push-ups: 15 reps',
        '08:40 Push-ups: 25 reps',
      ]);
    });
    expect(totalsLines()).toEqual(['Push-ups 40 reps']);
  });

  it('refetches after a missed reminder’s Done, with the stream closed for good', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({
      missed: [missedReminderWith({})],
      entries: [],
    });
    await renderToday(daemon);
    await daemon.closeStream();
    daemon.changeOnWrite(() => {
      daemon.missed = [];
      daemon.entries = [doneAt1059];
    });

    await user.click(
      screen.getByRole('button', { name: 'Done, 10:32 reminder' }),
    );

    await waitFor(() => {
      expect(entryRowTexts()).toEqual(['10:59 Push-ups: 15 reps']);
    });
    expect(daemon.api.done).toHaveBeenCalledWith(MISSED_REMINDER_ID);
  });

  it('refetches after the log form’s 201, with the stream closed for good', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: [] });
    await renderToday(daemon);
    await daemon.closeStream();
    daemon.changeOnWrite(() => {
      daemon.entries = [
        entryWith({
          id: NEW_ENTRY_ID_AT_1059,
          amount: 12,
          at: isoFromLocalTime(11, 0),
        }),
      ];
    });

    await user.click(manualLogButton());
    const fields = logFields(logForm('Log an exercise'));
    await user.type(fields.amount(), '12');
    await user.click(fields.submit());

    await waitFor(() => {
      expect(entryRowTexts()).toEqual(['11:00 Push-ups: 12 reps']);
    });
    expect(daemon.api.logEntries).toHaveBeenCalledWith({
      entries: [{ exerciseId: PUSH_UPS_ID, amount: 12 }],
    });
  });
});

describe('Today’s entries when the local date changes (AC 9, A54)', () => {
  it('refetches for the new local date when a state arrives after midnight', async () => {
    vi.setSystemTime(localMoment(23, 59));
    const daemon = fakeDaemon({
      entries: [entryWith({ at: isoFromLocalTime(23, 30) })],
    });
    await renderToday(daemon);
    expect(entryRows()).toHaveLength(1);

    vi.setSystemTime(new Date(2026, 10, 20, 0, 1));
    await daemon.sendState(stateWith({}));

    await waitFor(() => {
      expect(daemon.api.getEntries).toHaveBeenLastCalledWith(
        dayQuery(TOMORROW),
      );
    });
    expect(
      await within(entriesSection()).findByText('Nothing logged today.'),
    ).toBeInTheDocument();
  });

  it('does not refetch for a state on the same local date', async () => {
    const daemon = fakeDaemon({ entries: todaysEntries });
    await renderToday(daemon);

    vi.setSystemTime(localMoment(11, 1));
    await daemon.sendState(stateWith({}));

    expect(daemon.api.getEntries).toHaveBeenCalledOnce();
  });

  it('refetches for a new date only once, not on every later state of that date', async () => {
    vi.setSystemTime(localMoment(23, 59));
    const daemon = fakeDaemon();
    await renderToday(daemon);

    vi.setSystemTime(new Date(2026, 10, 20, 0, 1));
    await daemon.sendState(stateWith({}));
    await waitFor(() => {
      expect(daemon.api.getEntries).toHaveBeenCalledTimes(2);
    });
    vi.setSystemTime(new Date(2026, 10, 20, 0, 2));
    await daemon.sendState(stateWith({}));

    expect(daemon.api.getEntries).toHaveBeenCalledTimes(2);
  });

  it('announces nothing for a new day without an open form', async () => {
    vi.setSystemTime(localMoment(23, 59));
    const daemon = fakeDaemon({
      entries: [entryWith({ at: isoFromLocalTime(23, 30) })],
    });
    await renderToday(daemon);

    vi.setSystemTime(new Date(2026, 10, 20, 0, 1));
    await daemon.sendState(stateWith({}));
    await within(entriesSection()).findByText('Nothing logged today.');

    expect(screen.getByRole('status')).toHaveTextContent(/^$/);
  });
});

describe('Today’s entries changed elsewhere (AC 9, UI draft §3.7)', () => {
  it('updates a row in place and keeps focus on its focused button', async () => {
    const daemon = fakeDaemon({ entries: todaysEntries });
    await renderToday(daemon);

    entryButton('Delete', '09:58 Plank').focus();
    daemon.entries = [
      pushUpsAt1035,
      { ...plankAt0958, amount: 60 },
      pushUpsAt0840,
    ];
    await daemon.sendChanged('entries');
    await waitFor(() => {
      expect(entryRowTexts()[1]).toBe('09:58 Plank: 60 seconds');
    });

    expect(entryButton('Delete', '09:58 Plank')).toHaveFocus();
  });
});
