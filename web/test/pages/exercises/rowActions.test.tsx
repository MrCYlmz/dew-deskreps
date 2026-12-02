import { cleanup, screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExercisesResponse } from '../../../../src/api/contract';
import {
  daemonError,
  daemonUnreachable,
  fakeDaemon,
} from '../../helpers/fakeApiClient';
import {
  activeRow,
  activeSection,
  announcedText,
  archivedRow,
  archivedSection,
  button,
  pullUps,
  removeConfirmation,
  renderExercises,
  resetRoute,
  rowsOf,
} from '../../helpers/exercises';
import {
  alertTexts,
  byWholeText,
  findAlertWithText,
  isBusy,
} from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
} from '../../helpers/renderToday';
import {
  PULL_UPS_ID,
  PUSH_UPS_ID,
  exerciseWith,
  localMoment,
  pushUps,
} from '../../helpers/state';

// Disable, enable and remove on an exercise's row (GH-6 AC 11, 12; UI draft
// §3.5, §3.6, §5).

const removeText =
  'Its entries stay in the history. It moves to the archived list, and this can’t be undone in this version.';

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

// A refetch that never answers, so what the row shows can only come from
// the write's own answer.
function holdRefetches(daemon: ReturnType<typeof fakeDaemon>): void {
  daemon.api.getExercises.mockReturnValue(
    new Promise<ExercisesResponse>(() => undefined),
  );
}

