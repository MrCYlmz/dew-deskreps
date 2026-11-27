import { act, cleanup, screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  PauseResponse,
  StateResponse,
} from '../../../../src/api/contract';
import {
  answerUnreadable,
  daemonError,
  daemonUnreachable,
  deferred,
  fakeDaemon,
} from '../../helpers/fakeApiClient';
import {
  alertTexts,
  announcer,
  byWholeText,
  findAlertWithText,
  isBusy,
  pauseSection,
} from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from '../../helpers/renderToday';
import {
  isoFromLocalTime,
  isoTomorrowAt,
  localMoment,
  missedReminderWith,
  reminderWith,
  stateWith,
} from '../../helpers/state';

const notPaused = () => fakeDaemon({ state: stateWith({}) });
const pausedUntil = (until: string) =>
  fakeDaemon({ state: stateWith({ nextDueAt: null, pause: { until } }) });

function minutesField(): HTMLElement {
  return within(pauseSection()).getByRole('spinbutton', { name: 'Minutes' });
}

function untilField(): HTMLElement {
  return within(pauseSection()).getByLabelText('Until');
}

function pauseButton(name: string): HTMLElement {
  return within(pauseSection()).getByRole('button', { name });
}

const minutesError = 'Error: Enter whole minutes from 1 to 1440.';
const untilError = 'Error: Enter a time as HH:MM, for example 12:30.';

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

