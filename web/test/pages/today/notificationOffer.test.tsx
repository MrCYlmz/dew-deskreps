import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StateResponse, Warning } from '../../../../src/api/contract';
import { App } from '../../../src/App';
import { renderExercises, resetRoute } from '../../helpers/exercises';
import {
  daemonUnreachable,
  deferred,
  fakeDaemon,
} from '../../helpers/fakeApiClient';
import {
  FakeNotification,
  installNotifications,
  removePermissionsApi,
  uninstallNotifications,
} from '../../helpers/fakeNotification';
import { isBefore, pageColumns } from '../../helpers/pageColumns';
import {
  announcer,
  byWholeText,
  findAlertWithText,
  missedSection,
  pauseSection,
} from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from '../../helpers/renderToday';
import {
  localMoment,
  missedReminderWith,
  reminderWith,
  stateWith,
} from '../../helpers/state';

// The "Turn on notifications" offer on Today (GH-55 AC 1; UI draft §3,
// open questions 1, 2, 7, 8, 10).

const offerHeading = 'Get reminders in this tab';
const offerText =
  'With notifications on, a reminder shows as a browser notification. Click it to bring this tab to the front with the log form open. Until then, reminders show as desktop notifications.';
const offerTextWithoutDesktop =
  'With notifications on, a reminder shows as a browser notification. Click it to bring this tab to the front with the log form open. Until then, reminders show only on this page.';
const turnOn = 'Turn on notifications';
const grantedAnnouncement =
  'Notifications are on. Reminders show as browser notifications while this tab is open.';
const deniedAnnouncement =
  'Notifications are blocked. Reminders show as desktop notifications. To allow them later, use the site settings in the address bar.';
const unreachableOnLoad =
  'Can’t reach the daemon. Check that DeskReps is running, then reload the page.';

function offer(): HTMLElement {
  return screen.getByRole('region', { name: offerHeading });
}

function queryOffer(): HTMLElement | null {
  return screen.queryByRole('region', { name: offerHeading });
}

function turnOnButton(): HTMLElement {
  return within(offer()).getByRole('button', { name: turnOn });
}

function missedHeading(): HTMLElement {
  return screen.getByRole('heading', { level: 2, name: 'Missed today' });
}

function minutesField(): HTMLElement {
  return within(pauseSection()).getByRole('spinbutton', { name: 'Minutes' });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(localMoment(11, 0));
  installFaviconLink();
});

afterEach(() => {
  cleanup();
  removeFaviconLinks();
  resetRoute();
  uninstallNotifications();
  vi.useRealTimers();
});

describe('The offer while the permission is undecided (AC 1, UI draft §3.1)', () => {
  it('shows the offer with its heading, text and button', async () => {
    installNotifications('default');
    await renderToday(fakeDaemon());

    const region = await screen.findByRole('region', { name: offerHeading });
    expect(
      within(region).getByRole('heading', { level: 2, name: offerHeading }),
    ).toBeInTheDocument();
    expect(
      within(region).getByText(byWholeText(offerText)),
    ).toBeInTheDocument();
    expect(
      within(region).getByRole('button', { name: turnOn }),
    ).toBeInTheDocument();
  });

  it.each(['notify_send_missing', 'notify_send_too_old'] as const)(
    'ends the text with “only on this page” while the state warns %s (§5)',
    async (code) => {
      installNotifications('default');
      const warning: Warning = {
        code,
        message: 'notify-send is missing; reminders show in the web UI only',
      };
      await renderToday(
        fakeDaemon({ state: stateWith({ warnings: [warning] }) }),
      );

      const region = await screen.findByRole('region', { name: offerHeading });
      expect(
        within(region).getByText(byWholeText(offerTextWithoutDesktop)),
      ).toBeInTheDocument();
      expect(
        within(region).queryByText(byWholeText(offerText)),
      ).not.toBeInTheDocument();
    },
  );

  it('opens the secondary column, before Missed today (UI draft §3.1, Q10)', async () => {
    installNotifications('default');
    await renderToday(fakeDaemon({ missed: [missedReminderWith({})] }));
    const region = await screen.findByRole('region', { name: offerHeading });

    const { secondary } = pageColumns(pauseSection(), missedSection());

    expect(secondary.contains(region)).toBe(true);
    expect(isBefore(region, missedSection())).toBe(true);
    const first = secondary.firstElementChild;
    expect(first === region || first?.contains(region)).toBe(true);
  });

  it.each([
    { case: 'no reminder open', state: stateWith({}) },
    {
      case: 'a pending reminder',
      state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
    },
    {
      case: 'reminders paused',
      state: stateWith({
        nextDueAt: null,
        pause: { until: new Date(2026, 10, 19, 12, 30).toISOString() },
      }),
    },
  ] satisfies { case: string; state: StateResponse }[])(
    'shows the offer with $case (UI draft §3.3)',
    async ({ state }) => {
      installNotifications('default');
      await renderToday(fakeDaemon({ state }));

      expect(
        await screen.findByRole('region', { name: offerHeading }),
      ).toBeInTheDocument();
    },
  );

  it('does not show the offer on the Exercises view (UI draft Q1)', async () => {
    installNotifications('default');
    await renderExercises(fakeDaemon());

    expect(
      screen.getByRole('heading', { level: 2, name: 'Exercises' }),
    ).toBeInTheDocument();
    expect(queryOffer()).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: turnOn }),
    ).not.toBeInTheDocument();
  });
});

