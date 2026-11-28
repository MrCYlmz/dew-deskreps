import { cleanup, screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Exercise } from '../../../../src/api/contract';
import {
  answerUnreadable,
  daemonError,
  daemonUnreachable,
  deferred,
  fakeDaemon,
} from '../../helpers/fakeApiClient';
import {
  activeSection,
  addForm,
  announcedText,
  button,
  editForm,
  formFields,
  hints,
  plankWithMax,
  renderExercises,
  resetRoute,
  squats,
} from '../../helpers/exercises';
import { alertTexts, findAlertWithText } from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
} from '../../helpers/renderToday';
import {
  NEW_EXERCISE_ID,
  PLANK_ID,
  PUSH_UPS_ID,
  exerciseWith,
  localMoment,
  pushUps,
} from '../../helpers/state';

// The add and edit form (GH-6 AC 10; UI draft §3.3, §3.4, §5).

const nameError = 'Error: Enter a name.';
const defaultTargetError = 'Error: Enter a whole number from 1 to 1000.';
const maxTargetError =
  'Error: Enter a whole number from 1 to 1000, or leave it empty.';
const nameTakenError =
  'Error: This name is taken by another exercise, maybe an archived one. Choose another name.';
const hasEntriesError =
  'Error: This exercise has entries now, so its unit can’t change.';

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

async function openAdd(user: User) {
  await user.click(button('Add exercise'));
  return formFields(addForm());
}

async function openEdit(user: User, name: string) {
  await user.click(button(`Edit, ${name}`));
  return formFields(editForm(name));
}

async function fillAdd(
  user: User,
  values: { name: string; defaultTarget: string; maxTarget?: string },
) {
  const fields = await openAdd(user);
  await user.type(fields.name(), values.name);
  await user.type(fields.defaultTarget(), values.defaultTarget);
  if (values.maxTarget !== undefined) {
    await user.type(fields.maxTarget(), values.maxTarget);
  }
  return fields;
}

function submitButton(form: HTMLElement, name: 'Add exercise' | 'Save') {
  return within(form).getByRole('button', { name });
}

function optionValues(select: HTMLElement): string[] {
  return within(select)
    .getAllByRole('option')
    .map((option) => option.textContent.trim());
}