describe('Pause control while not paused (AC 13)', () => {
  it('shows the quick pause buttons and both pause forms, and no Resume', async () => {
    await renderToday(notPaused());

    const section = pauseSection();
    expect(
      within(section)
        .getAllByRole('button')
        .map((element) => element.textContent.trim()),
    ).toEqual([
      'Pause 15 min',
      'Pause 30 min',
      'Pause 60 min',
      'Pause for minutes',
      'Pause until time',
    ]);
    expect(minutesField()).toHaveAttribute('min', '1');
    expect(minutesField()).toHaveAttribute('max', '1440');
    expect(minutesField()).toHaveAttribute('step', '1');
    expect(minutesField()).toHaveAccessibleDescription('1 to 1440.');
    expect(untilField()).toHaveAttribute('type', 'time');
    expect(
      screen.queryByRole('button', { name: 'Resume' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/^Paused until/)).not.toBeInTheDocument();
  });
});

describe('Pause for minutes (AC 14)', () => {
  it.each([15, 30, 60])(
    'pauses for %i minutes at once from the quick button',
    async (minutes) => {
      const user = userEvent.setup();
      const daemon = notPaused();
      await renderToday(daemon);

      await user.click(pauseButton(`Pause ${String(minutes)} min`));

      expect(daemon.api.pause).toHaveBeenCalledOnce();
      expect(daemon.api.pause).toHaveBeenCalledWith({ minutes });
    },
  );

  it.each([1, 90, 1440])(
    'pauses for %i minutes typed into the Minutes field',
    async (minutes) => {
      const user = userEvent.setup();
      const daemon = notPaused();
      await renderToday(daemon);

      await user.type(minutesField(), String(minutes));
      await user.click(pauseButton('Pause for minutes'));

      expect(daemon.api.pause).toHaveBeenCalledOnce();
      expect(daemon.api.pause).toHaveBeenCalledWith({ minutes });
    },
  );

  it('submits the Minutes field with Enter', async () => {
    const user = userEvent.setup();
    const daemon = notPaused();
    await renderToday(daemon);

    await user.type(minutesField(), '45{Enter}');

    expect(daemon.api.pause).toHaveBeenCalledWith({ minutes: 45 });
  });

  it.each([
    { case: 'empty', typed: '' },
    { case: 'zero', typed: '0' },
    { case: 'above 1440', typed: '1441' },
    { case: 'not whole', typed: '2.5' },
  ])(
    'refuses $case minutes without sending, and focuses the field',
    async ({ typed }) => {
      const user = userEvent.setup();
      const daemon = notPaused();
      await renderToday(daemon);

      if (typed) await user.type(minutesField(), typed);
      await user.click(pauseButton('Pause for minutes'));

      expect(daemon.api.pause).not.toHaveBeenCalled();
      expect(minutesField()).toHaveAttribute('aria-invalid', 'true');
      expect(minutesField()).toHaveAccessibleDescription(
        expect.stringContaining(minutesError) as string,
      );
      expect(minutesField()).toHaveFocus();
    },
  );

  it('clears the minutes error when the field changes', async () => {
    const user = userEvent.setup();
    await renderToday(notPaused());

    await user.click(pauseButton('Pause for minutes'));
    await user.type(minutesField(), '5');

    expect(minutesField()).not.toHaveAttribute('aria-invalid', 'true');
    expect(
      screen.queryByText(byWholeText(minutesError)),
    ).not.toBeInTheDocument();
  });
});

describe('Pause until a time (AC 14)', () => {
  it('sends the time today when it is still ahead, and says so in the hint', async () => {
    const user = userEvent.setup();
    const daemon = notPaused();
    await renderToday(daemon);

    await user.type(untilField(), '12:30');

    expect(untilField()).toHaveAccessibleDescription(
      expect.stringContaining('Pauses until 12:30 today.') as string,
    );
    await user.click(pauseButton('Pause until time'));
    expect(daemon.api.pause).toHaveBeenCalledOnce();
    expect(daemon.api.pause).toHaveBeenCalledWith({
      until: isoFromLocalTime(12, 30),
    });
  });

  it('sends the time tomorrow when it has passed today, and says so in the hint', async () => {
    const user = userEvent.setup();
    const daemon = notPaused();
    await renderToday(daemon);

    await user.type(untilField(), '08:00');

    expect(untilField()).toHaveAccessibleDescription(
      expect.stringContaining('Pauses until 08:00 tomorrow.') as string,
    );
    await user.click(pauseButton('Pause until time'));
    expect(daemon.api.pause).toHaveBeenCalledWith({
      until: isoTomorrowAt(8, 0),
    });
  });

  it('sends tomorrow for the current minute, since it is no longer ahead', async () => {
    vi.setSystemTime(localMoment(12, 30, 20));
    const user = userEvent.setup();
    const daemon = notPaused();
    await renderToday(daemon);

    await user.type(untilField(), '12:30');
    await user.click(pauseButton('Pause until time'));

    expect(daemon.api.pause).toHaveBeenCalledWith({
      until: isoTomorrowAt(12, 30),
    });
  });

  it('sends today for the next minute', async () => {
    vi.setSystemTime(localMoment(12, 29, 59));
    const user = userEvent.setup();
    const daemon = notPaused();
    await renderToday(daemon);

    await user.type(untilField(), '12:30');
    await user.click(pauseButton('Pause until time'));

    expect(daemon.api.pause).toHaveBeenCalledWith({
      until: isoFromLocalTime(12, 30),
    });
  });

  it('submits the Until field with Enter', async () => {
    const user = userEvent.setup();
    const daemon = notPaused();
    await renderToday(daemon);

    await user.type(untilField(), '12:30{Enter}');

    expect(daemon.api.pause).toHaveBeenCalledWith({
      until: isoFromLocalTime(12, 30),
    });
  });

  it('refuses an empty time without sending, and focuses the field', async () => {
    const user = userEvent.setup();
    const daemon = notPaused();
    await renderToday(daemon);

    await user.click(pauseButton('Pause until time'));

    expect(daemon.api.pause).not.toHaveBeenCalled();
    expect(untilField()).toHaveAttribute('aria-invalid', 'true');
    expect(untilField()).toHaveAccessibleDescription(
      expect.stringContaining(untilError) as string,
    );
    expect(untilField()).toHaveFocus();
  });
});

describe('Pause control while paused (AC 13, 14)', () => {
  it('shows the pause end in local time and a Resume button', async () => {
    await renderToday(pausedUntil(isoFromLocalTime(12, 30)));

    const section = pauseSection();
    expect(
      within(section).getByText(byWholeText('Paused until 12:30')),
    ).toBeInTheDocument();
    expect(
      within(section).getByRole('button', { name: 'Resume' }),
    ).toBeInTheDocument();
  });

  it('adds "tomorrow" to a pause end on a later local date', async () => {
    vi.setSystemTime(localMoment(23, 50));
    await renderToday(pausedUntil(isoTomorrowAt(0, 15)));

    expect(
      within(pauseSection()).getByText(
        byWholeText('Paused until 00:15 tomorrow'),
      ),
    ).toBeInTheDocument();
  });

  it('sends Resume', async () => {
    const user = userEvent.setup();
    const daemon = pausedUntil(isoFromLocalTime(12, 30));
    await renderToday(daemon);

    await user.click(pauseButton('Resume'));

    expect(daemon.api.resume).toHaveBeenCalledOnce();
  });

  it('keeps the pause controls under "Change the pause", and a new pause replaces the end time', async () => {
    const user = userEvent.setup();
    const daemon = pausedUntil(isoFromLocalTime(12, 30));
    await renderToday(daemon);

    const section = pauseSection();
    expect(
      within(section).getByRole('heading', { name: 'Change the pause' }),
    ).toBeInTheDocument();
    expect(
      within(section).getByText('A new pause replaces the end time.'),
    ).toBeInTheDocument();
    await user.click(pauseButton('Pause 60 min'));

    expect(daemon.api.pause).toHaveBeenCalledWith({ minutes: 60 });
  });

  it('shows the pause status after the card while a reminder is open', async () => {
    await renderToday(
      fakeDaemon({
        state: stateWith({
          openReminder: reminderWith({}),
          nextDueAt: null,
          pause: { until: isoFromLocalTime(12, 30) },
        }),
      }),
    );

    const card = screen.getByRole('region', { name: 'Time to move' });
    const status = screen.getByText(byWholeText('Paused until 12:30'));
    expect(
      card.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe('Pause control follows the state (AC 15)', () => {
  it('does not show the pause until the next state says so', async () => {
    const user = userEvent.setup();
    const daemon = notPaused();
    await renderToday(daemon);

    await user.click(pauseButton('Pause 15 min'));
    await waitFor(() => {
      expect(announcer()).toHaveTextContent(/^Paused until 12:30\.$/);
    });
    expect(
      screen.queryByRole('button', { name: 'Resume' }),
    ).not.toBeInTheDocument();

    await daemon.sendState(
      stateWith({
        nextDueAt: null,
        pause: { until: isoFromLocalTime(10, 20) },
      }),
    );

    expect(
      within(pauseSection()).getByText(byWholeText('Paused until 10:20')),
    ).toBeInTheDocument();
  });

  it('announces a resume, and shows the next reminder once the state says so', async () => {
    const user = userEvent.setup();
    const daemon = pausedUntil(isoFromLocalTime(12, 30));
    await renderToday(daemon);

    await user.click(pauseButton('Resume'));
    await waitFor(() => {
      expect(announcer()).toHaveTextContent(/^Resumed\.$/);
    });
    await daemon.sendState(stateWith({ nextDueAt: isoFromLocalTime(11, 5) }));

    expect(
      screen.getByRole('heading', { level: 2, name: 'Next reminder at 11:05' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Resume' }),
    ).not.toBeInTheDocument();
  });

  it('marks every pause button busy while a pause is in flight, so a second click sends nothing', async () => {
    const user = userEvent.setup();
    const daemon = notPaused();
    daemon.api.pause.mockReturnValue(deferred<PauseResponse>().promise);
    await renderToday(daemon);

    await user.click(pauseButton('Pause 15 min'));
    await user.click(pauseButton('Pause 15 min'));
    await user.click(pauseButton('Pause 30 min'));

    const section = pauseSection();
    for (const element of within(section).getAllByRole('button')) {
      expect(element).toHaveAttribute('aria-disabled', 'true');
    }
    expect(isBusy(section)).toBe(true);
    expect(daemon.api.pause).toHaveBeenCalledOnce();
    expect(pauseButton('Pause 15 min')).toHaveFocus();
  });

  it("shows a 400 from the pause with the daemon's message at the control", async () => {
    const user = userEvent.setup();
    const daemon = notPaused();
    daemon.api.pause.mockRejectedValue(
      daemonError('invalid_request', 'until must be in the future'),
    );
    await renderToday(daemon);

    await user.type(untilField(), '12:30');
    await user.click(pauseButton('Pause until time'));

    expect(
      await findAlertWithText(
        'Couldn’t pause. until must be in the future.',
        pauseSection(),
      ),
    ).toBeInTheDocument();
    for (const element of within(pauseSection()).getAllByRole('button')) {
      expect(element).not.toHaveAttribute('aria-disabled', 'true');
    }
  });

  it('shows a 409 not_paused from resume at the control', async () => {
    const user = userEvent.setup();
    const daemon = pausedUntil(isoFromLocalTime(12, 30));
    daemon.api.resume.mockRejectedValue(
      daemonError('not_paused', 'Reminders are not paused'),
    );
    await renderToday(daemon);

    await user.click(pauseButton('Resume'));

    expect(
      await findAlertWithText(
        'Couldn’t resume. Reminders are not paused.',
        pauseSection(),
      ),
    ).toBeInTheDocument();
  });

  it.each([
    {
      case: 'the daemon is unreachable',
      error: () => daemonUnreachable(),
      text: 'Couldn’t pause. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    },
    {
      case: 'the answer breaks the contract',
      error: () => answerUnreadable(),
      text: 'Couldn’t pause. The daemon’s answer could not be read. Reload the page; if it happens again, update DeskReps.',
    },
  ])('shows a failed pause when $case', async ({ error, text }) => {
    const user = userEvent.setup();
    const daemon = notPaused();
    daemon.api.pause.mockRejectedValue(error());
    await renderToday(daemon);

    await user.click(pauseButton('Pause 30 min'));

    expect(await findAlertWithText(text, pauseSection())).toBeInTheDocument();
  });
});

describe('Pause control errors while the state stays the same (AC 10, review n1)', () => {
  it('keeps the pause error when the state refetched after a Done on a missed reminder is unchanged', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({
      state: stateWith({}),
      missed: [missedReminderWith({})],
    });
    daemon.api.pause.mockRejectedValue(
      daemonError('storage_error', 'The data file could not be written'),
    );
    await renderToday(daemon);
    await user.click(pauseButton('Pause 15 min'));
    await findAlertWithText(
      'Couldn’t pause. The data file could not be written.',
      pauseSection(),
    );
    const refetchedState = deferred<StateResponse>();
    daemon.api.getState.mockReturnValueOnce(refetchedState.promise);
    daemon.changeOnWrite(() => {
      daemon.missed = [];
    });

    await user.click(
      screen.getByRole('button', { name: 'Done, 10:32 reminder' }),
    );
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
    expect(alertTexts(pauseSection())).toEqual([
      'Couldn’t pause. The data file could not be written.',
    ]);
  });
});

describe('Pause control after a successful action (AC 15, review M2)', () => {
  it('refetches the state after a pause, so the pause shows with the stream closed for good', async () => {
    const user = userEvent.setup();
    const daemon = notPaused();
    await renderToday(daemon);
    await daemon.closeStream();
    daemon.changeOnWrite(() => {
      daemon.state = stateWith({
        nextDueAt: null,
        pause: { until: isoFromLocalTime(12, 30) },
      });
    });

    await user.click(pauseButton('Pause 15 min'));

    expect(
      await within(pauseSection()).findByText(
        byWholeText('Paused until 12:30'),
      ),
    ).toBeInTheDocument();
    expect(pauseButton('Resume')).toBeInTheDocument();
    expect(daemon.api.getState).toHaveBeenCalledTimes(2);
  });

  it('refetches the state after a resume, so the next reminder shows with the stream closed for good', async () => {
    const user = userEvent.setup();
    const daemon = pausedUntil(isoFromLocalTime(12, 30));
    await renderToday(daemon);
    await daemon.closeStream();
    daemon.changeOnWrite(() => {
      daemon.state = stateWith({ nextDueAt: isoFromLocalTime(11, 5) });
    });

    await user.click(pauseButton('Resume'));

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Next reminder at 11:05',
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Resume' }),
    ).not.toBeInTheDocument();
  });
});

describe('Pause inputs while the pause changes (review m1, m2)', () => {
  it('keeps typed Minutes and Until values, and the Until hint, when another client’s pause starts and ends', async () => {
    const user = userEvent.setup();
    const daemon = notPaused();
    await renderToday(daemon);

    await user.type(minutesField(), '45');
    await user.type(untilField(), '12:30');
    await daemon.sendState(
      stateWith({ nextDueAt: null, pause: { until: isoFromLocalTime(11, 0) } }),
    );

    expect(minutesField()).toHaveValue(45);
    expect(untilField()).toHaveValue('12:30');
    expect(untilField()).toHaveAccessibleDescription(
      expect.stringContaining('Pauses until 12:30 today.') as string,
    );

    await daemon.sendState(stateWith({ nextDueAt: isoFromLocalTime(11, 5) }));

    expect(minutesField()).toHaveValue(45);
    expect(untilField()).toHaveValue('12:30');
    expect(untilField()).toHaveAccessibleDescription(
      expect.stringContaining('Pauses until 12:30 today.') as string,
    );
  });

  it('leaves focus in Minutes while the user types and another client’s pause starts', async () => {
    const user = userEvent.setup();
    const daemon = notPaused();
    await renderToday(daemon);

    await user.type(minutesField(), '4');
    await daemon.sendState(
      stateWith({ nextDueAt: null, pause: { until: isoFromLocalTime(11, 0) } }),
    );
    await user.keyboard('5');

    expect(minutesField()).toHaveFocus();
    expect(minutesField()).toHaveValue(45);
  });

  it('leaves focus in Minutes when another client changes the pause end', async () => {
    const user = userEvent.setup();
    const daemon = pausedUntil(isoFromLocalTime(12, 30));
    await renderToday(daemon);

    await user.type(minutesField(), '4');
    await daemon.sendState(
      stateWith({ nextDueAt: null, pause: { until: isoFromLocalTime(13, 0) } }),
    );

    expect(
      within(pauseSection()).getByText(byWholeText('Paused until 13:00')),
    ).toBeInTheDocument();
    expect(minutesField()).toHaveFocus();
  });

  it('leaves focus in Minutes when the pause end loses "tomorrow" at local midnight', async () => {
    vi.setSystemTime(localMoment(23, 58));
    const user = userEvent.setup();
    const daemon = pausedUntil(isoTomorrowAt(8, 0));
    await renderToday(daemon);
    expect(
      within(pauseSection()).getByText(
        byWholeText('Paused until 08:00 tomorrow'),
      ),
    ).toBeInTheDocument();

    await user.type(minutesField(), '4');
    vi.setSystemTime(new Date(2026, 10, 20, 0, 1));
    await daemon.sendState(
      stateWith({ nextDueAt: null, pause: { until: isoTomorrowAt(8, 0) } }),
    );

    expect(
      within(pauseSection()).getByText(byWholeText('Paused until 08:00')),
    ).toBeInTheDocument();
    expect(minutesField()).toHaveFocus();
  });
});
