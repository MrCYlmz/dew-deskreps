import { act, cleanup, screen, waitFor } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ShowNotificationEvent,
  StateResponse,
} from '../../src/api/contract';
import { renderExercises, resetRoute } from './helpers/exercises';
import { fakeDaemon, type FakeDaemon } from './helpers/fakeApiClient';
import {
  FakeNotification,
  installNotifications,
  theVisibleNotification,
  uninstallNotifications,
  visibleNotifications,
} from './helpers/fakeNotification';
import {
  findLogForm,
  logFields,
  logStatusLine,
  manualLogButton,
  openLogForms,
  resetTabVisibility,
  setTabVisibility,
} from './helpers/logForm';
import { alertTexts, announcer } from './helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from './helpers/renderToday';
import {
  MISSED_REMINDER_ID,
  OPEN_REMINDER_ID,
  isoFromLocalTime,
  localMoment,
  missedReminderWith,
  reminderWith,
  stateWith,
} from './helpers/state';

// The tab side of GH-55: the stream says whether the tab can show
// notifications (AC 2), the browser notification from showNotification
// (AC 4), its click (AC 5) and its closing (AC 6). SPEC §5, §7, FR-9, A60–A62,
// SR-31; UI draft §4.

const pending = stateWith({ openReminder: reminderWith({}), nextDueAt: null });

const reminderNotification: ShowNotificationEvent = {
  reminderId: OPEN_REMINDER_ID,
  title: 'Time to move',
  body: 'Push-ups: 15 reps?\nClick to log something else.',
};

const forOpenReminder = 'Log for the 10:00 reminder';
const resolvedNotice =
  'That reminder is already done or skipped. Use Log to log something.';
const markerTitle = '(!) Log form open – DeskReps';

function withPending(): FakeDaemon {
  return fakeDaemon({ state: pending });
}

function expectNoWrites(daemon: FakeDaemon): void {
  for (const write of [
    daemon.api.done,
    daemon.api.snooze,
    daemon.api.skip,
    daemon.api.logEntries,
    daemon.api.pause,
    daemon.api.resume,
  ]) {
    expect(write).not.toHaveBeenCalled();
  }
}