describe('Add form (AC 10)', () => {
  it('opens in place of the Add exercise button, with every field empty or at its default', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps] }));

    const fields = await openAdd(user);

    const form = addForm();
    expect(
      within(form).getByRole('heading', { level: 3, name: 'Add exercise' }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Add exercise' })).toEqual([
      submitButton(form, 'Add exercise'),
    ]);
    expect(submitButton(form, 'Add exercise')).toHaveAttribute(
      'type',
      'submit',
    );
    expect(within(form).getByRole('button', { name: 'Cancel' })).toBeVisible();
    expect(fields.name()).toHaveValue('');
    expect(fields.unit()).toHaveValue('reps');
    expect(fields.category()).toHaveValue('push');
    expect(fields.defaultTarget()).toHaveValue(null);
    expect(fields.maxTarget()).toHaveValue(null);
    expect(fields.disabled()).not.toBeChecked();
  });

  it('offers the contract’s units and categories', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps] }));

    const fields = await openAdd(user);

    expect(optionValues(fields.unit())).toEqual(['reps', 'seconds']);
    expect(optionValues(fields.category())).toEqual([
      'push',
      'pull',
      'legs',
      'core',
      'mobility',
    ]);
  });

  it('gives the fields their limits and hints', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps] }));

    const fields = await openAdd(user);

    expect(fields.name()).toHaveAttribute('maxlength', '60');
    expect(fields.name()).toHaveAccessibleDescription(hints.name);
    for (const target of [fields.defaultTarget(), fields.maxTarget()]) {
      expect(target).toHaveAttribute('min', '1');
      expect(target).toHaveAttribute('max', '1000');
      expect(target).toHaveAttribute('step', '1');
      expect(target).toHaveAttribute('inputmode', 'numeric');
    }
    expect(fields.defaultTarget()).toHaveAccessibleDescription(
      hints.defaultTarget,
    );
    expect(fields.maxTarget()).toHaveAccessibleDescription(hints.maxTarget);
    expect(fields.disabled()).toHaveAccessibleDescription(hints.disabled);
    expect(addForm()).toHaveAttribute('novalidate');
  });

  it('sends the trimmed name and leaves out an empty max target', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    const fields = await fillAdd(user, {
      name: '  Lunges  ',
      defaultTarget: '10',
    });
    await user.selectOptions(fields.category(), 'legs');
    await user.click(submitButton(addForm(), 'Add exercise'));

    expect(daemon.api.addExercise).toHaveBeenCalledOnce();
    expect(daemon.api.addExercise.mock.calls[0]?.[0]).toStrictEqual({
      name: 'Lunges',
      unit: 'reps',
      category: 'legs',
      defaultTarget: 10,
      disabled: false,
    });
  });

  it('sends the unit, the max target and disabled as chosen', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    const fields = await fillAdd(user, {
      name: 'Side plank',
      defaultTarget: '30',
      maxTarget: '60',
    });
    await user.selectOptions(fields.unit(), 'seconds');
    await user.selectOptions(fields.category(), 'core');
    await user.click(fields.disabled());
    await user.click(submitButton(addForm(), 'Add exercise'));

    expect(daemon.api.addExercise.mock.calls[0]?.[0]).toStrictEqual({
      name: 'Side plank',
      unit: 'seconds',
      category: 'core',
      defaultTarget: 30,
      maxTarget: 60,
      disabled: true,
    });
  });

  it('submits with Enter in a field', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    const fields = await fillAdd(user, { name: 'Lunges', defaultTarget: '10' });
    await user.type(fields.defaultTarget(), '{Enter}');

    expect(daemon.api.addExercise).toHaveBeenCalledOnce();
  });

  it('closes after a successful add, lists the new exercise, announces it and refetches the list', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    await fillAdd(user, { name: 'Lunges', defaultTarget: '10' });
    await user.click(submitButton(addForm(), 'Add exercise'));

    expect(
      await screen.findByRole('button', { name: 'Edit, Lunges' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('form', { name: 'Add exercise' }),
    ).not.toBeInTheDocument();
    expect(announcedText()).toBe('Added Lunges.');
    await waitFor(() => {
      expect(daemon.api.getExercises).toHaveBeenCalledTimes(2);
    });
  });

  it('announces the name as the daemon stored it', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    daemon.api.addExercise.mockResolvedValue(
      exerciseWith({ id: NEW_EXERCISE_ID, name: 'Lunges (stored)' }),
    );
    await renderExercises(daemon);

    await fillAdd(user, { name: 'Lunges', defaultTarget: '10' });
    await user.click(submitButton(addForm(), 'Add exercise'));

    await waitFor(() => {
      expect(announcedText()).toBe('Added Lunges (stored).');
    });
  });

  it('closes on Cancel without sending, and opens empty again', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    await fillAdd(user, { name: 'Lunges', defaultTarget: '10' });
    await user.click(within(addForm()).getByRole('button', { name: 'Cancel' }));

    expect(
      screen.queryByRole('form', { name: 'Add exercise' }),
    ).not.toBeInTheDocument();
    expect(daemon.api.addExercise).not.toHaveBeenCalled();
    const fields = await openAdd(user);
    expect(fields.name()).toHaveValue('');
  });
});