describe('Disable and enable (AC 11)', () => {
  it('disables with one click, sending { disabled: true }', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    await user.click(button('Disable, Push-ups'));

    expect(daemon.api.updateExercise).toHaveBeenCalledOnce();
    expect(daemon.api.updateExercise.mock.calls[0]).toStrictEqual([
      PUSH_UPS_ID,
      { disabled: true },
    ]);
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
  });

  it('enables with one click, sending { disabled: false }', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pullUps] });
    await renderExercises(daemon);

    await user.click(button('Enable, Pull-ups'));

    expect(daemon.api.updateExercise.mock.calls[0]).toStrictEqual([
      PULL_UPS_ID,
      { disabled: false },
    ]);
  });

  it('shows the answer at once: the tag on and the button flipped, before the refetch lands', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);
    holdRefetches(daemon);

    await user.click(button('Disable, Push-ups'));

    expect(
      await screen.findByRole('button', { name: 'Enable, Push-ups' }),
    ).toBeInTheDocument();
    expect(within(activeRow('Push-ups')).getByText('Disabled')).toBeVisible();
    expect(announcedText()).toBe('Disabled Push-ups. It won’t be suggested.');
  });

  it('takes the tag off after Enable and announces it', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pullUps] });
    await renderExercises(daemon);
    holdRefetches(daemon);

    await user.click(button('Enable, Pull-ups'));

    expect(
      await screen.findByRole('button', { name: 'Disable, Pull-ups' }),
    ).toBeInTheDocument();
    expect(
      within(activeRow('Pull-ups')).queryByText('Disabled'),
    ).not.toBeInTheDocument();
    expect(announcedText()).toBe('Enabled Pull-ups.');
  });

  it('refetches the list after it', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    await user.click(button('Disable, Push-ups'));

    await waitFor(() => {
      expect(daemon.api.getExercises).toHaveBeenCalledTimes(2);
    });
  });

  it('marks the row busy with its three buttons unavailable while in flight, and sends once', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    daemon.api.updateExercise.mockReturnValue(new Promise(() => undefined));
    await renderExercises(daemon);

    await user.click(button('Disable, Push-ups'));
    await user.click(button('Disable, Push-ups'));

    const row = activeRow('Push-ups');
    expect(isBusy(row)).toBe(true);
    for (const name of [
      'Edit, Push-ups',
      'Disable, Push-ups',
      'Remove, Push-ups',
    ]) {
      expect(within(row).getByRole('button', { name })).toHaveAttribute(
        'aria-disabled',
        'true',
      );
    }
    expect(daemon.api.updateExercise).toHaveBeenCalledOnce();
  });

  it.each([
    {
      action: 'Disable',
      exercise: pushUps,
      name: 'Push-ups',
      error: daemonUnreachable(),
      alert:
        'Couldn’t disable it. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    },
    {
      action: 'Enable',
      exercise: pullUps,
      name: 'Pull-ups',
      error: daemonError('storage_error', 'The data file could not be written'),
      alert: 'Couldn’t enable it. The data file could not be written.',
    },
  ])(
    'shows a failed $action in the row and brings its buttons back',
    async ({ action, exercise, name, error, alert }) => {
      const user = userEvent.setup();
      const daemon = fakeDaemon({ exercises: [exercise] });
      daemon.api.updateExercise.mockRejectedValue(error);
      await renderExercises(daemon);

      await user.click(button(`${action}, ${name}`));

      const row = activeRow(name);
      expect(await findAlertWithText(alert, row)).toBeInTheDocument();
      expect(isBusy(row)).toBe(false);
      expect(
        within(row).getByRole('button', { name: `${action}, ${name}` }),
      ).not.toHaveAttribute('aria-disabled');
    },
  );

  it('keeps a failed disable’s alert through a refetch that shows the exercise unchanged', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    daemon.api.updateExercise.mockRejectedValueOnce(daemonUnreachable());
    await renderExercises(daemon);
    const alert =
      'Couldn’t disable it. Can’t reach the daemon. Check that DeskReps is running, then try again.';

    await user.click(button('Disable, Push-ups'));
    await findAlertWithText(alert);
    await daemon.sendChanged('exercises');
    await waitFor(() => {
      expect(daemon.api.getExercises).toHaveBeenCalledTimes(2);
    });

    expect(alertTexts()).toEqual([alert]);
  });

  it('drops a failed disable’s alert when a refetch shows the exercise changed', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    daemon.api.updateExercise.mockRejectedValueOnce(daemonUnreachable());
    await renderExercises(daemon);

    await user.click(button('Disable, Push-ups'));
    await findAlertWithText(
      'Couldn’t disable it. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    );
    daemon.exercises = [exerciseWith({ disabled: true })];
    await daemon.sendChanged('exercises');

    expect(
      await screen.findByRole('button', { name: 'Enable, Push-ups' }),
    ).toBeInTheDocument();
    expect(alertTexts()).toEqual([]);
  });

  it('drops a failed disable’s alert when the user tries again', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    daemon.api.updateExercise
      .mockRejectedValueOnce(daemonUnreachable())
      .mockReturnValueOnce(new Promise(() => undefined));
    await renderExercises(daemon);

    await user.click(button('Disable, Push-ups'));
    await findAlertWithText(
      'Couldn’t disable it. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    );
    await user.click(button('Disable, Push-ups'));

    expect(alertTexts()).toEqual([]);
  });
});

