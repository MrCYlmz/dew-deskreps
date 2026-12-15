import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/App';
import {
  answerUnreadable,
  daemonUnreachable,
  deferred,
  fakeDaemon,
} from '../../helpers/fakeApiClient';
import {
  activeRow,
  activeSection,
  archivedRow,
  archivedSection,
  button,
  plankWithMax,
  pullUps,
  renderExercises,
  resetRoute,
  rowsOf,
  squats,
  startAt,
  wallSit,
} from '../../helpers/exercises';
import {
  alertTexts,
  alertWithText,
  byWholeText,
  findAlertWithText,
} from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
} from '../../helpers/renderToday';
import type { ExercisesResponse } from '../../../../src/api/contract';
import { exerciseWith, localMoment, pushUps } from '../../helpers/state';

// The Exercises view's lists and the states it waits in (GH-6 AC 9, 13; UI
// draft §3.1, §3.2, §3.7, §3.8, §7).

const unreachableOnLoad =
  'Can’t reach the daemon. Check that DeskReps is running, then reload the page.';
const refetchFailed =
  'Couldn’t refresh the exercises. Check that DeskReps is running, then reload the page.';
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
  resetRoute();
  vi.useRealTimers();
});

function details(row: HTMLElement, text: string): HTMLElement {
  return within(row).getByText(byWholeText(text));
}

