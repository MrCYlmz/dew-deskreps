import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import {
  answerUnreadable,
  daemonError,
  daemonUnreachable,
  fakeDaemon,
} from './helpers/fakeApiClient';
import {
  alertTexts,
  alertWithText,
  findAlertWithText,
  sectionOf,
} from './helpers/queries';
import {
  faviconHref,
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from './helpers/renderToday';
import {
  TODAY,
  TOMORROW,
  configWith,
  exerciseWith,
  isoFromLocalTime,
  localMoment,
  missedReminderWith,
  reminderWith,
  stateWith,
} from './helpers/state';

const unreachableOnLoad =
  'Can’t reach the daemon. Check that DeskReps is running, then reload the page.';
const liveUpdatesStopped =
  'Live updates stopped. Close other DeskReps tabs, then reload this page.';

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

describe('Today view loading (AC 1, 2)', () => {
  it('shows the loading line until the state, exercises, config and missed list are all in', async () => {
    const daemon = fakeDaemon();
    daemon.api.getConfig.mockReturnValue(new Promise(() => undefined));

    render(<App api={daemon.api} />);
    await waitFor(() => {
      expect(daemon.api.getConfig).toHaveBeenCalled();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText('Loading…')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 1, name: 'DeskReps' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Session started at/)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows the session start once everything is in', async () => {
    const daemon = fakeDaemon({
      state: stateWith({ session: { startedAt: isoFromLocalTime(8, 12) } }),
    });

    render(<App api={daemon.api} />);

    expect(
      await screen.findByText('Session started at 08:12'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
  });

  it.each([
    'getState',
    'getExercises',
    'getConfig',
    'getMissedReminders',
  ] as const)(
    'shows the unreachable message when %s fails on load',
    async (read) => {
      const daemon = fakeDaemon();
      daemon.api[read].mockRejectedValue(daemonUnreachable());

      render(<App api={daemon.api} />);

      expect(await findAlertWithText(unreachableOnLoad)).toBeInTheDocument();
      expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
      expect(screen.queryByText(/Session started at/)).not.toBeInTheDocument();
    },
  );

  it('shows the unreachable message, and nothing of the state, when the state cannot be read', async () => {
    const daemon = fakeDaemon({
      state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
    });
    daemon.api.getState.mockRejectedValue(answerUnreadable());

    render(<App api={daemon.api} />);

    expect(await findAlertWithText(unreachableOnLoad)).toBeInTheDocument();
    expect(screen.queryByText('Time to move')).not.toBeInTheDocument();
  });

  it('fetches the state, exercises, config and today’s missed reminders once, and subscribes to events once', async () => {
    const daemon = fakeDaemon();

    await renderToday(daemon);

    expect(daemon.api.getState).toHaveBeenCalledOnce();
    expect(daemon.api.getExercises).toHaveBeenCalledOnce();
    expect(daemon.api.getConfig).toHaveBeenCalledOnce();
    expect(daemon.api.getMissedReminders).toHaveBeenCalledOnce();
    expect(daemon.api.getMissedReminders).toHaveBeenCalledWith(TODAY);
    expect(daemon.api.subscribe).toHaveBeenCalledOnce();
  });

  it.each([
    { moment: 'just after local midnight', at: localMoment(0, 30) },
    { moment: 'just before local midnight', at: localMoment(23, 30) },
  ])(
    'asks for the missed reminders of the browser’s local date $moment',
    async ({ at }) => {
      vi.setSystemTime(at);
      const daemon = fakeDaemon();

      await renderToday(daemon);

      expect(daemon.api.getMissedReminders).toHaveBeenCalledWith(TODAY);
    },
  );

  it('closes the event subscription when the view goes away', async () => {
    const daemon = fakeDaemon();
    const unsubscribe = vi.fn();
    daemon.api.subscribe.mockReturnValue(unsubscribe);
    const { unmount } = render(<App api={daemon.api} />);
    await screen.findByText(/Session started at/);

    unmount();

    // Preact 11 runs effect cleanups after paint on unmount.
    await waitFor(() => {
      expect(unsubscribe).toHaveBeenCalledOnce();
    });
  });
});

describe('Today view live updates (AC 3)', () => {
  it('replaces the state shown with a state event', async () => {
    const daemon = fakeDaemon({ state: stateWith({}) });
    await renderToday(daemon);
    expect(
      screen.getByRole('heading', { name: 'Next reminder at 10:45' }),
    ).toBeInTheDocument();

    await daemon.sendState(
      stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
    );

    expect(
      screen.getByRole('heading', { level: 2, name: 'Time to move' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Next reminder at 10:45' }),
    ).not.toBeInTheDocument();
  });

  it('refetches today’s missed reminders on changed: reminders and shows the new list', async () => {
    const daemon = fakeDaemon({ missed: [] });
    await renderToday(daemon);
    expect(screen.getByText('No missed reminders today.')).toBeInTheDocument();

    daemon.missed = [missedReminderWith({})];
    await daemon.sendChanged('reminders');

    expect(await screen.findByText('Push-ups: 15 reps')).toBeInTheDocument();
    expect(daemon.api.getMissedReminders).toHaveBeenCalledTimes(2);
    expect(daemon.api.getMissedReminders).toHaveBeenLastCalledWith(TODAY);
    expect(
      screen.queryByText('No missed reminders today.'),
    ).not.toBeInTheDocument();
  });

  it('refetches the exercises on changed: exercises, so an archived suggestion loses its Done button', async () => {
    const daemon = fakeDaemon({
      state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
    });
    await renderToday(daemon);
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();

    daemon.exercises = [exerciseWith({ active: false })];
    await daemon.sendChanged('exercises');

    expect(
      await screen.findByText('No exercise to suggest.'),
    ).toBeInTheDocument();
    expect(daemon.api.getExercises).toHaveBeenCalledTimes(2);
    expect(
      screen.queryByRole('button', { name: 'Done' }),
    ).not.toBeInTheDocument();
  });

  it('refetches the config on changed: config, so the Snooze label follows snoozeMinutes', async () => {
    const daemon = fakeDaemon({
      state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
    });
    await renderToday(daemon);
    expect(
      screen.getByRole('button', { name: 'Snooze 10 min' }),
    ).toBeInTheDocument();

    daemon.config = configWith({ snoozeMinutes: 5 });
    await daemon.sendChanged('config');

    expect(
      await screen.findByRole('button', { name: 'Snooze 5 min' }),
    ).toBeInTheDocument();
    expect(daemon.api.getConfig).toHaveBeenCalledTimes(2);
  });

  it('refetches nothing on changed: entries', async () => {
    const daemon = fakeDaemon();
    await renderToday(daemon);

    await daemon.sendChanged('entries');

    expect(daemon.api.getState).toHaveBeenCalledOnce();
    expect(daemon.api.getExercises).toHaveBeenCalledOnce();
    expect(daemon.api.getConfig).toHaveBeenCalledOnce();
    expect(daemon.api.getMissedReminders).toHaveBeenCalledOnce();
  });

  it.each([
    {
      kind: 'reminders',
      read: 'getMissedReminders',
      message:
        'Couldn’t refresh today’s missed reminders. Check that DeskReps is running, then reload the page.',
    },
    {
      kind: 'exercises',
      read: 'getExercises',
      message:
        'Couldn’t refresh the exercises. Check that DeskReps is running, then reload the page.',
    },
    {
      kind: 'config',
      read: 'getConfig',
      message:
        'Couldn’t refresh the settings. Check that DeskReps is running, then reload the page.',
    },
  ] as const)(
    'keeps the last good data and shows one alert when the $kind refetch fails, until one succeeds',
    async ({ kind, read, message }) => {
      const daemon = fakeDaemon({
        state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
        missed: [missedReminderWith({})],
      });
      await renderToday(daemon);
      daemon.api[read].mockRejectedValueOnce(daemonUnreachable());
      daemon.api[read].mockRejectedValueOnce(answerUnreadable());

      await daemon.sendChanged(kind);
      expect(await findAlertWithText(message)).toBeInTheDocument();
      await daemon.sendChanged(kind);
      await waitFor(() => {
        expect(daemon.api[read]).toHaveBeenCalledTimes(3);
      });

      expect(alertWithText(message)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Snooze 10 min' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Done, 10:32 reminder' }),
      ).toBeInTheDocument();

      await daemon.sendChanged(kind);
      await waitFor(() => {
        expect(alertTexts()).not.toContain(message);
      });
    },
  );
});

describe('Today view after the event stream reconnects (AC 3)', () => {
  it('refetches today’s missed reminders, the exercises and the config, and shows what they say now', async () => {
    const daemon = fakeDaemon({
      state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
      missed: [],
    });
    await renderToday(daemon);

    daemon.missed = [missedReminderWith({})];
    daemon.exercises = [exerciseWith({ active: false })];
    daemon.config = configWith({ snoozeMinutes: 5 });
    await daemon.reconnectStream();

    expect(
      await screen.findByRole('button', { name: 'Snooze 5 min' }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: 'Skip, 10:32 reminder' }),
    ).toBeInTheDocument();
    expect(await screen.findAllByText('No exercise to suggest.')).toHaveLength(
      2,
    );
    expect(
      screen.queryByText('No missed reminders today.'),
    ).not.toBeInTheDocument();
    expect(daemon.api.getMissedReminders).toHaveBeenCalledTimes(2);
    expect(daemon.api.getMissedReminders).toHaveBeenLastCalledWith(TODAY);
    expect(daemon.api.getExercises).toHaveBeenCalledTimes(2);
    expect(daemon.api.getConfig).toHaveBeenCalledTimes(2);
  });

  it('refetches again on every later reconnect', async () => {
    const daemon = fakeDaemon();
    await renderToday(daemon);

    await daemon.reconnectStream();
    await daemon.reconnectStream();

    await waitFor(() => {
      expect(daemon.api.getMissedReminders).toHaveBeenCalledTimes(3);
    });
    expect(daemon.api.getExercises).toHaveBeenCalledTimes(3);
    expect(daemon.api.getConfig).toHaveBeenCalledTimes(3);
  });

  it('shows no message for a reconnect', async () => {
    const daemon = fakeDaemon();
    await renderToday(daemon);

    await daemon.reconnectStream();
    await waitFor(() => {
      expect(daemon.api.getConfig).toHaveBeenCalledTimes(2);
    });

    expect(alertTexts()).toEqual([]);
    expect(
      screen.getByRole('heading', { name: 'Next reminder at 10:45' }),
    ).toBeInTheDocument();
  });
});

describe('Today view day change (AC 4)', () => {
  it('refetches the missed reminders for the new local date when a state arrives after midnight', async () => {
    vi.setSystemTime(localMoment(23, 59));
    const daemon = fakeDaemon({ missed: [missedReminderWith({})] });
    await renderToday(daemon);
    expect(daemon.api.getMissedReminders).toHaveBeenCalledWith(TODAY);

    vi.setSystemTime(new Date(2026, 10, 20, 0, 1));
    daemon.missed = [];
    await daemon.sendState(stateWith({}));

    await waitFor(() => {
      expect(daemon.api.getMissedReminders).toHaveBeenLastCalledWith(TOMORROW);
    });
    expect(daemon.api.getMissedReminders).toHaveBeenCalledTimes(2);
    expect(
      await screen.findByText('No missed reminders today.'),
    ).toBeInTheDocument();
  });

  it('does not refetch the missed reminders for a state on the same local date', async () => {
    const daemon = fakeDaemon();
    await renderToday(daemon);

    vi.setSystemTime(localMoment(10, 6));
    await daemon.sendState(stateWith({}));

    expect(daemon.api.getMissedReminders).toHaveBeenCalledOnce();
  });

  it('refetches for a new date only once, not on every later state of that date', async () => {
    vi.setSystemTime(localMoment(23, 59));
    const daemon = fakeDaemon();
    await renderToday(daemon);

    vi.setSystemTime(new Date(2026, 10, 20, 0, 1));
    await daemon.sendState(stateWith({}));
    await waitFor(() => {
      expect(daemon.api.getMissedReminders).toHaveBeenCalledTimes(2);
    });
    vi.setSystemTime(new Date(2026, 10, 20, 0, 2));
    await daemon.sendState(stateWith({}));

    expect(daemon.api.getMissedReminders).toHaveBeenCalledTimes(2);
  });
});

describe('Today view when the event stream stops (AC 5, 20)', () => {
  it('shows the live updates stopped alert when the stream closes for good, and keeps the last state', async () => {
    const daemon = fakeDaemon({
      state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
    });
    await renderToday(daemon);

    await daemon.closeStream();

    expect(await findAlertWithText(liveUpdatesStopped)).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Time to move' }),
    ).toBeInTheDocument();
  });

  it('keeps the alert after later states and refetches', async () => {
    const daemon = fakeDaemon();
    await renderToday(daemon);
    await daemon.closeStream();
    await findAlertWithText(liveUpdatesStopped);

    await daemon.sendChanged('reminders');
    await waitFor(() => {
      expect(daemon.api.getMissedReminders).toHaveBeenCalledTimes(2);
    });

    expect(alertWithText(liveUpdatesStopped)).toBeInTheDocument();
  });

  it('shows the state and no message before the stream closes', async () => {
    await renderToday(fakeDaemon());

    expect(
      screen.getByRole('heading', { level: 2, name: 'Next reminder at 10:45' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('Tab title and favicon (AC 12)', () => {
  it('prefixes the title and shows the badge icon while the open reminder is pending', async () => {
    await renderToday(
      fakeDaemon({
        state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
      }),
    );

    await waitFor(() => {
      expect(document.title).toBe('(!) DeskReps');
    });
    expect(faviconHref()).toBe('/favicon-pending.svg');
  });

  it('keeps the badge while paused with a pending reminder', async () => {
    await renderToday(
      fakeDaemon({
        state: stateWith({
          openReminder: reminderWith({}),
          nextDueAt: null,
          pause: { until: isoFromLocalTime(12, 30) },
        }),
      }),
    );

    await waitFor(() => {
      expect(document.title).toBe('(!) DeskReps');
    });
    expect(faviconHref()).toBe('/favicon-pending.svg');
  });

  it.each([
    { status: 'snoozed', extra: { snoozedUntil: isoFromLocalTime(10, 55) } },
    { status: 'deferred', extra: { deferredBecause: 'meeting' } },
  ] as const)(
    'goes back to the plain title and icon when the pending reminder turns $status',
    async ({ status, extra }) => {
      const daemon = fakeDaemon({
        state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
      });
      await renderToday(daemon);
      await waitFor(() => {
        expect(document.title).toBe('(!) DeskReps');
      });

      await daemon.sendState(
        stateWith({
          openReminder: reminderWith({ status, ...extra }),
          nextDueAt: null,
        }),
      );

      expect(document.title).toBe('DeskReps');
      expect(faviconHref()).toBe('/favicon.svg');
    },
  );

  it('goes back to the plain title and icon when the pending reminder closes', async () => {
    const daemon = fakeDaemon({
      state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
    });
    await renderToday(daemon);
    await waitFor(() => {
      expect(document.title).toBe('(!) DeskReps');
    });

    await daemon.sendState(stateWith({}));

    await waitFor(() => {
      expect(document.title).toBe('DeskReps');
    });
    expect(faviconHref()).toBe('/favicon.svg');
  });

  it('shows the plain title and icon without an open reminder', async () => {
    await renderToday(fakeDaemon());
    expect(
      screen.getByRole('heading', { level: 2, name: 'Next reminder at 10:45' }),
    ).toBeInTheDocument();

    expect(document.title).toBe('DeskReps');
    expect(faviconHref()).toBe('/favicon.svg');
  });
});

function warningLines(): string[] {
  const section = sectionOf(
    screen.getByRole('heading', { level: 2, name: 'Warnings' }),
  );
  return within(section)
    .getAllByRole('listitem')
    .map((line) => line.textContent.replace(/\s+/g, ' ').trim());
}

describe('Warnings (AC 17)', () => {
  it('shows each warning as one line with the daemon’s message', async () => {
    await renderToday(
      fakeDaemon({
        state: stateWith({
          warnings: [
            {
              code: 'storage_write_failed',
              message: 'The data file could not be written',
            },
            { code: 'mic_check_failed', message: 'The mic check failed' },
          ],
        }),
      }),
    );

    expect(warningLines()).toEqual([
      'Warning: The data file could not be written',
      'Warning: The mic check failed',
    ]);
  });

  it('removes a warning that is gone from the next state, and the area with the last one', async () => {
    const daemon = fakeDaemon({
      state: stateWith({
        warnings: [
          {
            code: 'storage_write_failed',
            message: 'The data file could not be written',
          },
          { code: 'mic_check_failed', message: 'The mic check failed' },
        ],
      }),
    });
    await renderToday(daemon);

    await daemon.sendState(
      stateWith({
        warnings: [
          { code: 'mic_check_failed', message: 'The mic check failed' },
        ],
      }),
    );
    expect(warningLines()).toEqual(['Warning: The mic check failed']);

    await daemon.sendState(stateWith({ warnings: [] }));
    expect(
      screen.queryByRole('heading', { name: 'Warnings' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/The mic check failed/)).not.toBeInTheDocument();
  });

  it('shows no warnings area while there are none', async () => {
    await renderToday(fakeDaemon({ state: stateWith({ warnings: [] }) }));

    expect(
      screen.getByRole('heading', { level: 2, name: 'Next reminder at 10:45' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Warnings' }),
    ).not.toBeInTheDocument();
  });

  it('is not a live region, so a warning does not interrupt', async () => {
    await renderToday(
      fakeDaemon({
        state: stateWith({
          warnings: [
            { code: 'mic_check_failed', message: 'The mic check failed' },
          ],
        }),
      }),
    );

    expect(alertTexts()).toEqual([]);
    expect(screen.getByRole('status')).not.toHaveTextContent(
      'The mic check failed',
    );
  });
});

describe('Data shows as text only (AC 18)', () => {
  const markup = '<img src="x" onerror="window.pwned = true">';

  it('renders exercise names, warning messages and skip reasons as text, never as markup', async () => {
    const user = userEvent.setup();
    await renderToday(
      fakeDaemon({
        state: stateWith({
          openReminder: reminderWith({}),
          nextDueAt: null,
          warnings: [{ code: 'mic_check_failed', message: markup }],
        }),
        exercises: [exerciseWith({ name: '<b>Push-ups</b>' })],
        config: configWith({ skipReasons: ['<i>tired</i>'] }),
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Skip' }));

    expect(screen.getByText('<b>Push-ups</b>: 15 reps')).toBeInTheDocument();
    expect(warningLines()).toEqual([`Warning: ${markup}`]);
    expect(
      screen.getByRole('button', { name: '<i>tired</i>' }),
    ).toBeInTheDocument();
    expect(document.querySelector('main img, main b, main i')).toBeNull();
  });

  it('shows a daemon error message with markup as text', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({
      state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
    });
    daemon.api.snooze.mockRejectedValue(
      daemonError('reminder_not_open', markup),
    );
    await renderToday(daemon);

    await user.click(screen.getByRole('button', { name: 'Snooze 10 min' }));

    expect(
      await findAlertWithText(`Couldn’t snooze. ${markup}.`),
    ).toBeInTheDocument();
    expect(document.querySelector('main img')).toBeNull();
  });
});
