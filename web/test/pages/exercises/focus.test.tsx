import { cleanup, screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  daemonError,
  daemonUnreachable,
  fakeDaemon,
} from '../../helpers/fakeApiClient';
import {
  addForm,
  announcedText,
  button,
  editForm,
  formFields,
  pullUps,
  removeConfirmation,
  renderExercises,
  resetRoute,
  squats,
} from '../../helpers/exercises';
import { findAlertWithText } from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
} from '../../helpers/renderToday';
import { exerciseWith, localMoment, pushUps } from '../../helpers/state';

// The keyboard path and where focus goes after each action (GH-6 AC 13; UI
// draft §4, §3.8).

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

type User = ReturnType<typeof userEvent.setup>;

function link(name: string): HTMLElement {
  return screen.getByRole('link', { name });
}

function exercisesHeading(): HTMLElement {
  return screen.getByRole('heading', { level: 2, name: 'Exercises' });
}

async function confirmRemove(user: User, name: string): Promise<void> {
  await user.click(button(`Remove, ${name}`));
  await user.click(
    within(removeConfirmation(name)).getByRole('button', { name: 'Remove' }),
  );
}

// Dips, Pull-ups, Push-ups, Squats by name (UI draft §3.2).
const fourExercises = [
  squats,
  pushUps,
  pullUps,
  exerciseWith({
    id: 'aa0b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d',
    name: 'Dips',
    defaultTarget: 10,
  }),
];

describe('Tab order on the Exercises view (UI draft §4)', () => {
  it('reaches the navigation, Add exercise and each row’s buttons in page order', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps, squats] }));

    const expected = [
      link('Today'),
      link('Exercises'),
      link('Stats'),
      button('Add exercise'),
      button('Edit, Push-ups'),
      button('Disable, Push-ups'),
      button('Remove, Push-ups'),
      button('Edit, Squats'),
      button('Disable, Squats'),
      button('Remove, Squats'),
    ];
    for (const control of expected) {
      await user.tab();
      expect(control).toHaveFocus();
    }
  });

  it('reaches the form’s fields in order, then its buttons', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps] }));

    await user.click(button('Add exercise'));
    const form = addForm();
    const fields = formFields(form);
    const expected = [
      fields.unit(),
      fields.category(),
      fields.defaultTarget(),
      fields.maxTarget(),
      fields.disabled(),
      within(form).getByRole('button', { name: 'Add exercise' }),
      within(form).getByRole('button', { name: 'Cancel' }),
    ];
    for (const control of expected) {
      await user.tab();
      expect(control).toHaveFocus();
    }
  });
});