describe('Edit form (AC 10)', () => {
  it('opens in the exercise’s row with its stored values', async () => {
    const user = userEvent.setup();
    await renderExercises(
      fakeDaemon({
        exercises: [exerciseWith({ ...plankWithMax, disabled: true })],
      }),
    );

    const fields = await openEdit(user, 'Plank');

    const form = editForm('Plank');
    expect(form.closest('li')).not.toBeNull();
    expect(activeSection()).toContainElement(form);
    expect(
      within(form).getByRole('heading', { level: 3, name: 'Edit Plank' }),
    ).toBeInTheDocument();
    expect(fields.name()).toHaveValue('Plank');
    expect(fields.unit()).toHaveValue('seconds');
    expect(fields.category()).toHaveValue('core');
    expect(fields.defaultTarget()).toHaveValue(45);
    expect(fields.maxTarget()).toHaveValue(90);
    expect(fields.disabled()).toBeChecked();
    expect(submitButton(form, 'Save')).toHaveAttribute('type', 'submit');
  });

  it('shows an empty max target when none is stored', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps] }));

    const fields = await openEdit(user, 'Push-ups');

    expect(fields.maxTarget()).toHaveValue(null);
  });

  it('sends only the fields that differ from the exercise', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    const fields = await openEdit(user, 'Push-ups');
    await user.clear(fields.defaultTarget());
    await user.type(fields.defaultTarget(), '20');
    await user.selectOptions(fields.category(), 'core');
    await user.click(submitButton(editForm('Push-ups'), 'Save'));

    expect(daemon.api.updateExercise).toHaveBeenCalledOnce();
    expect(daemon.api.updateExercise.mock.calls[0]).toStrictEqual([
      PUSH_UPS_ID,
      { category: 'core', defaultTarget: 20 },
    ]);
  });

  it('sends a trimmed new name', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    const fields = await openEdit(user, 'Push-ups');
    await user.clear(fields.name());
    await user.type(fields.name(), '  Knee push-ups ');
    await user.click(submitButton(editForm('Push-ups'), 'Save'));

    expect(daemon.api.updateExercise.mock.calls[0]).toStrictEqual([
      PUSH_UPS_ID,
      { name: 'Knee push-ups' },
    ]);
  });

  it('sends maxTarget: null when a stored max target is emptied', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [plankWithMax] });
    await renderExercises(daemon);

    const fields = await openEdit(user, 'Plank');
    await user.clear(fields.maxTarget());
    await user.click(submitButton(editForm('Plank'), 'Save'));

    expect(daemon.api.updateExercise.mock.calls[0]).toStrictEqual([
      PLANK_ID,
      { maxTarget: null },
    ]);
  });

  it('sends nothing when nothing changed, closes and announces it', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    const fields = await openEdit(user, 'Push-ups');
    await user.clear(fields.name());
    await user.type(fields.name(), 'Push-ups');
    await user.click(submitButton(editForm('Push-ups'), 'Save'));

    expect(daemon.api.updateExercise).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('form', { name: 'Edit Push-ups' }),
    ).not.toBeInTheDocument();
    expect(announcedText()).toBe('No changes to save.');
  });

  it('closes after a successful save, shows the stored exercise and announces it', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    const fields = await openEdit(user, 'Push-ups');
    await user.clear(fields.name());
    await user.type(fields.name(), 'Knee push-ups');
    await user.click(submitButton(editForm('Push-ups'), 'Save'));

    expect(
      await screen.findByRole('button', { name: 'Edit, Knee push-ups' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('form', { name: 'Edit Push-ups' }),
    ).not.toBeInTheDocument();
    expect(announcedText()).toBe('Saved Knee push-ups.');
    await waitFor(() => {
      expect(daemon.api.getExercises).toHaveBeenCalledTimes(2);
    });
  });

  it('closes on Cancel without sending and keeps the exercise as it was', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    const fields = await openEdit(user, 'Push-ups');
    await user.clear(fields.name());
    await user.type(fields.name(), 'Something else');
    await user.click(
      within(editForm('Push-ups')).getByRole('button', { name: 'Cancel' }),
    );

    expect(daemon.api.updateExercise).not.toHaveBeenCalled();
    expect(button('Edit, Push-ups')).toBeInTheDocument();
  });

  it('keeps one form open at a time: opening another drops the first', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps, squats] }));

    const add = await openAdd(user);
    await user.type(add.name(), 'Lunges');
    await openEdit(user, 'Squats');

    expect(
      screen.queryByRole('form', { name: 'Add exercise' }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByRole('form')).toEqual([editForm('Squats')]);

    await openEdit(user, 'Push-ups');
    expect(screen.getAllByRole('form')).toEqual([editForm('Push-ups')]);
    const reopened = await openAdd(user);
    expect(reopened.name()).toHaveValue('');
  });

  it('keeps what the user typed through a refetch', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps, squats] });
    await renderExercises(daemon);

    const fields = await openEdit(user, 'Push-ups');
    await user.clear(fields.name());
    await user.type(fields.name(), 'Knee push-ups');
    await daemon.sendChanged('exercises');
    await waitFor(() => {
      expect(daemon.api.getExercises).toHaveBeenCalledTimes(2);
    });

    expect(formFields(editForm('Push-ups')).name()).toHaveValue(
      'Knee push-ups',
    );
  });
});