async function clickNotification(
  notification: FakeNotification,
): Promise<void> {
  await act(() => {
    notification.click();
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(localMoment(10, 5));
  installFaviconLink();
});

afterEach(() => {
  cleanup();
  removeFaviconLinks();
  resetTabVisibility();
  resetRoute();
  uninstallNotifications();
  vi.useRealTimers();
});

describe('The tab tells the daemon whether it can show notifications (AC 2, A60)', () => {
  it('connects once, claiming notifications, when the permission is granted on load', async () => {
    installNotifications('granted');
    const daemon = fakeDaemon();

    await renderToday(daemon);

    expect(daemon.openStreams()).toEqual([{ notifications: true }]);
    expect(daemon.api.subscribe).toHaveBeenCalledOnce();
  });

  it.each(['default', 'denied'] as const)(
    'connects without claiming notifications when the permission is %s',
    async (permission) => {
      installNotifications(permission);
      const daemon = fakeDaemon();

      await renderToday(daemon);

      expect(daemon.openStreams()).toEqual([{ notifications: false }]);
    },
  );

  it('connects without claiming notifications in a browser without the Notification API', async () => {
    const daemon = fakeDaemon();

    await renderToday(daemon);

    expect(daemon.openStreams()).toEqual([{ notifications: false }]);
  });

  it('connects again, claiming notifications, once the user allows them', async () => {
    const user = userEvent.setup();
    const browser = installNotifications('default');
    const daemon = fakeDaemon();
    await renderToday(daemon);

    await user.click(
      await screen.findByRole('button', { name: 'Turn on notifications' }),
    );
    await browser.answerPrompt('granted');

    await waitFor(() => {
      expect(daemon.openStreams()).toEqual([{ notifications: true }]);
    });
  });

  it('keeps one stream without the claim when the user blocks notifications', async () => {
    const user = userEvent.setup();
    const browser = installNotifications('default');
    const daemon = fakeDaemon();
    await renderToday(daemon);

    await user.click(
      await screen.findByRole('button', { name: 'Turn on notifications' }),
    );
    await browser.answerPrompt('denied');

    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: 'Turn on notifications' }),
      ).not.toBeInTheDocument();
    });
    expect(daemon.openStreams()).toEqual([{ notifications: false }]);
  });

  it.each(['denied', 'default'] as const)(
    'connects again without the claim when the permission changes from granted to %s elsewhere',
    async (permission) => {
      const browser = installNotifications('granted');
      const daemon = fakeDaemon();
      await renderToday(daemon);
      expect(daemon.openStreams()).toEqual([{ notifications: true }]);

      await browser.changePermission(permission);

      await waitFor(() => {
        expect(daemon.openStreams()).toEqual([{ notifications: false }]);
      });
    },
  );

  it('connects again, claiming notifications, when the permission is granted elsewhere while Exercises shows', async () => {
    const browser = installNotifications('default');
    const daemon = fakeDaemon();
    await renderExercises(daemon);

    await browser.changePermission('granted');

    await waitFor(() => {
      expect(daemon.openStreams()).toEqual([{ notifications: true }]);
    });
  });

  it('refetches what Today shows only once the new stream is connected, which its first state shows', async () => {
    const browser = installNotifications('default');
    const daemon = fakeDaemon();
    await renderToday(daemon);
    const refetches = [
      daemon.api.getMissedReminders,
      daemon.api.getEntries,
      daemon.api.getExercises,
      daemon.api.getConfig,
    ];
    const callsBefore = refetches.map((fetch) => fetch.mock.calls.length);

    await browser.changePermission('granted');
    await waitFor(() => {
      expect(daemon.openStreams()).toEqual([{ notifications: true }]);
    });

    // Refetched before the new stream is connected, a change in between
    // would be missed (`changed` events reach only a connected stream).
    expect(refetches.map((fetch) => fetch.mock.calls.length)).toEqual(
      callsBefore,
    );

    await daemon.sendState(daemon.state);

    await waitFor(() => {
      expect(refetches.map((fetch) => fetch.mock.calls.length)).toEqual(
        callsBefore.map((calls) => calls + 1),
      );
    });
  });

  it('keeps the view live on the new stream, without a stopped warning', async () => {
    const browser = installNotifications('default');
    const daemon = fakeDaemon();
    await renderToday(daemon);
    await browser.changePermission('granted');
    await waitFor(() => {
      expect(daemon.openStreams()).toEqual([{ notifications: true }]);
    });

    await daemon.sendState(pending);

    expect(
      await screen.findByRole('button', { name: 'Done' }),
    ).toBeInTheDocument();
    expect(alertTexts()).toEqual([]);
  });
});

describe('The browser notification (AC 4, SPEC §5, SR-31)', () => {
  it('shows one notification with the event’s title and body, tagged with the reminder, staying and silent', async () => {
    installNotifications('granted');
    const daemon = withPending();
    await renderToday(daemon);

    await daemon.sendShowNotification(reminderNotification);

    expect(FakeNotification.created).toHaveLength(1);
    const notification = theVisibleNotification();
    expect(notification.title).toBe('Time to move');
    expect(notification.options).toEqual({
      body: 'Push-ups: 15 reps?\nClick to log something else.',
      tag: OPEN_REMINDER_ID,
      requireInteraction: true,
      silent: true,
    });
  });

  it('shows the texts without a usable suggestion as sent', async () => {
    installNotifications('granted');
    const daemon = withPending();
    await renderToday(daemon);

    await daemon.sendShowNotification({
      ...reminderNotification,
      body: 'No exercise to suggest.\nClick to log one.',
    });

    expect(theVisibleNotification().options?.body).toBe(
      'No exercise to suggest.\nClick to log one.',
    );
  });

  it('passes an exercise name with markup on as plain text (A61)', async () => {
    installNotifications('granted');
    const daemon = withPending();
    await renderToday(daemon);

    await daemon.sendShowNotification({
      ...reminderNotification,
      body: 'Dips & <rings>: 15 reps?\nClick to log something else.',
    });

    const notification = theVisibleNotification();
    expect(notification.title).toBe('Time to move');
    expect(notification.options?.body).toBe(
      'Dips & <rings>: 15 reps?\nClick to log something else.',
    );
  });

  it('shows one notification after a nag, with the nag’s texts (FR-12)', async () => {
    installNotifications('granted');
    const daemon = withPending();
    await renderToday(daemon);
    await daemon.sendShowNotification(reminderNotification);

    await daemon.sendShowNotification({
      ...reminderNotification,
      body: 'Plank: 45 seconds?\nClick to log something else.',
    });

    const notification = theVisibleNotification();
    expect(notification.options?.tag).toBe(OPEN_REMINDER_ID);
    expect(notification.options?.body).toBe(
      'Plank: 45 seconds?\nClick to log something else.',
    );
  });

  it('shows the notification while the Exercises view is open', async () => {
    installNotifications('granted');
    const daemon = withPending();
    await renderExercises(daemon);

    await daemon.sendShowNotification(reminderNotification);

    expect(theVisibleNotification().title).toBe('Time to move');
  });
});