describe('Remove (AC 12)', () => {
  it('asks first, in place of the row’s buttons, saying entries stay and it cannot be undone', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    await user.click(button('Remove, Push-ups'));

    const confirmation = removeConfirmation('Push-ups');
    expect(
      within(confirmation).getByText(byWholeText(removeText)),
    ).toBeInTheDocument();
    expect(
      within(confirmation)
        .getAllByRole('button')
        .map((choice) => choice.textContent.trim()),
    ).toEqual(['Remove', 'Cancel']);
    const row = activeRow('Push-ups');
    expect(row).toContainElement(confirmation);
    expect(
      within(row).getByText(byWholeText('push · default 15 reps')),
    ).toBeInTheDocument();
    expect(
      within(row).queryByRole('button', { name: 'Edit, Push-ups' }),
    ).not.toBeInTheDocument();
    expect(daemon.api.updateExercise).not.toHaveBeenCalled();
  });

  it('closes the question on Cancel without sending', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    await user.click(button('Remove, Push-ups'));
    await user.click(
      within(removeConfirmation('Push-ups')).getByRole('button', {
        name: 'Cancel',
      }),
    );

    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(button('Remove, Push-ups')).toBeInTheDocument();
    expect(daemon.api.updateExercise).not.toHaveBeenCalled();
  });

  it('archives on Remove with { active: false }', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    await user.click(button('Remove, Push-ups'));
    await user.click(
      within(removeConfirmation('Push-ups')).getByRole('button', {
        name: 'Remove',
      }),
    );

    expect(daemon.api.updateExercise.mock.calls[0]).toStrictEqual([
      PUSH_UPS_ID,
      { active: false },
    ]);
  });

  it('moves the exercise to the archived list at once from the answer, and announces it', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps, pullUps] });
    await renderExercises(daemon);
    holdRefetches(daemon);

    await user.click(button('Remove, Push-ups'));
    await user.click(
      within(removeConfirmation('Push-ups')).getByRole('button', {
        name: 'Remove',
      }),
    );

    await waitFor(() => {
      expect(rowsOf(archivedSection())).toHaveLength(1);
    });
    expect(
      within(archivedRow('Push-ups')).getByText(
        byWholeText('push · default 15 reps'),
      ),
    ).toBeInTheDocument();
    expect(rowsOf(activeSection())).toHaveLength(1);
    expect(
      screen.queryByRole('button', { name: 'Edit, Push-ups' }),
    ).not.toBeInTheDocument();
    expect(announcedText()).toBe(
      'Removed Push-ups. It’s in the archived list now.',
    );
  });

  it('refetches the list after it', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    await user.click(button('Remove, Push-ups'));
    await user.click(
      within(removeConfirmation('Push-ups')).getByRole('button', {
        name: 'Remove',
      }),
    );

    await waitFor(() => {
      expect(daemon.api.getExercises).toHaveBeenCalledTimes(2);
    });
  });

  it('marks the row busy and both buttons unavailable while in flight, and sends once', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    daemon.api.updateExercise.mockReturnValue(new Promise(() => undefined));
    await renderExercises(daemon);

    await user.click(button('Remove, Push-ups'));
    const confirmation = removeConfirmation('Push-ups');
    await user.click(
      within(confirmation).getByRole('button', { name: 'Remove' }),
    );
    await user.click(
      within(confirmation).getByRole('button', { name: 'Remove' }),
    );

    expect(isBusy(activeRow('Push-ups'))).toBe(true);
    for (const name of ['Remove', 'Cancel']) {
      expect(
        within(confirmation).getByRole('button', { name }),
      ).toHaveAttribute('aria-disabled', 'true');
    }
    expect(daemon.api.updateExercise).toHaveBeenCalledOnce();
  });

  it('keeps the question open with the error under its buttons when Remove fails', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    daemon.api.updateExercise.mockRejectedValue(
      daemonError('storage_error', 'The data file could not be written'),
    );
    await renderExercises(daemon);

    await user.click(button('Remove, Push-ups'));
    await user.click(
      within(removeConfirmation('Push-ups')).getByRole('button', {
        name: 'Remove',
      }),
    );

    const confirmation = removeConfirmation('Push-ups');
    expect(
      await findAlertWithText(
        'Couldn’t remove it. The data file could not be written.',
        confirmation,
      ),
    ).toBeInTheDocument();
    expect(
      within(confirmation).getByRole('button', { name: 'Remove' }),
    ).not.toHaveAttribute('aria-disabled');
    expect(rowsOf(archivedSection())).toEqual([]);
  });

  it('keeps one question or form open at a time', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps, pullUps] }));

    await user.click(button('Remove, Push-ups'));
    await user.click(button('Remove, Pull-ups'));

    expect(screen.getAllByRole('group')).toEqual([
      removeConfirmation('Pull-ups'),
    ]);
    await user.click(button('Edit, Push-ups'));
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    await user.click(button('Remove, Pull-ups'));
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
  });

  it('renders a name with markup as text in the question', async () => {
    const user = userEvent.setup();
    await renderExercises(
      fakeDaemon({ exercises: [exerciseWith({ name: '<i>Push-ups</i>' })] }),
    );

    await user.click(button('Remove, <i>Push-ups</i>'));

    expect(removeConfirmation('<i>Push-ups</i>')).toBeInTheDocument();
    expect(document.querySelector('main i')).toBeNull();
  });
});