describe('Focus in the add form (UI draft §4)', () => {
  it('moves focus to Name when the form opens', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps] }));

    await user.click(button('Add exercise'));

    expect(formFields(addForm()).name()).toHaveFocus();
  });

  it('puts focus back on Add exercise after Cancel', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps] }));

    await user.click(button('Add exercise'));
    await user.click(within(addForm()).getByRole('button', { name: 'Cancel' }));

    expect(button('Add exercise')).toHaveFocus();
  });

  it('closes on Escape and puts focus back on Add exercise', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    await user.click(button('Add exercise'));
    await user.type(formFields(addForm()).name(), 'Lunges');
    await user.keyboard('{Escape}');

    expect(
      screen.queryByRole('form', { name: 'Add exercise' }),
    ).not.toBeInTheDocument();
    expect(button('Add exercise')).toHaveFocus();
    expect(daemon.api.addExercise).not.toHaveBeenCalled();
  });

  it('moves focus to the first invalid field when the checks fail', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps] }));

    await user.click(button('Add exercise'));
    const fields = formFields(addForm());
    await user.type(fields.name(), 'Lunges');
    await user.type(fields.maxTarget(), '0');
    await user.click(
      within(addForm()).getByRole('button', { name: 'Add exercise' }),
    );

    expect(fields.defaultTarget()).toHaveFocus();
  });

  it('moves focus to the new row’s Edit after a successful add, wherever it sorts', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps, squats] }));

    await user.click(button('Add exercise'));
    const fields = formFields(addForm());
    await user.type(fields.name(), 'Lunges');
    await user.type(fields.defaultTarget(), '10');
    await user.click(
      within(addForm()).getByRole('button', { name: 'Add exercise' }),
    );

    await waitFor(() => {
      expect(button('Edit, Lunges')).toHaveFocus();
    });
  });

  it('keeps focus on the submit button while the save is in flight', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    daemon.api.addExercise.mockReturnValue(new Promise(() => undefined));
    await renderExercises(daemon);

    await user.click(button('Add exercise'));
    const fields = formFields(addForm());
    await user.type(fields.name(), 'Lunges');
    await user.type(fields.defaultTarget(), '10');
    const submit = within(addForm()).getByRole('button', {
      name: 'Add exercise',
    });
    await user.click(submit);

    expect(submit).toHaveFocus();
  });

  it('keeps focus on the submit button when the error shows above the form', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    daemon.api.addExercise.mockRejectedValue(
      daemonError('limit_reached', 'At most 500 exercises can be stored'),
    );
    await renderExercises(daemon);

    await user.click(button('Add exercise'));
    const fields = formFields(addForm());
    await user.type(fields.name(), 'Lunges');
    await user.type(fields.defaultTarget(), '10');
    await user.click(
      within(addForm()).getByRole('button', { name: 'Add exercise' }),
    );

    await findAlertWithText(
      'Couldn’t add the exercise. At most 500 exercises can be stored.',
    );
    expect(
      within(addForm()).getByRole('button', { name: 'Add exercise' }),
    ).toHaveFocus();
  });

  it.each([
    {
      answer: 'exercise_name_taken',
      error: daemonError(
        'exercise_name_taken',
        'Another exercise is called Squats',
      ),
      field: (form: HTMLElement) => formFields(form).name(),
    },
    {
      answer: 'an invalid_request naming maxTarget',
      error: daemonError(
        'invalid_request',
        'maxTarget must not be below defaultTarget',
      ),
      field: (form: HTMLElement) => formFields(form).maxTarget(),
    },
  ])(
    'moves focus to the field that $answer sits at',
    async ({ error, field }) => {
      const user = userEvent.setup();
      const daemon = fakeDaemon({ exercises: [pushUps] });
      daemon.api.addExercise.mockRejectedValue(error);
      await renderExercises(daemon);

      await user.click(button('Add exercise'));
      const fields = formFields(addForm());
      await user.type(fields.name(), 'squats');
      await user.type(fields.defaultTarget(), '20');
      await user.click(
        within(addForm()).getByRole('button', { name: 'Add exercise' }),
      );

      await waitFor(() => {
        expect(field(addForm())).toHaveFocus();
      });
    },
  );
});

describe('Focus in the edit form (UI draft §4)', () => {
  it('moves focus to Name when the form opens', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps] }));

    await user.click(button('Edit, Push-ups'));

    expect(formFields(editForm('Push-ups')).name()).toHaveFocus();
  });

  it('puts focus back on the row’s Edit after Cancel', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps, squats] }));

    await user.click(button('Edit, Squats'));
    await user.click(
      within(editForm('Squats')).getByRole('button', { name: 'Cancel' }),
    );

    expect(button('Edit, Squats')).toHaveFocus();
  });

  it('closes on Escape and puts focus back on the row’s Edit', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps, squats] }));

    await user.click(button('Edit, Squats'));
    await user.keyboard('{Escape}');

    expect(
      screen.queryByRole('form', { name: 'Edit Squats' }),
    ).not.toBeInTheDocument();
    expect(button('Edit, Squats')).toHaveFocus();
  });

  it('moves focus to the row’s Edit after a save, also when a rename moves the row', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps, squats] }));

    await user.click(button('Edit, Push-ups'));
    const name = formFields(editForm('Push-ups')).name();
    await user.clear(name);
    await user.type(name, 'Zercher squats');
    await user.click(
      within(editForm('Push-ups')).getByRole('button', { name: 'Save' }),
    );

    await waitFor(() => {
      expect(button('Edit, Zercher squats')).toHaveFocus();
    });
  });

  it('moves focus to the row’s Edit when there is nothing to save', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps, squats] }));

    await user.click(button('Edit, Squats'));
    await user.click(
      within(editForm('Squats')).getByRole('button', { name: 'Save' }),
    );

    expect(button('Edit, Squats')).toHaveFocus();
  });

  it('moves focus to Unit when exercise_has_entries answers', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    daemon.api.updateExercise.mockRejectedValue(
      daemonError(
        'exercise_has_entries',
        'The unit cannot change once the exercise has entries',
      ),
    );
    await renderExercises(daemon);

    await user.click(button('Edit, Push-ups'));
    await user.selectOptions(
      formFields(editForm('Push-ups')).unit(),
      'seconds',
    );
    await user.click(
      within(editForm('Push-ups')).getByRole('button', { name: 'Save' }),
    );

    await waitFor(() => {
      expect(
        within(editForm('Push-ups')).getByRole('combobox', { name: 'Unit' }),
      ).toHaveFocus();
    });
  });
});