describe('No offer where the draft shows none (UI draft §3.2, Q8)', () => {
  it.each(['granted', 'denied'] as const)(
    'shows no offer and announces nothing when the permission is already %s on load',
    async (permission) => {
      installNotifications(permission);
      await renderToday(fakeDaemon());

      expect(missedHeading()).toBeInTheDocument();
      expect(queryOffer()).not.toBeInTheDocument();
      expect(announcer()).toHaveTextContent(/^$/);
    },
  );

  it('shows no offer in a browser without the Notification API', async () => {
    await renderToday(fakeDaemon());

    expect(missedHeading()).toBeInTheDocument();
    expect(queryOffer()).not.toBeInTheDocument();
  });

  it('shows only the loading line, no offer, while Today loads', async () => {
    installNotifications('default');
    const daemon = fakeDaemon();
    const state = deferred<StateResponse>();
    daemon.api.getState.mockReturnValueOnce(state.promise);
    render(<App api={daemon.api} />);

    expect(await screen.findByText('Loading…')).toBeInTheDocument();
    expect(queryOffer()).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: turnOn }),
    ).not.toBeInTheDocument();
  });

  it('shows only the unreachable alert, no offer, when the daemon is unreachable on load', async () => {
    installNotifications('default');
    const daemon = fakeDaemon();
    daemon.api.getState.mockRejectedValue(daemonUnreachable());
    render(<App api={daemon.api} />);

    expect(await findAlertWithText(unreachableOnLoad)).toBeInTheDocument();
    expect(queryOffer()).not.toBeInTheDocument();
  });
});

describe('Asking the browser (AC 1, UI draft §3.2, §3.4)', () => {
  it('asks the browser for permission when the button is activated', async () => {
    const user = userEvent.setup();
    installNotifications('default');
    await renderToday(fakeDaemon());

    await user.click(await screen.findByRole('button', { name: turnOn }));

    expect(FakeNotification.requestPermission).toHaveBeenCalledOnce();
  });

  it.each(['{Enter}', ' '])(
    'asks the browser when the focused button gets %s',
    async (key) => {
      const user = userEvent.setup();
      installNotifications('default');
      await renderToday(fakeDaemon());
      (await screen.findByRole('button', { name: turnOn })).focus();

      await user.keyboard(key);

      expect(FakeNotification.requestPermission).toHaveBeenCalledOnce();
    },
  );

  it('keeps the button busy, focused and labelled while the prompt is open, and ignores more clicks', async () => {
    const user = userEvent.setup();
    installNotifications('default');
    await renderToday(fakeDaemon());

    await user.click(await screen.findByRole('button', { name: turnOn }));
    await user.click(turnOnButton());

    expect(turnOnButton()).toHaveAttribute('aria-disabled', 'true');
    expect(turnOnButton()).toHaveFocus();
    expect(FakeNotification.requestPermission).toHaveBeenCalledOnce();
  });

  it('removes the offer and announces it when the answer is Allow', async () => {
    const user = userEvent.setup();
    const browser = installNotifications('default');
    await renderToday(fakeDaemon());
    await user.click(await screen.findByRole('button', { name: turnOn }));

    await browser.answerPrompt('granted');

    await waitFor(() => {
      expect(queryOffer()).not.toBeInTheDocument();
    });
    expect(announcer()).toHaveTextContent(grantedAnnouncement);
  });

  it('removes the offer and announces it when the answer is Block', async () => {
    const user = userEvent.setup();
    const browser = installNotifications('default');
    await renderToday(fakeDaemon());
    await user.click(await screen.findByRole('button', { name: turnOn }));

    await browser.answerPrompt('denied');

    await waitFor(() => {
      expect(queryOffer()).not.toBeInTheDocument();
    });
    expect(announcer()).toHaveTextContent(deniedAnnouncement);
  });

  it('follows the answer in a browser that fires no change event for it', async () => {
    const user = userEvent.setup();
    const browser = installNotifications('default');
    await renderToday(fakeDaemon());
    await user.click(await screen.findByRole('button', { name: turnOn }));

    await browser.answerPrompt('granted', { changeEvent: false });

    await waitFor(() => {
      expect(queryOffer()).not.toBeInTheDocument();
    });
    expect(announcer()).toHaveTextContent(grantedAnnouncement);
  });

  it('keeps the offer, no longer busy and focused, when the prompt is dismissed without an answer', async () => {
    const user = userEvent.setup();
    const browser = installNotifications('default');
    await renderToday(fakeDaemon());
    await user.click(await screen.findByRole('button', { name: turnOn }));

    await browser.answerPrompt('default');

    await waitFor(() => {
      expect(turnOnButton()).not.toHaveAttribute('aria-disabled');
    });
    expect(turnOnButton()).toHaveFocus();
    expect(announcer()).toHaveTextContent(/^$/);
  });

  it('asks again when the button is activated after a dismissed prompt', async () => {
    const user = userEvent.setup();
    const browser = installNotifications('default');
    await renderToday(fakeDaemon());
    await user.click(await screen.findByRole('button', { name: turnOn }));
    await browser.answerPrompt('default');
    await waitFor(() => {
      expect(turnOnButton()).not.toHaveAttribute('aria-disabled');
    });

    await user.click(turnOnButton());

    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(2);
  });
});