describe('Locked unit (AC 10)', () => {
  const withEntries: Exercise = exerciseWith({ hasEntries: true });

  it('shows the unit read-only with its reason while the exercise has entries', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [withEntries] }));

    const fields = await openEdit(user, 'Push-ups');

    expect(fields.lockedUnit()).toHaveValue('reps');
    expect(fields.lockedUnit()).toHaveAttribute('readonly');
    expect(fields.lockedUnit()).toHaveAccessibleDescription(
      'Locked because Push-ups has entries.',
    );
    expect(
      within(editForm('Push-ups')).queryByRole('combobox', { name: 'Unit' }),
    ).not.toBeInTheDocument();
  });

  it('keeps the locked unit focusable', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [withEntries] }));

    const fields = await openEdit(user, 'Push-ups');
    fields.lockedUnit().focus();

    expect(fields.lockedUnit()).toHaveFocus();
  });

  it('never sends a locked unit', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [withEntries] });
    await renderExercises(daemon);

    const fields = await openEdit(user, 'Push-ups');
    await user.clear(fields.defaultTarget());
    await user.type(fields.defaultTarget(), '18');
    await user.click(submitButton(editForm('Push-ups'), 'Save'));

    expect(daemon.api.updateExercise.mock.calls[0]).toStrictEqual([
      PUSH_UPS_ID,
      { defaultTarget: 18 },
    ]);
  });

  it('offers the unit as a choice while the exercise has no entries', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps] }));

    const fields = await openEdit(user, 'Push-ups');

    expect(fields.unit()).toHaveValue('reps');
    expect(
      within(editForm('Push-ups')).queryByRole('textbox', {
        name: 'Unit (locked)',
      }),
    ).not.toBeInTheDocument();
  });

  it('locks the unit of an open form when a refetch says the exercise has entries now, and keeps what was typed', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    const fields = await openEdit(user, 'Push-ups');
    await user.clear(fields.name());
    await user.type(fields.name(), 'Knee push-ups');
    daemon.exercises = [withEntries];
    await daemon.sendChanged('exercises');

    const form = editForm('Push-ups');
    expect(
      await within(form).findByRole('textbox', { name: 'Unit (locked)' }),
    ).toHaveValue('reps');
    expect(formFields(form).name()).toHaveValue('Knee push-ups');
  });
});

describe('Form checks before sending (AC 10)', () => {
  it('refuses an empty name without sending', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    const fields = await fillAdd(user, { name: '   ', defaultTarget: '10' });
    await user.click(submitButton(addForm(), 'Add exercise'));

    expect(fields.name()).toHaveAccessibleDescription(
      `${hints.name} ${nameError}`,
    );
    expect(fields.name()).toHaveAttribute('aria-invalid', 'true');
    expect(daemon.api.addExercise).not.toHaveBeenCalled();
  });

  it.each(['', '0', '1001', '1.5'])(
    'refuses the default target "%s" without sending',
    async (defaultTarget) => {
      const user = userEvent.setup();
      const daemon = fakeDaemon({ exercises: [pushUps] });
      await renderExercises(daemon);

      const fields = await openAdd(user);
      await user.type(fields.name(), 'Lunges');
      if (defaultTarget !== '') {
        await user.type(fields.defaultTarget(), defaultTarget);
      }
      await user.click(submitButton(addForm(), 'Add exercise'));

      expect(fields.defaultTarget()).toHaveAccessibleDescription(
        `${hints.defaultTarget} ${defaultTargetError}`,
      );
      expect(daemon.api.addExercise).not.toHaveBeenCalled();
    },
  );

  it.each(['1', '1000'])(
    'accepts the default target %s',
    async (defaultTarget) => {
      const user = userEvent.setup();
      const daemon = fakeDaemon({ exercises: [pushUps] });
      await renderExercises(daemon);

      await fillAdd(user, { name: 'Lunges', defaultTarget });
      await user.click(submitButton(addForm(), 'Add exercise'));

      expect(daemon.api.addExercise).toHaveBeenCalledOnce();
    },
  );

  it.each(['0', '1001', '1.5'])(
    'refuses the max target "%s" without sending',
    async (maxTarget) => {
      const user = userEvent.setup();
      const daemon = fakeDaemon({ exercises: [pushUps] });
      await renderExercises(daemon);

      const fields = await fillAdd(user, {
        name: 'Lunges',
        defaultTarget: '1',
        maxTarget,
      });
      await user.click(submitButton(addForm(), 'Add exercise'));

      expect(fields.maxTarget()).toHaveAccessibleDescription(
        `${hints.maxTarget} ${maxTargetError}`,
      );
      expect(daemon.api.addExercise).not.toHaveBeenCalled();
    },
  );

  it('refuses a max target below the default target, naming the default as typed', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    const fields = await fillAdd(user, {
      name: 'Lunges',
      defaultTarget: '15',
      maxTarget: '10',
    });
    await user.click(submitButton(addForm(), 'Add exercise'));

    expect(fields.maxTarget()).toHaveAccessibleDescription(
      `${hints.maxTarget} Error: Enter at least the default target, 15, or leave it empty.`,
    );
    expect(daemon.api.addExercise).not.toHaveBeenCalled();
  });

  it('accepts a max target equal to the default target', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    await renderExercises(daemon);

    await fillAdd(user, {
      name: 'Lunges',
      defaultTarget: '15',
      maxTarget: '15',
    });
    await user.click(submitButton(addForm(), 'Add exercise'));

    expect(daemon.api.addExercise).toHaveBeenCalledOnce();
  });

  it('checks the merged values in the edit form too', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [squats] });
    await renderExercises(daemon);

    const fields = await openEdit(user, 'Squats');
    await user.clear(fields.defaultTarget());
    await user.type(fields.defaultTarget(), '50');
    await user.click(submitButton(editForm('Squats'), 'Save'));

    expect(fields.maxTarget()).toHaveAccessibleDescription(
      `${hints.maxTarget} Error: Enter at least the default target, 50, or leave it empty.`,
    );
    expect(daemon.api.updateExercise).not.toHaveBeenCalled();
  });

  it('shows every field’s error at once', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps] }));

    const fields = await openAdd(user);
    await user.type(fields.maxTarget(), '0');
    await user.click(submitButton(addForm(), 'Add exercise'));

    expect(fields.name()).toHaveAccessibleDescription(
      `${hints.name} ${nameError}`,
    );
    expect(fields.defaultTarget()).toHaveAccessibleDescription(
      `${hints.defaultTarget} ${defaultTargetError}`,
    );
    expect(fields.maxTarget()).toHaveAccessibleDescription(
      `${hints.maxTarget} ${maxTargetError}`,
    );
  });

  it('clears a field’s error when that field changes, and keeps the others', async () => {
    const user = userEvent.setup();
    await renderExercises(fakeDaemon({ exercises: [pushUps] }));

    const fields = await openAdd(user);
    await user.click(submitButton(addForm(), 'Add exercise'));
    await user.type(fields.name(), 'L');

    expect(fields.name()).toHaveAccessibleDescription(hints.name);
    expect(fields.name()).not.toHaveAttribute('aria-invalid', 'true');
    expect(fields.defaultTarget()).toHaveAccessibleDescription(
      `${hints.defaultTarget} ${defaultTargetError}`,
    );
  });
});