describe('Clicking the browser notification (AC 5, FR-9, UI draft §4.3)', () => {
  it('brings the tab to the front, closes the notification and opens the log form for its reminder', async () => {
    const browser = installNotifications('granted');
    const daemon = withPending();
    await renderToday(daemon);
    await daemon.sendShowNotification(reminderNotification);
    const notification = theVisibleNotification();

    await clickNotification(notification);

    expect(browser.focus).toHaveBeenCalled();
    expect(notification.closed).toBe(true);
    expect(visibleNotifications()).toEqual([]);
    const form = await findLogForm(forOpenReminder);
    await waitFor(() => {
      expect(logFields(form).exercise()).toHaveFocus();
    });
    expect(logFields(form).exercise()).toHaveDisplayValue('Push-ups');
    expect(logFields(form).amount()).toHaveValue(15);
    expect(openLogForms()).toEqual([form]);
  });

  it('tells the daemon nothing', async () => {
    installNotifications('granted');
    const daemon = withPending();
    await renderToday(daemon);
    await daemon.sendShowNotification(reminderNotification);

    await clickNotification(theVisibleNotification());

    await findLogForm(forOpenReminder);
    expectNoWrites(daemon);
  });

  it('opens the form for a missed reminder of today', async () => {
    installNotifications('granted');
    const daemon = fakeDaemon({ missed: [missedReminderWith({})] });
    await renderToday(daemon);
    await daemon.sendShowNotification({
      ...reminderNotification,
      reminderId: MISSED_REMINDER_ID,
    });

    await clickNotification(theVisibleNotification());

    expect(await findLogForm('Log for the 10:32 reminder')).toBeInTheDocument();
  });

  it('switches from Exercises to Today and opens the form there', async () => {
    installNotifications('granted');
    const daemon = withPending();
    await renderExercises(daemon);
    await daemon.sendShowNotification(reminderNotification);

    await clickNotification(theVisibleNotification());

    expect(await findLogForm(forOpenReminder)).toBeInTheDocument();
    expect(window.location.hash).toBe('#/');
    expect(
      screen.queryByRole('heading', { level: 2, name: 'Exercises' }),
    ).not.toBeInTheDocument();
  });

  it('keeps the input of a form already open for the same reminder', async () => {
    const user = userEvent.setup();
    installNotifications('granted');
    const daemon = withPending();
    await renderToday(daemon);
    await user.click(screen.getByRole('button', { name: 'Log other…' }));
    const amount = logFields(await findLogForm(forOpenReminder)).amount();
    await user.clear(amount);
    await user.type(amount, '30');
    await daemon.sendShowNotification(reminderNotification);

    await clickNotification(theVisibleNotification());

    const form = await findLogForm(forOpenReminder);
    expect(openLogForms()).toEqual([form]);
    expect(logFields(form).amount()).toHaveValue(30);
    await waitFor(() => {
      expect(logFields(form).exercise()).toHaveFocus();
    });
  });

  it('opens no form for a reminder resolved meanwhile, and says so', async () => {
    installNotifications('granted');
    const daemon = withPending();
    await renderToday(daemon);
    await daemon.sendShowNotification(reminderNotification);
    const notification = theVisibleNotification();

    // The click was already on its way when the state that resolved the
    // reminder arrived.
    await daemon.sendState(stateWith({}));
    await clickNotification(notification);

    await waitFor(() => {
      expect(logStatusLine(resolvedNotice)).toBeInTheDocument();
    });
    expect(announcer()).toHaveTextContent(resolvedNotice);
    expect(openLogForms()).toEqual([]);
    expect(manualLogButton()).toBeInTheDocument();
    expectNoWrites(daemon);
  });

  it('marks the tab title when the browser did not bring the tab to the front (GH-23 marker)', async () => {
    installNotifications('granted');
    const daemon = withPending();
    await renderToday(daemon);
    await daemon.sendShowNotification(reminderNotification);
    await setTabVisibility('hidden');

    await clickNotification(theVisibleNotification());

    await findLogForm(forOpenReminder);
    await waitFor(() => {
      expect(document.title).toBe(markerTitle);
    });
  });

  it('opens nothing when the user closes the notification instead', async () => {
    installNotifications('granted');
    const daemon = withPending();
    await renderToday(daemon);
    await daemon.sendShowNotification(reminderNotification);

    await act(() => {
      theVisibleNotification().close();
    });

    expect(openLogForms()).toEqual([]);
    expect(manualLogButton()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
    expectNoWrites(daemon);
  });
});

describe('Closing the browser notification (AC 6, SPEC §5, A62)', () => {
  it('closes the notification on closeNotification for its reminder', async () => {
    installNotifications('granted');
    const daemon = withPending();
    await renderToday(daemon);
    await daemon.sendShowNotification(reminderNotification);

    await daemon.sendCloseNotification(OPEN_REMINDER_ID);

    expect(visibleNotifications()).toEqual([]);
  });

  it('keeps the notification on closeNotification for another reminder', async () => {
    installNotifications('granted');
    const daemon = withPending();
    await renderToday(daemon);
    await daemon.sendShowNotification(reminderNotification);

    await daemon.sendCloseNotification(MISSED_REMINDER_ID);

    expect(theVisibleNotification().options?.tag).toBe(OPEN_REMINDER_ID);
  });

  it('closes the notification on closeNotification while Exercises shows', async () => {
    installNotifications('granted');
    const daemon = withPending();
    await renderExercises(daemon);
    await daemon.sendShowNotification(reminderNotification);

    await daemon.sendCloseNotification(OPEN_REMINDER_ID);

    expect(visibleNotifications()).toEqual([]);
  });

  it.each([
    { case: 'no reminder open', state: stateWith({}) },
    {
      case: 'its reminder snoozed',
      state: stateWith({
        openReminder: reminderWith({
          status: 'snoozed',
          snoozedUntil: isoFromLocalTime(10, 15),
          snoozeCount: 1,
        }),
        nextDueAt: null,
      }),
    },
    {
      case: 'its reminder deferred by a meeting',
      state: stateWith({
        openReminder: reminderWith({
          status: 'deferred',
          deferredBecause: 'meeting',
        }),
        nextDueAt: null,
      }),
    },
    {
      case: 'another reminder pending',
      state: stateWith({
        openReminder: reminderWith({ id: MISSED_REMINDER_ID }),
        nextDueAt: null,
      }),
    },
    {
      case: 'its reminder pending while paused',
      state: stateWith({
        openReminder: reminderWith({}),
        nextDueAt: null,
        pause: { until: isoFromLocalTime(12, 30) },
      }),
    },
  ] satisfies { case: string; state: StateResponse }[])(
    'closes the notification on a state with $case',
    async ({ state }) => {
      installNotifications('granted');
      const daemon = withPending();
      await renderToday(daemon);
      await daemon.sendShowNotification(reminderNotification);

      await daemon.sendState(state);

      expect(visibleNotifications()).toEqual([]);
    },
  );

  it('keeps the notification on a state with its reminder pending and not paused', async () => {
    installNotifications('granted');
    const daemon = withPending();
    await renderToday(daemon);
    await daemon.sendShowNotification(reminderNotification);

    await daemon.sendState(pending);

    expect(theVisibleNotification().options?.tag).toBe(OPEN_REMINDER_ID);
  });

  it('closes the notification on a state that no longer has its reminder while Exercises shows', async () => {
    installNotifications('granted');
    const daemon = withPending();
    await renderExercises(daemon);
    await daemon.sendShowNotification(reminderNotification);

    await daemon.sendState(stateWith({}));

    expect(visibleNotifications()).toEqual([]);
  });
});