describe('A browser without the Permissions API (UI draft §3.2)', () => {
  it('shows the offer and follows the answer to its own request', async () => {
    const user = userEvent.setup();
    const browser = installNotifications('default');
    removePermissionsApi();
    await renderToday(fakeDaemon());

    await user.click(await screen.findByRole('button', { name: turnOn }));
    await browser.answerPrompt('granted', { changeEvent: false });

    await waitFor(() => {
      expect(queryOffer()).not.toBeInTheDocument();
    });
    expect(announcer()).toHaveTextContent(grantedAnnouncement);
  });
});

describe('Focus after the answer (UI draft §3.4)', () => {
  it.each(['granted', 'denied'] as const)(
    'moves focus from the button to the Missed today heading when the answer is %s',
    async (answer) => {
      const user = userEvent.setup();
      const browser = installNotifications('default');
      await renderToday(fakeDaemon());
      await user.click(await screen.findByRole('button', { name: turnOn }));

      await browser.answerPrompt(answer);

      await waitFor(() => {
        expect(missedHeading()).toHaveFocus();
      });
    },
  );

  it('leaves focus where the user moved it while the prompt was open', async () => {
    const user = userEvent.setup();
    const browser = installNotifications('default');
    await renderToday(fakeDaemon());
    await user.click(await screen.findByRole('button', { name: turnOn }));
    await user.click(minutesField());

    await browser.answerPrompt('granted');

    await waitFor(() => {
      expect(queryOffer()).not.toBeInTheDocument();
    });
    expect(minutesField()).toHaveFocus();
  });
});

describe('The offer follows the permission from elsewhere (UI draft §3.2)', () => {
  it('brings the offer back when the permission is reset to undecided', async () => {
    const browser = installNotifications('granted');
    await renderToday(fakeDaemon());

    await browser.changePermission('default');

    expect(
      await screen.findByRole('region', { name: offerHeading }),
    ).toBeInTheDocument();
    expect(announcer()).toHaveTextContent(/^$/);
  });

  it.each(['granted', 'denied'] as const)(
    'removes the offer when the permission becomes %s in the site settings',
    async (permission) => {
      const browser = installNotifications('default');
      await renderToday(fakeDaemon());
      await screen.findByRole('region', { name: offerHeading });

      await browser.changePermission(permission);

      await waitFor(() => {
        expect(queryOffer()).not.toBeInTheDocument();
      });
    },
  );

  it('leaves focus in place when the offer comes back', async () => {
    const user = userEvent.setup();
    const browser = installNotifications('granted');
    await renderToday(fakeDaemon());
    await user.click(minutesField());

    await browser.changePermission('default');

    await screen.findByRole('region', { name: offerHeading });
    expect(minutesField()).toHaveFocus();
  });

  it('leaves focus in place when the offer comes back after an earlier answer', async () => {
    const user = userEvent.setup();
    const browser = installNotifications('default');
    await renderToday(fakeDaemon());
    await user.click(await screen.findByRole('button', { name: turnOn }));
    await browser.answerPrompt('granted');
    await waitFor(() => {
      expect(missedHeading()).toHaveFocus();
    });
    await user.click(document.body);

    await browser.changePermission('default');

    await screen.findByRole('region', { name: offerHeading });
    expect(document.body).toHaveFocus();
  });

  it('moves focus to the Missed today heading when the offer goes from elsewhere with focus on its button', async () => {
    const browser = installNotifications('default');
    await renderToday(fakeDaemon());
    (await screen.findByRole('button', { name: turnOn })).focus();

    await browser.changePermission('granted');

    await waitFor(() => {
      expect(missedHeading()).toHaveFocus();
    });
  });
});