describe('Errors the API answers (AC 10)', () => {
  it('shows exercise_name_taken at Name and keeps the form with what was typed', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    daemon.api.addExercise.mockRejectedValue(
      daemonError('exercise_name_taken', 'Another exercise is called Squats'),
    );
    await renderExercises(daemon);

    const fields = await fillAdd(user, { name: 'squats', defaultTarget: '20' });
    await user.click(submitButton(addForm(), 'Add exercise'));

    await waitFor(() => {
      expect(fields.name()).toHaveAccessibleDescription(
        `${hints.name} ${nameTakenError}`,
      );
    });
    expect(fields.name()).toHaveValue('squats');
    expect(fields.defaultTarget()).toHaveValue(20);
    expect(alertTexts()).toEqual([]);
  });

  it('shows exercise_has_entries at Unit', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    daemon.api.updateExercise.mockRejectedValue(
      daemonError(
        'exercise_has_entries',
        'The unit cannot change once the exercise has entries',
      ),
    );
    await renderExercises(daemon);

    const fields = await openEdit(user, 'Push-ups');
    await user.selectOptions(fields.unit(), 'seconds');
    await user.click(submitButton(editForm('Push-ups'), 'Save'));

    await waitFor(() => {
      expect(
        within(editForm('Push-ups')).getByRole('combobox', { name: 'Unit' }),
      ).toHaveAccessibleDescription(hasEntriesError);
    });
    expect(alertTexts()).toEqual([]);
  });

  // decisions.md, gap 1: the error refetches the list, so the unit locks.
  it('refetches the list after exercise_has_entries and locks the unit with the error at it, keeping what was typed', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    daemon.api.updateExercise.mockRejectedValue(
      daemonError(
        'exercise_has_entries',
        'The unit cannot change once the exercise has entries',
      ),
    );
    await renderExercises(daemon);

    const fields = await openEdit(user, 'Push-ups');
    await user.selectOptions(fields.unit(), 'seconds');
    await user.clear(fields.defaultTarget());
    await user.type(fields.defaultTarget(), '20');
    daemon.exercises = [exerciseWith({ hasEntries: true })];
    await user.click(submitButton(editForm('Push-ups'), 'Save'));

    const form = editForm('Push-ups');
    const lockedUnit = await within(form).findByRole('textbox', {
      name: 'Unit (locked)',
    });
    expect(daemon.api.getExercises).toHaveBeenCalledTimes(2);
    expect(lockedUnit).toHaveValue('reps');
    expect(lockedUnit).toHaveAccessibleDescription(
      `Locked because Push-ups has entries. ${hasEntriesError}`,
    );
    expect(formFields(form).defaultTarget()).toHaveValue(20);
    expect(alertTexts()).toEqual([]);
  });

  // decisions.md: the leading API field name is replaced by the field's
  // label; a full stop is added when the message has none (UI draft §3.4).
  it.each([
    {
      field: 'name',
      message: 'name must not contain control characters',
      description: `${hints.name} Error: Name must not contain control characters.`,
      of: (form: HTMLElement) => formFields(form).name(),
    },
    {
      field: 'unit',
      message: 'unit must be one of reps, seconds',
      description: 'Error: Unit must be one of reps, seconds.',
      of: (form: HTMLElement) => formFields(form).unit(),
    },
    {
      field: 'category',
      message: 'category must be one of push, pull, legs, core, mobility',
      description:
        'Error: Category must be one of push, pull, legs, core, mobility.',
      of: (form: HTMLElement) => formFields(form).category(),
    },
    {
      field: 'defaultTarget',
      message: 'defaultTarget must be at most 1000.',
      description: `${hints.defaultTarget} Error: Default target must be at most 1000.`,
      of: (form: HTMLElement) => formFields(form).defaultTarget(),
    },
    {
      field: 'maxTarget',
      message: 'maxTarget must not be below defaultTarget',
      description: `${hints.maxTarget} Error: Max target must not be below defaultTarget.`,
      of: (form: HTMLElement) => formFields(form).maxTarget(),
    },
    {
      field: 'disabled',
      message: 'disabled must be a boolean',
      description: `${hints.disabled} Error: Disabled must be a boolean.`,
      of: (form: HTMLElement) => formFields(form).disabled(),
    },
  ])(
    'shows an invalid_request naming $field at that field, under its label',
    async ({ message, description, of }) => {
      const user = userEvent.setup();
      const daemon = fakeDaemon({ exercises: [pushUps] });
      daemon.api.addExercise.mockRejectedValue(
        daemonError('invalid_request', message),
      );
      await renderExercises(daemon);

      await fillAdd(user, { name: 'Lunges', defaultTarget: '10' });
      await user.click(submitButton(addForm(), 'Add exercise'));

      await waitFor(() => {
        expect(of(addForm())).toHaveAccessibleDescription(description);
      });
      expect(alertTexts()).toEqual([]);
    },
  );

  it.each([
    {
      case: 'naming a field the form does not have',
      message: 'dailyGoal must be at most 10000',
      alert: 'Couldn’t add the exercise. dailyGoal must be at most 10000.',
    },
    {
      case: 'naming a field only after its first word',
      message: 'the request body must name at least one field to change',
      alert:
        'Couldn’t add the exercise. the request body must name at least one field to change.',
    },
    {
      case: 'whose first word only starts like a field',
      message: 'names must be unique',
      alert: 'Couldn’t add the exercise. names must be unique.',
    },
  ])(
    'shows an invalid_request $case above the form',
    async ({ message, alert }) => {
      const user = userEvent.setup();
      const daemon = fakeDaemon({ exercises: [pushUps] });
      daemon.api.addExercise.mockRejectedValue(
        daemonError('invalid_request', message),
      );
      await renderExercises(daemon);

      const fields = await fillAdd(user, {
        name: 'Lunges',
        defaultTarget: '10',
      });
      await user.click(submitButton(addForm(), 'Add exercise'));

      expect(await findAlertWithText(alert, addForm())).toBeInTheDocument();
      expect(fields.name()).toHaveAccessibleDescription(hints.name);
    },
  );

  it.each([
    {
      answer: 'limit_reached',
      error: daemonError(
        'limit_reached',
        'At most 500 exercises can be stored',
      ),
      alert: 'Couldn’t add the exercise. At most 500 exercises can be stored.',
    },
    {
      answer: 'storage_error',
      error: daemonError(
        'storage_error',
        'The data file could not be written.',
      ),
      alert: 'Couldn’t add the exercise. The data file could not be written.',
    },
    {
      answer: 'an unreachable daemon',
      error: daemonUnreachable(),
      alert:
        'Couldn’t add the exercise. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    },
    {
      answer: 'an unreadable answer',
      error: answerUnreadable(),
      alert:
        'Couldn’t add the exercise. The daemon’s answer could not be read. Reload the page; if it happens again, update DeskReps.',
    },
  ])(
    'shows $answer on add above the form and keeps it open',
    async ({ error, alert }) => {
      const user = userEvent.setup();
      const daemon = fakeDaemon({ exercises: [pushUps] });
      daemon.api.addExercise.mockRejectedValue(error);
      await renderExercises(daemon);

      const fields = await fillAdd(user, {
        name: 'Lunges',
        defaultTarget: '10',
      });
      await user.click(submitButton(addForm(), 'Add exercise'));

      expect(await findAlertWithText(alert, addForm())).toBeInTheDocument();
      expect(fields.name()).toHaveValue('Lunges');
    },
  );

  it.each([
    {
      answer: 'exercise_archived',
      error: daemonError('exercise_archived', 'The exercise is archived'),
      alert: 'Couldn’t save the changes. The exercise is archived.',
    },
    {
      answer: 'not_found',
      error: daemonError('not_found', 'The exercise does not exist'),
      alert: 'Couldn’t save the changes. The exercise does not exist.',
    },
    {
      answer: 'storage_error',
      error: daemonError('storage_error', 'The data file could not be written'),
      alert: 'Couldn’t save the changes. The data file could not be written.',
    },
    {
      answer: 'an unreachable daemon',
      error: daemonUnreachable(),
      alert:
        'Couldn’t save the changes. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    },
  ])(
    'shows $answer on save above the form and keeps it open',
    async ({ error, alert }) => {
      const user = userEvent.setup();
      const daemon = fakeDaemon({ exercises: [pushUps] });
      daemon.api.updateExercise.mockRejectedValue(error);
      await renderExercises(daemon);

      const fields = await openEdit(user, 'Push-ups');
      await user.clear(fields.defaultTarget());
      await user.type(fields.defaultTarget(), '20');
      await user.click(submitButton(editForm('Push-ups'), 'Save'));

      expect(
        await findAlertWithText(alert, editForm('Push-ups')),
      ).toBeInTheDocument();
      expect(fields.defaultTarget()).toHaveValue(20);
    },
  );

  it('keeps an API error through a refetch that shows nothing new', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    daemon.api.addExercise.mockRejectedValue(
      daemonError('storage_error', 'The data file could not be written'),
    );
    await renderExercises(daemon);
    const alert =
      'Couldn’t add the exercise. The data file could not be written.';

    await fillAdd(user, { name: 'Lunges', defaultTarget: '10' });
    await user.click(submitButton(addForm(), 'Add exercise'));
    await findAlertWithText(alert, addForm());
    await daemon.sendChanged('exercises');
    await waitFor(() => {
      expect(daemon.api.getExercises).toHaveBeenCalledTimes(2);
    });

    expect(alertTexts()).toEqual([alert]);
  });

  it('clears an API field error when that field changes', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    daemon.api.addExercise.mockRejectedValue(
      daemonError('exercise_name_taken', 'Another exercise is called Squats'),
    );
    await renderExercises(daemon);

    const fields = await fillAdd(user, { name: 'squats', defaultTarget: '20' });
    await user.click(submitButton(addForm(), 'Add exercise'));
    await waitFor(() => {
      expect(fields.name()).toHaveAccessibleDescription(
        `${hints.name} ${nameTakenError}`,
      );
    });
    await user.type(fields.name(), '2');

    expect(fields.name()).toHaveAccessibleDescription(hints.name);
  });

  it('clears the alert above the form when the user submits again', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    const second = deferred<Exercise>();
    daemon.api.addExercise
      .mockRejectedValueOnce(daemonUnreachable())
      .mockReturnValueOnce(second.promise);
    await renderExercises(daemon);

    await fillAdd(user, { name: 'Lunges', defaultTarget: '10' });
    await user.click(submitButton(addForm(), 'Add exercise'));
    await findAlertWithText(
      'Couldn’t add the exercise. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    );
    await user.click(submitButton(addForm(), 'Add exercise'));

    expect(alertTexts()).toEqual([]);
  });
});