describe('Exercises view loading (AC 13)', () => {
  it('shows the header with the navigation and the loading line until the exercises are in', async () => {
    const daemon = fakeDaemon();
    daemon.api.getExercises.mockReturnValue(new Promise(() => undefined));

    startAt('#/exercises');
    render(<App api={daemon.api} />);
    await waitFor(() => {
      expect(daemon.api.getExercises).toHaveBeenCalled();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText('Loading…')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 1, name: 'DeskReps' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('navigation', { name: 'Views' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { level: 2, name: 'Exercises' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([
    { failure: 'cannot be reached', error: daemonUnreachable() },
    {
      failure: 'answers with a body that breaks the contract',
      error: answerUnreadable(),
    },
  ])(
    'shows the unreachable message and the navigation when the daemon $failure on load',
    async ({ error }) => {
      const daemon = fakeDaemon();
      daemon.api.getExercises.mockRejectedValue(error);

      startAt('#/exercises');
      render(<App api={daemon.api} />);

      expect(await findAlertWithText(unreachableOnLoad)).toBeInTheDocument();
      expect(
        screen.getByRole('navigation', { name: 'Views' }),
      ).toBeInTheDocument();
      expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
      expect(
        screen.queryByRole('heading', { level: 2, name: 'Exercises' }),
      ).not.toBeInTheDocument();
    },
  );

  // decisions.md, review round 1 minor 1: in every status (UI draft §2).
  it('shows the live updates stopped alert while the list is still loading', async () => {
    const daemon = fakeDaemon();
    daemon.api.getExercises.mockReturnValue(new Promise(() => undefined));
    startAt('#/exercises');
    render(<App api={daemon.api} />);
    await waitFor(() => {
      expect(daemon.api.subscribe).toHaveBeenCalled();
    });

    await daemon.closeStream();

    expect(await findAlertWithText(liveUpdatesStopped)).toBeInTheDocument();
    expect(screen.getByText('Loading…')).toBeInTheDocument();
  });

  it('shows the live updates stopped alert next to the unreachable message', async () => {
    const daemon = fakeDaemon();
    daemon.api.getExercises.mockRejectedValue(daemonUnreachable());
    startAt('#/exercises');
    render(<App api={daemon.api} />);
    await findAlertWithText(unreachableOnLoad);

    await daemon.closeStream();

    expect(await findAlertWithText(liveUpdatesStopped)).toBeInTheDocument();
    expect(alertWithText(unreachableOnLoad)).toBeInTheDocument();
  });

  it('shows the session summary on Today only, not on Exercises', async () => {
    await renderExercises(fakeDaemon());

    expect(screen.queryByText(/^Session started at /)).not.toBeInTheDocument();
  });
});

describe('Active list (AC 9)', () => {
  it('lists the active exercises by name, case-insensitive, whatever order the API sends', async () => {
    await renderExercises(
      fakeDaemon({
        exercises: [
          exerciseWith({ ...squats, name: 'squats' }),
          pushUps,
          exerciseWith({ ...plankWithMax, name: 'plank' }),
          exerciseWith({ ...pullUps, name: 'Dips' }),
        ],
      }),
    );

    const names = ['Dips', 'plank', 'Push-ups', 'squats'];
    expect(
      rowsOf(activeSection()).map(
        (row, index) =>
          within(row).queryByRole('button', {
            name: `Edit, ${names[index] ?? ''}`,
          }) !== null,
      ),
    ).toEqual([true, true, true, true]);
  });

  it('shows each row’s category and default target with its unit', async () => {
    await renderExercises(fakeDaemon({ exercises: [pushUps] }));

    expect(
      details(activeRow('Push-ups'), 'push · default 15 reps'),
    ).toBeInTheDocument();
  });

  it.each([
    {
      exercise: plankWithMax,
      line: 'core · default 45 seconds · max 90 seconds',
    },
    { exercise: squats, line: 'legs · default 20 reps · max 40 reps' },
  ])(
    'adds the max target when one is set: $line',
    async ({ exercise, line }) => {
      await renderExercises(fakeDaemon({ exercises: [exercise] }));

      expect(details(activeRow(exercise.name), line)).toBeInTheDocument();
    },
  );

  it.each([
    {
      exercise: exerciseWith({ defaultTarget: 1, maxTarget: 1 }),
      line: 'push · default 1 rep · max 1 rep',
    },
    {
      exercise: exerciseWith({
        name: 'Plank',
        unit: 'seconds',
        category: 'core',
        defaultTarget: 1,
      }),
      line: 'core · default 1 second',
    },
  ])('writes the unit singular for one: $line', async ({ exercise, line }) => {
    await renderExercises(fakeDaemon({ exercises: [exercise] }));

    expect(details(activeRow(exercise.name), line)).toBeInTheDocument();
  });

  it('marks a disabled exercise with the Disabled tag and offers Enable', async () => {
    await renderExercises(fakeDaemon({ exercises: [pullUps] }));

    const row = activeRow('Pull-ups');
    expect(within(row).getByText('Disabled')).toBeInTheDocument();
    expect(
      within(row).getByRole('button', { name: 'Enable, Pull-ups' }),
    ).toBeInTheDocument();
    expect(
      within(row).queryByRole('button', { name: 'Disable, Pull-ups' }),
    ).not.toBeInTheDocument();
  });

  it('shows no Disabled tag on an enabled exercise and offers Disable', async () => {
    await renderExercises(fakeDaemon({ exercises: [pushUps] }));

    const row = activeRow('Push-ups');
    expect(within(row).queryByText('Disabled')).not.toBeInTheDocument();
    expect(
      within(row).getByRole('button', { name: 'Disable, Push-ups' }),
    ).toBeInTheDocument();
  });

  it('gives each row Edit, Disable and Remove named with the exercise', async () => {
    await renderExercises(fakeDaemon({ exercises: [pushUps] }));

    const row = activeRow('Push-ups');
    expect(
      within(row)
        .getAllByRole('button')
        .map((rowButton) => rowButton.textContent.trim()),
    ).toEqual(['Edit', 'Disable', 'Remove']);
    expect(
      within(row).getByRole('button', { name: 'Edit, Push-ups' }),
    ).toBeInTheDocument();
    expect(
      within(row).getByRole('button', { name: 'Remove, Push-ups' }),
    ).toBeInTheDocument();
  });

  it('shows the empty line and Add exercise when no exercise is active', async () => {
    await renderExercises(fakeDaemon({ exercises: [wallSit] }));

    expect(
      within(activeSection()).getByText(
        'No active exercises. Add one, so reminders can suggest it.',
      ),
    ).toBeInTheDocument();
    expect(
      within(activeSection()).getByRole('button', { name: 'Add exercise' }),
    ).toBeInTheDocument();
    expect(rowsOf(activeSection())).toEqual([]);
  });
});

describe('Archived list (AC 9, 12)', () => {
  it('lists archived exercises apart, with their details and the section’s note', async () => {
    await renderExercises(fakeDaemon({ exercises: [pushUps, wallSit] }));

    const section = archivedSection();
    expect(
      within(section).getByText(
        'Removed exercises keep their entries in the history. They can’t be edited or brought back in this version.',
      ),
    ).toBeInTheDocument();
    expect(
      details(archivedRow('Wall sit'), 'legs · default 60 seconds'),
    ).toBeInTheDocument();
    expect(rowsOf(section)).toHaveLength(1);
    expect(rowsOf(activeSection())).toHaveLength(1);
    expect(
      within(activeSection()).queryByText(/Wall sit/),
    ).not.toBeInTheDocument();
  });

  it('shows archived rows read-only: no buttons, no Disabled tag, nothing focusable', async () => {
    await renderExercises(
      fakeDaemon({
        exercises: [exerciseWith({ ...wallSit, disabled: true })],
      }),
    );

    const section = archivedSection();
    expect(within(section).queryAllByRole('button')).toEqual([]);
    expect(within(section).queryByText('Disabled')).not.toBeInTheDocument();
    expect(
      section.querySelectorAll(
        'a, button, input, select, textarea, [tabindex]',
      ),
    ).toHaveLength(0);
  });

  it('lists archived exercises by name, case-insensitive', async () => {
    await renderExercises(
      fakeDaemon({
        exercises: [
          wallSit,
          exerciseWith({ ...squats, name: 'burpees', active: false }),
        ],
      }),
    );

    const rows = rowsOf(archivedSection());
    expect(rows[0]).toHaveTextContent(/^burpees/);
    expect(rows[1]).toHaveTextContent(/^Wall sit/);
  });

  it('shows the empty line when nothing is archived', async () => {
    await renderExercises(fakeDaemon({ exercises: [pushUps] }));

    expect(
      within(archivedSection()).getByText('No archived exercises.'),
    ).toBeInTheDocument();
    expect(rowsOf(archivedSection())).toEqual([]);
  });
});

describe('Exercises view refetches (AC 13)', () => {
  it('refetches the list on changed: exercises and shows what it says now', async () => {
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    daemon.exercises = [pushUps, squats];
    await daemon.sendChanged('exercises');

    expect(
      await screen.findByRole('button', { name: 'Edit, Squats' }),
    ).toBeInTheDocument();
    expect(daemon.api.getExercises).toHaveBeenCalledTimes(2);
  });

  it('refetches the list after the event stream reconnects', async () => {
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    daemon.exercises = [exerciseWith({ ...pushUps, disabled: true })];
    await daemon.reconnectStream();

    expect(
      await screen.findByRole('button', { name: 'Enable, Push-ups' }),
    ).toBeInTheDocument();
    expect(alertTexts()).toEqual([]);
  });

  // decisions.md, gap 1: the daemon sends changed: exercises when hasEntries
  // changes (A53).
  it('refetches nothing on changed: entries', async () => {
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    await daemon.sendChanged('entries');

    expect(daemon.api.getExercises).toHaveBeenCalledOnce();
    expect(button('Edit, Push-ups')).toBeInTheDocument();
  });

  it('keeps the last good list and shows one alert when a refetch fails, until one succeeds', async () => {
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);
    daemon.api.getExercises.mockRejectedValueOnce(daemonUnreachable());
    daemon.api.getExercises.mockRejectedValueOnce(answerUnreadable());

    await daemon.sendChanged('exercises');
    expect(await findAlertWithText(refetchFailed)).toBeInTheDocument();
    await daemon.sendChanged('exercises');
    await waitFor(() => {
      expect(daemon.api.getExercises).toHaveBeenCalledTimes(3);
    });

    expect(alertWithText(refetchFailed)).toBeInTheDocument();
    expect(button('Edit, Push-ups')).toBeInTheDocument();

    await daemon.sendChanged('exercises');
    await waitFor(() => {
      expect(alertTexts()).not.toContain(refetchFailed);
    });
    expect(button('Edit, Push-ups')).toBeInTheDocument();
  });

  it('shows the newest answer when an older refetch lands after it', async () => {
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);
    const older = deferred<ExercisesResponse>();
    daemon.api.getExercises.mockReturnValueOnce(older.promise);

    await daemon.sendChanged('exercises');
    daemon.exercises = [pushUps, squats];
    await daemon.sendChanged('exercises');
    await screen.findByRole('button', { name: 'Edit, Squats' });
    await act(async () => {
      older.resolve({ exercises: [pushUps] });
      await older.promise;
    });

    expect(button('Edit, Squats')).toBeInTheDocument();
  });

  it('shows the live updates stopped alert when the stream closes, and keeps the list', async () => {
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    await daemon.closeStream();

    expect(await findAlertWithText(liveUpdatesStopped)).toBeInTheDocument();
    expect(button('Edit, Push-ups')).toBeInTheDocument();
  });
});

describe('Exercise data shows as text only (AC 13, SR-23)', () => {
  const markup = '<img src="x" onerror="window.pwned = true">';

  it('renders a name with markup as text in the row, its buttons and the archived list', async () => {
    await renderExercises(
      fakeDaemon({
        exercises: [
          exerciseWith({ name: '<b>Push-ups</b>' }),
          exerciseWith({ ...wallSit, name: markup }),
        ],
      }),
    );

    expect(button('Edit, <b>Push-ups</b>')).toBeInTheDocument();
    expect(archivedSection()).toHaveTextContent(markup);
    expect(document.querySelector('main img, main b')).toBeNull();
  });

  it('has no links in the view other than the three navigation targets', async () => {
    await renderExercises(
      fakeDaemon({
        exercises: [exerciseWith({ name: 'https://example.com' })],
      }),
    );

    expect(
      Array.from(document.querySelectorAll('[href]'))
        .map((link) => link.getAttribute('href'))
        .filter((href) => href !== '/favicon.svg'),
    ).toEqual(['#/', '#/exercises', '#/stats']);
  });
});