describe('Focus after disable and enable (UI draft §4)', () => {
  it('keeps focus on the pressed button, which reads Enable after a disable', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps] }));

    await user.click(button('Disable, Push-ups'));

    await waitFor(() => {
      expect(button('Enable, Push-ups')).toHaveFocus();
    });
  });

  it('keeps focus on the pressed button when it fails', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pullUps] });
    daemon.api.updateExercise.mockRejectedValue(daemonUnreachable());
    await renderExercises(daemon);

    await user.click(button('Enable, Pull-ups'));

    await findAlertWithText(
      'Couldn’t enable it. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    );
    expect(button('Enable, Pull-ups')).toHaveFocus();
  });
});

describe('Focus around Remove (UI draft §4)', () => {
  it('moves focus to the question’s Cancel when it opens', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps] }));

    await user.click(button('Remove, Push-ups'));

    expect(
      within(removeConfirmation('Push-ups')).getByRole('button', {
        name: 'Cancel',
      }),
    ).toHaveFocus();
  });

  it('puts focus back on the row’s Remove after Cancel', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps] }));

    await user.click(button('Remove, Push-ups'));
    await user.click(
      within(removeConfirmation('Push-ups')).getByRole('button', {
        name: 'Cancel',
      }),
    );

    expect(button('Remove, Push-ups')).toHaveFocus();
  });

  it('closes on Escape and puts focus back on the row’s Remove', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    await user.click(button('Remove, Push-ups'));
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(button('Remove, Push-ups')).toHaveFocus();
    expect(daemon.api.updateExercise).not.toHaveBeenCalled();
  });

  it('moves focus to the next row’s Edit after a remove', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: fourExercises }));

    await confirmRemove(user, 'Pull-ups');

    await waitFor(() => {
      expect(button('Edit, Push-ups')).toHaveFocus();
    });
  });

  it('moves focus to the previous row’s Edit after removing the last row', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: fourExercises }));

    await confirmRemove(user, 'Squats');

    await waitFor(() => {
      expect(button('Edit, Push-ups')).toHaveFocus();
    });
  });

  it('moves focus to the Exercises heading after removing the only row', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps] }));

    await confirmRemove(user, 'Push-ups');

    await waitFor(() => {
      expect(exercisesHeading()).toHaveFocus();
    });
    expect(exercisesHeading()).toHaveAttribute('tabindex', '-1');
  });

  it('keeps focus on the question’s Remove when it fails', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    daemon.api.updateExercise.mockRejectedValue(daemonUnreachable());
    await renderExercises(daemon);

    await confirmRemove(user, 'Push-ups');

    await findAlertWithText(
      'Couldn’t remove it. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    );
    expect(
      within(removeConfirmation('Push-ups')).getByRole('button', {
        name: 'Remove',
      }),
    ).toHaveFocus();
  });

  it('closes the failed question on Escape and puts focus on the row’s Remove', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    daemon.api.updateExercise.mockRejectedValue(daemonUnreachable());
    await renderExercises(daemon);

    await confirmRemove(user, 'Push-ups');
    await findAlertWithText(
      'Couldn’t remove it. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    );
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(button('Remove, Push-ups')).toHaveFocus();
  });
});

describe('Exercise removed elsewhere (UI draft §3.8)', () => {
  it.each([
    {
      opened: 'edit form',
      open: (user: User) => user.click(button('Edit, Pull-ups')),
    },
    {
      opened: 'remove question',
      open: (user: User) => user.click(button('Remove, Pull-ups')),
    },
  ])(
    'closes the open $opened, moves focus as after a remove and announces it',
    async ({ open }) => {
      const user = userEvent.setup();
      const daemon = fakeDaemon({ exercises: fourExercises });
      await renderExercises(daemon);

      await open(user);
      daemon.exercises = daemon.exercises.map((exercise) =>
        exercise.id === pullUps.id ? { ...exercise, active: false } : exercise,
      );
      await daemon.sendChanged('exercises');

      await waitFor(() => {
        expect(button('Edit, Push-ups')).toHaveFocus();
      });
      expect(screen.queryByRole('form')).not.toBeInTheDocument();
      expect(screen.queryByRole('group')).not.toBeInTheDocument();
      expect(announcedText()).toBe('Pull-ups was removed elsewhere.');
    },
  );

  it('keeps focus on a row’s button when a refetch updates the list', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps, squats] });
    await renderExercises(daemon);

    button('Disable, Squats').focus();
    daemon.exercises = [exerciseWith({ disabled: true }), squats];
    await daemon.sendChanged('exercises');
    await screen.findByRole('button', { name: 'Enable, Push-ups' });

    expect(button('Disable, Squats')).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(button('Disable, Squats')).toHaveFocus();
  });
});