describe('Form in flight (AC 10)', () => {
  it('marks the form busy and its buttons unavailable, with the fields still editable', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    daemon.api.addExercise.mockReturnValue(new Promise(() => undefined));
    await renderExercises(daemon);

    const fields = await fillAdd(user, { name: 'Lunges', defaultTarget: '10' });
    await user.click(submitButton(addForm(), 'Add exercise'));

    const form = addForm();
    expect(form).toHaveAttribute('aria-busy', 'true');
    expect(submitButton(form, 'Add exercise')).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(
      within(form).getByRole('button', { name: 'Cancel' }),
    ).toHaveAttribute('aria-disabled', 'true');
    await user.type(fields.name(), 's');
    expect(fields.name()).toHaveValue('Lungess');
  });

  // decisions.md, review round 1 minor 2.
  it('makes the other rows’ Edit and Add exercise busy while an edit is saved, so no second form opens', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps, squats] });
    daemon.api.updateExercise.mockReturnValue(new Promise(() => undefined));
    await renderExercises(daemon);

    const fields = await openEdit(user, 'Push-ups');
    await user.clear(fields.defaultTarget());
    await user.type(fields.defaultTarget(), '20');
    await user.click(submitButton(editForm('Push-ups'), 'Save'));

    expect(button('Edit, Squats')).toHaveAttribute('aria-disabled', 'true');
    expect(button('Add exercise')).toHaveAttribute('aria-disabled', 'true');
    await user.click(button('Edit, Squats'));
    await user.click(button('Add exercise'));
    expect(screen.getAllByRole('form')).toEqual([editForm('Push-ups')]);
  });

  it('makes every row’s Edit busy while an add is saved, so no second form opens', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps, squats] });
    daemon.api.addExercise.mockReturnValue(new Promise(() => undefined));
    await renderExercises(daemon);

    await fillAdd(user, { name: 'Lunges', defaultTarget: '10' });
    await user.click(submitButton(addForm(), 'Add exercise'));

    expect(button('Edit, Push-ups')).toHaveAttribute('aria-disabled', 'true');
    expect(button('Edit, Squats')).toHaveAttribute('aria-disabled', 'true');
    await user.click(button('Edit, Push-ups'));
    expect(screen.getAllByRole('form')).toEqual([addForm()]);
  });

  // decisions.md, review round 2: Remove opens a panel too.
  it('makes the other rows’ Remove busy while an edit is saved, so no question opens and the save still lands', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps, squats] });
    const save = deferred<Exercise>();
    daemon.api.updateExercise.mockReturnValue(save.promise);
    await renderExercises(daemon);

    const fields = await openEdit(user, 'Push-ups');
    await user.clear(fields.defaultTarget());
    await user.type(fields.defaultTarget(), '20');
    await user.click(submitButton(editForm('Push-ups'), 'Save'));

    expect(button('Remove, Squats')).toHaveAttribute('aria-disabled', 'true');
    await user.click(button('Remove, Squats'));
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(screen.getAllByRole('form')).toEqual([editForm('Push-ups')]);

    save.resolve(exerciseWith({ defaultTarget: 20 }));
    await waitFor(() => {
      expect(announcedText()).toBe('Saved Push-ups.');
    });
  });

  it('makes every row’s Remove busy while an add is saved, so no question opens and the add still lands', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps, squats] });
    const save = deferred<Exercise>();
    daemon.api.addExercise.mockReturnValue(save.promise);
    await renderExercises(daemon);

    await fillAdd(user, { name: 'Lunges', defaultTarget: '10' });
    await user.click(submitButton(addForm(), 'Add exercise'));

    expect(button('Remove, Push-ups')).toHaveAttribute('aria-disabled', 'true');
    expect(button('Remove, Squats')).toHaveAttribute('aria-disabled', 'true');
    await user.click(button('Remove, Squats'));
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(screen.getAllByRole('form')).toEqual([addForm()]);

    save.resolve(
      exerciseWith({ id: NEW_EXERCISE_ID, name: 'Lunges', defaultTarget: 10 }),
    );
    await waitFor(() => {
      expect(announcedText()).toBe('Added Lunges.');
    });
  });

  it('ignores another submit, Cancel and Escape while the save is in flight', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ exercises: [pushUps] });
    daemon.api.addExercise.mockReturnValue(new Promise(() => undefined));
    await renderExercises(daemon);

    await fillAdd(user, { name: 'Lunges', defaultTarget: '10' });
    await user.click(submitButton(addForm(), 'Add exercise'));
    await user.click(submitButton(addForm(), 'Add exercise'));
    await user.click(within(addForm()).getByRole('button', { name: 'Cancel' }));
    await user.keyboard('{Escape}');

    expect(daemon.api.addExercise).toHaveBeenCalledOnce();
    expect(addForm()).toBeInTheDocument();
  });
});
