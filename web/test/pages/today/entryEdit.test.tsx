import { cleanup, screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  EntriesResponse,
  LogEntry,
  PatchEntryResponse,
} from '../../../../src/api/contract';
import { pullUps, wallSit } from '../../helpers/exercises';
import {
  ENTRY_1035_ID,
  ENTRY_0815_ID,
  editHints,
  entryButton,
  entryEditForm,
  entryRow,
  entryRowTexts,
  entryWith,
  fieldError,
  oldPushUps,
  oldPushUpsAt0815,
  plankAt0958,
  pushUpsAt0840,
  pushUpsAt1035,
  queryEntryEditForms,
  todaysEntries,
  totalsLines,
} from '../../helpers/entries';
import {
  answerUnreadable,
  daemonError,
  daemonUnreachable,
  deferred,
  fakeDaemon,
  type FakeDaemon,
} from '../../helpers/fakeApiClient';
import {
  logFields,
  logForm,
  manualLogButton,
  optionNames,
} from '../../helpers/logForm';
import {
  alertTexts,
  announcer,
  findAlertWithText,
  isBusy,
} from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from '../../helpers/renderToday';
import {
  PLANK_ID,
  PUSH_UPS_ID,
  isoFromLocalTime,
  localMoment,
  plank,
  pushUps,
} from '../../helpers/state';

type User = ReturnType<typeof userEvent.setup>;

function withEntries(entries: LogEntry[] = todaysEntries): FakeDaemon {
  return fakeDaemon({ entries });
}

// Opens the 10:35 Push-ups entry's form (UI draft §3.5).
async function openEdit(user: User, entry = '10:35 Push-ups', time = '10:35') {
  await user.click(entryButton('Edit', entry));
  return logFields(entryEditForm(time));
}

async function replaceValue(
  user: User,
  field: HTMLElement,
  value: string,
): Promise<void> {
  await user.clear(field);
  if (value !== '') await user.type(field, value);
}

function save(time = '10:35'): HTMLElement {
  return logFields(entryEditForm(time)).submit('Save');
}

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

describe('Opening the edit form (AC 7, UI draft §3.4, §3.5)', () => {
  it('opens the form in the row in place of its text and buttons', async () => {
    const user = userEvent.setup();
    await renderToday(withEntries());

    await openEdit(user);

    const row = entryRow(0);
    const form = entryEditForm('10:35');
    expect(row.contains(form)).toBe(true);
    expect(within(row).queryByText('Slow tempo, full range')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Edit, 10:35 Push-ups entry' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Delete, 10:35 Push-ups entry' }),
    ).not.toBeInTheDocument();
    expect(
      within(form).getByRole('heading', {
        level: 4,
        name: 'Edit the 10:35 entry',
      }),
    ).toBeInTheDocument();
  });

  it('prefills the entry’s exercise, amount, sets, local time and note', async () => {
    const user = userEvent.setup();
    await renderToday(withEntries());

    const fields = await openEdit(user);

    expect(fields.exercise()).toHaveValue(PUSH_UPS_ID);
    expect(fields.exercise()).toHaveDisplayValue('Push-ups');
    expect(fields.amount()).toHaveValue(20);
    expect(fields.sets()).toHaveValue(2);
    expect(fields.time()).toHaveValue('10:35');
    expect(fields.note()).toHaveValue('Slow tempo, full range');
  });

  it('leaves Sets and Note empty for an entry without them', async () => {
    const user = userEvent.setup();
    await renderToday(withEntries());

    const fields = await openEdit(user, '09:58 Plank', '09:58');

    expect(fields.sets()).toHaveValue(null);
    expect(fields.note()).toHaveValue('');
  });

  it('offers the active exercises in the list’s order, disabled ones included, archived ones left out', async () => {
    const user = userEvent.setup();
    await renderToday(
      fakeDaemon({
        exercises: [pushUps, wallSit, plank, pullUps],
        entries: todaysEntries,
      }),
    );

    const fields = await openEdit(user);

    expect(optionNames(fields.exercise())).toEqual([
      'Push-ups',
      'Plank',
      'Pull-ups',
    ]);
    expect(fields.exercise()).toHaveAccessibleDescription('');
  });

  it('offers the entry’s archived exercise first, marked archived, with a hint that it can stay', async () => {
    const user = userEvent.setup();
    await renderToday(
      fakeDaemon({
        exercises: [pushUps, oldPushUps, plank],
        entries: [oldPushUpsAt0815],
      }),
    );

    const fields = await openEdit(user, '08:15 Old push-ups', '08:15');

    expect(optionNames(fields.exercise())).toEqual([
      'Old push-ups (archived)',
      'Push-ups',
      'Plank',
    ]);
    expect(fields.exercise()).toHaveDisplayValue('Old push-ups (archived)');
    expect(fields.exercise()).toHaveAccessibleDescription(
      'Old push-ups is archived: this entry can stay on it, but it can’t be chosen for another one.',
    );
  });

  it('gives the fields the log form’s limits', async () => {
    const user = userEvent.setup();
    await renderToday(withEntries());

    const fields = await openEdit(user);

    expect(fields.amount()).toHaveAttribute('min', '1');
    expect(fields.amount()).toHaveAttribute('max', '10000');
    expect(fields.amount()).toHaveAttribute('step', '1');
    expect(fields.sets()).toHaveAttribute('min', '1');
    expect(fields.sets()).toHaveAttribute('max', '100');
    expect(fields.time()).toHaveAttribute('type', 'time');
    expect(fields.note()).toHaveAttribute('maxlength', '500');
  });

  it('describes each field with its hint, Amount naming the chosen exercise’s unit', async () => {
    const user = userEvent.setup();
    await renderToday(withEntries());

    const fields = await openEdit(user);

    expect(fields.amount()).toHaveAccessibleDescription(editHints.reps);
    expect(fields.sets()).toHaveAccessibleDescription(editHints.sets);
    expect(fields.time()).toHaveAccessibleDescription(editHints.time);
    expect(fields.note()).toHaveAccessibleDescription(editHints.note);

    await user.selectOptions(fields.exercise(), 'Plank');

    expect(fields.amount()).toHaveAccessibleDescription(editHints.seconds);
  });

  it('keeps one form or confirmation open in the list at a time, dropping what was typed', async () => {
    const user = userEvent.setup();
    await renderToday(withEntries());

    const first = await openEdit(user);
    await replaceValue(user, first.amount(), '30');
    await user.click(entryButton('Delete', '09:58 Plank'));

    expect(queryEntryEditForms()).toEqual([]);
    expect(
      screen.getByRole('group', { name: 'Delete the 09:58 Plank entry?' }),
    ).toBeInTheDocument();

    await user.click(entryButton('Edit', '10:35 Push-ups'));
    expect(
      screen.queryByRole('group', { name: 'Delete the 09:58 Plank entry?' }),
    ).not.toBeInTheDocument();
    expect(logFields(entryEditForm('10:35')).amount()).toHaveValue(20);
  });

  it('lets the log form stay open next to an entry’s form', async () => {
    const user = userEvent.setup();
    await renderToday(withEntries());

    await user.click(manualLogButton());
    await openEdit(user);

    expect(logForm('Log an exercise')).toBeInTheDocument();
    expect(entryEditForm('10:35')).toBeInTheDocument();
  });

  it('closes on Cancel without sending', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await replaceValue(user, fields.amount(), '30');
    await user.click(fields.cancel());

    expect(queryEntryEditForms()).toEqual([]);
    expect(entryRowTexts()[0]).toBe(
      '10:35 Push-ups: 20 reps · 2 sets Slow tempo, full range',
    );
    expect(daemon.api.updateEntry).not.toHaveBeenCalled();
  });

  it('closes on Escape without sending', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await replaceValue(user, fields.amount(), '30');
    await user.keyboard('{Escape}');

    expect(queryEntryEditForms()).toEqual([]);
    expect(daemon.api.updateEntry).not.toHaveBeenCalled();
  });
});

describe('What the edit form sends (AC 7, UI draft §3.5)', () => {
  it('sends only a changed amount', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await replaceValue(user, fields.amount(), '25');
    await user.click(save());

    expect(daemon.api.updateEntry.mock.calls).toStrictEqual([
      [ENTRY_1035_ID, { amount: 25 }],
    ]);
  });

  it('sends another exercise’s id when one is chosen', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await user.selectOptions(fields.exercise(), 'Plank');
    await user.click(save());

    expect(daemon.api.updateEntry.mock.calls).toStrictEqual([
      [ENTRY_1035_ID, { exerciseId: PLANK_ID }],
    ]);
  });

  it('sends emptied sets as null', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await user.clear(fields.sets());
    await user.click(save());

    expect(daemon.api.updateEntry.mock.calls).toStrictEqual([
      [ENTRY_1035_ID, { sets: null }],
    ]);
  });

  it('sends sets added to an entry without them', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user, '09:58 Plank', '09:58');
    await user.type(fields.sets(), '3');
    await user.click(save('09:58'));

    expect(daemon.api.updateEntry.mock.calls).toStrictEqual([
      [plankAt0958.id, { sets: 3 }],
    ]);
  });

  it('sends a changed time as the entry’s own local date at that minute, in UTC', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await replaceValue(user, fields.time(), '09:30');
    await user.click(save());

    expect(daemon.api.updateEntry.mock.calls).toStrictEqual([
      [ENTRY_1035_ID, { at: isoFromLocalTime(9, 30) }],
    ]);
  });

  it('sends a changed note trimmed', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await user.clear(fields.note());
    await user.type(fields.note(), '  Fast tempo  ');
    await user.click(save());

    expect(daemon.api.updateEntry.mock.calls).toStrictEqual([
      [ENTRY_1035_ID, { note: 'Fast tempo' }],
    ]);
  });

  it.each([
    { case: 'emptied', typed: '' },
    { case: 'left with spaces only', typed: '   ' },
  ])('sends a stored note $case as null', async ({ typed }) => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await user.clear(fields.note());
    if (typed !== '') await user.type(fields.note(), typed);
    await user.click(save());

    expect(daemon.api.updateEntry.mock.calls).toStrictEqual([
      [ENTRY_1035_ID, { note: null }],
    ]);
  });

  it('sends nothing for a note that is the stored one once trimmed', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await user.type(fields.note(), '  ');
    await replaceValue(user, fields.amount(), '21');
    await user.click(save());

    expect(daemon.api.updateEntry.mock.calls).toStrictEqual([
      [ENTRY_1035_ID, { amount: 21 }],
    ]);
  });

  it('sends every changed field together', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await user.selectOptions(fields.exercise(), 'Plank');
    await replaceValue(user, fields.amount(), '60');
    await replaceValue(user, fields.sets(), '3');
    await replaceValue(user, fields.time(), '10:40');
    await replaceValue(user, fields.note(), 'Wall');
    await user.click(save());

    expect(daemon.api.updateEntry.mock.calls).toStrictEqual([
      [
        ENTRY_1035_ID,
        {
          exerciseId: PLANK_ID,
          amount: 60,
          sets: 3,
          at: isoFromLocalTime(10, 40),
          note: 'Wall',
        },
      ],
    ]);
  });

  it('sends nothing for the archived current exercise chosen again', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({
      exercises: [pushUps, oldPushUps, plank],
      entries: [oldPushUpsAt0815],
    });
    await renderToday(daemon);

    const fields = await openEdit(user, '08:15 Old push-ups', '08:15');
    await user.selectOptions(fields.exercise(), 'Push-ups');
    await user.selectOptions(fields.exercise(), 'Old push-ups (archived)');
    await replaceValue(user, fields.amount(), '12');
    await user.click(save('08:15'));

    expect(daemon.api.updateEntry.mock.calls).toStrictEqual([
      [ENTRY_0815_ID, { amount: 12 }],
    ]);
  });

  it('sends nothing when nothing changed, closes the form and announces it', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await replaceValue(user, fields.time(), '10:35');
    await user.click(save());

    expect(daemon.api.updateEntry).not.toHaveBeenCalled();
    expect(queryEntryEditForms()).toEqual([]);
    expect(announcer()).toHaveTextContent(/^No changes to save\.$/);
  });

  it('submits with Enter in a field', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await replaceValue(user, fields.amount(), '25');
    await user.keyboard('{Enter}');

    expect(daemon.api.updateEntry).toHaveBeenCalledOnce();
  });
});

describe('Edit checks before sending (AC 7, UI draft §3.5)', () => {
  it.each(['', '0', '10001', '1.5'])(
    'refuses the amount "%s" without sending',
    async (amount) => {
      const user = userEvent.setup();
      const daemon = withEntries();
      await renderToday(daemon);

      const fields = await openEdit(user);
      await replaceValue(user, fields.amount(), amount);
      await user.click(save());

      expect(fieldError(fields.amount())).toBe(
        'Error: Enter a whole number from 1 to 10000.',
      );
      expect(fields.amount()).toHaveAttribute('aria-invalid', 'true');
      expect(fields.amount()).toHaveFocus();
      expect(daemon.api.updateEntry).not.toHaveBeenCalled();
    },
  );

  it.each(['0', '101', '2.5'])(
    'refuses the sets "%s" without sending',
    async (sets) => {
      const user = userEvent.setup();
      const daemon = withEntries();
      await renderToday(daemon);

      const fields = await openEdit(user);
      await replaceValue(user, fields.sets(), sets);
      await user.click(save());

      expect(fieldError(fields.sets())).toBe(
        'Error: Enter a whole number from 1 to 100, or leave it empty.',
      );
      expect(fields.sets()).toHaveFocus();
      expect(daemon.api.updateEntry).not.toHaveBeenCalled();
    },
  );

  it('refuses an emptied time without sending', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await user.clear(fields.time());
    await user.click(save());

    expect(fieldError(fields.time())).toBe(
      'Error: Enter a time as HH:MM, for example 09:30.',
    );
    expect(fields.time()).toHaveFocus();
    expect(daemon.api.updateEntry).not.toHaveBeenCalled();
  });

  it('refuses a changed time after the current minute, naming now at the submit', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await replaceValue(user, fields.time(), '10:42');
    vi.setSystemTime(localMoment(10, 41, 30));
    await user.click(save());

    expect(fieldError(fields.time())).toBe(
      'Error: Enter a time no later than now, 10:41.',
    );
    expect(fields.time()).toHaveFocus();
    expect(daemon.api.updateEntry).not.toHaveBeenCalled();
  });

  it('accepts the current minute', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    vi.setSystemTime(localMoment(11, 0, 30));
    await replaceValue(user, fields.time(), '11:00');
    await user.click(save());

    expect(daemon.api.updateEntry.mock.calls).toStrictEqual([
      [ENTRY_1035_ID, { at: isoFromLocalTime(11, 0) }],
    ]);
  });

  it('does not check a linked reminder’s fire time (A52)', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await replaceValue(user, fields.time(), '07:00');
    await user.click(save());

    expect(daemon.api.updateEntry.mock.calls).toStrictEqual([
      [ENTRY_1035_ID, { at: isoFromLocalTime(7, 0) }],
    ]);
  });

  it.each([
    { case: 'a tab', note: 'felt\tgood' },
    { case: 'another control character', note: 'felt\u0007good' },
    { case: 'a C1 control character', note: 'felt\u0085good' },
  ])('refuses a note with $case (A32)', async ({ note }) => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await user.clear(fields.note());
    await user.paste(note);
    await user.click(save());

    expect(fieldError(fields.note())).toBe(
      'Error: Remove the tab or other control character.',
    );
    expect(fields.note()).toHaveFocus();
    expect(daemon.api.updateEntry).not.toHaveBeenCalled();
  });

  it('shows every invalid field’s error and focuses the first in form order', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await user.clear(fields.amount());
    await replaceValue(user, fields.sets(), '0');
    await replaceValue(user, fields.time(), '11:30');
    await user.click(save());

    expect(fieldError(fields.amount())).toBe(
      'Error: Enter a whole number from 1 to 10000.',
    );
    expect(fieldError(fields.sets())).toBe(
      'Error: Enter a whole number from 1 to 100, or leave it empty.',
    );
    expect(fieldError(fields.time())).toBe(
      'Error: Enter a time no later than now, 11:00.',
    );
    expect(fields.amount()).toHaveFocus();
  });

  it('clears a field’s error when that field changes, and only that one', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await user.clear(fields.amount());
    await replaceValue(user, fields.sets(), '0');
    await user.click(save());

    await user.type(fields.amount(), '2');

    expect(fieldError(fields.amount())).toBeNull();
    expect(fields.amount()).not.toHaveAttribute('aria-invalid');
    expect(fieldError(fields.sets())).toBe(
      'Error: Enter a whole number from 1 to 100, or leave it empty.',
    );
  });

  it('refuses another exercise archived while the form is open, keeping it chosen', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await user.selectOptions(fields.exercise(), 'Plank');
    daemon.exercises = [pushUps, { ...plank, active: false }];
    await daemon.sendChanged('exercises');
    await waitFor(() => {
      expect(daemon.api.getExercises).toHaveBeenCalledTimes(2);
    });

    expect(fields.exercise()).toHaveValue(PLANK_ID);
    await user.click(save());

    expect(fieldError(fields.exercise())).toBe(
      'Error: This exercise is archived. Choose another one.',
    );
    expect(fields.exercise()).toHaveFocus();
    expect(daemon.api.updateEntry).not.toHaveBeenCalled();
  });
});

describe('Edit while it is sent (AC 7, UI draft §3.5)', () => {
  it('marks the form busy and its buttons aria-disabled, so a second click sends nothing', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    daemon.api.updateEntry.mockReturnValue(
      deferred<PatchEntryResponse>().promise,
    );
    await renderToday(daemon);

    const fields = await openEdit(user);
    await replaceValue(user, fields.amount(), '25');
    await user.click(save());
    await user.click(save());

    const form = entryEditForm('10:35');
    expect(form).toHaveAttribute('aria-busy', 'true');
    expect(save()).toHaveAttribute('aria-disabled', 'true');
    expect(fields.cancel()).toHaveAttribute('aria-disabled', 'true');
    expect(save()).toHaveFocus();
    expect(fields.amount()).toHaveValue(25);
    expect(daemon.api.updateEntry).toHaveBeenCalledOnce();
  });

  it('ignores Cancel and Escape while it is sent', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    daemon.api.updateEntry.mockReturnValue(
      deferred<PatchEntryResponse>().promise,
    );
    await renderToday(daemon);

    const fields = await openEdit(user);
    await replaceValue(user, fields.amount(), '25');
    await user.click(save());
    await user.keyboard('{Escape}');
    await user.click(fields.cancel());

    expect(entryEditForm('10:35')).toBeInTheDocument();
  });
});

describe('After an edit is stored (AC 7, UI draft §3.5)', () => {
  it('closes the form and shows the answer in the row and totals at once, before the refetch lands', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);
    daemon.api.getEntries.mockReturnValue(deferred<EntriesResponse>().promise);

    const fields = await openEdit(user);
    await replaceValue(user, fields.amount(), '30');
    await user.click(save());

    await waitFor(() => {
      expect(queryEntryEditForms()).toEqual([]);
    });
    expect(entryRowTexts()[0]).toBe(
      '10:35 Push-ups: 30 reps · 2 sets Slow tempo, full range',
    );
    expect(totalsLines()).toEqual(['Plank 45 seconds', 'Push-ups 55 reps']);
  });

  it('moves the row to its place by its new time', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);
    daemon.api.getEntries.mockReturnValue(deferred<EntriesResponse>().promise);

    const fields = await openEdit(user);
    await replaceValue(user, fields.time(), '09:00');
    await user.click(save());

    await waitFor(() => {
      expect(entryRowTexts()).toEqual([
        '09:58 Plank: 45 seconds',
        '09:00 Push-ups: 20 reps · 2 sets Slow tempo, full range',
        '08:40 Push-ups: 25 reps',
      ]);
    });
  });

  it('refetches the list after it', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);
    await daemon.closeStream();
    daemon.changeOnWrite(() => {
      daemon.entries = [pushUpsAt0840];
    });

    const fields = await openEdit(user);
    await replaceValue(user, fields.amount(), '30');
    await user.click(save());

    await waitFor(() => {
      expect(entryRowTexts()).toEqual(['08:40 Push-ups: 25 reps']);
    });
    expect(daemon.api.getEntries).toHaveBeenCalledTimes(2);
  });

  it('announces what was saved, from the answer', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await replaceValue(user, fields.amount(), '25');
    await user.click(save());

    await waitFor(() => {
      expect(announcer()).toHaveTextContent(
        /^Saved Push-ups: 25 reps at 10:35\.$/,
      );
    });
  });

  it('announces the exercise and time the daemon answered with', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    daemon.api.updateEntry.mockResolvedValue({
      ...pushUpsAt1035,
      exerciseId: PLANK_ID,
      amount: 1,
      at: isoFromLocalTime(9, 0),
    });
    await renderToday(daemon);

    const fields = await openEdit(user);
    await user.selectOptions(fields.exercise(), 'Plank');
    await replaceValue(user, fields.amount(), '1');
    await replaceValue(user, fields.time(), '09:00');
    await user.click(save());

    await waitFor(() => {
      expect(announcer()).toHaveTextContent(
        /^Saved Plank: 1 second at 09:00\.$/,
      );
    });
  });
});

describe('Edit errors from the daemon (AC 7, UI draft §3.5)', () => {
  it.each([
    {
      field: 'exercise',
      message: 'exerciseId must be a UUID',
      text: 'Error: Exercise must be a UUID.',
    },
    {
      field: 'amount',
      message: 'amount must be at most 10000',
      text: 'Error: Amount must be at most 10000.',
    },
    {
      field: 'sets',
      message: 'sets must be at most 100',
      text: 'Error: Sets must be at most 100.',
    },
    {
      field: 'time',
      message: 'at must not be in the future',
      text: 'Error: Time must not be in the future.',
    },
    {
      field: 'note',
      message: 'note must not contain control characters',
      text: 'Error: Note must not contain control characters.',
    },
  ] as const)(
    'shows invalid_request for $field at that field with its label, keeps the input and focuses it',
    async ({ field, message, text }) => {
      const user = userEvent.setup();
      const daemon = withEntries();
      daemon.api.updateEntry.mockRejectedValue(
        daemonError('invalid_request', message),
      );
      await renderToday(daemon);

      const fields = await openEdit(user);
      await replaceValue(user, fields.amount(), '25');
      await replaceValue(user, fields.note(), 'ok');
      await user.click(save());

      await waitFor(() => {
        expect(fieldError(fields[field]())).toBe(text);
      });
      expect(fields[field]()).toHaveAttribute('aria-invalid', 'true');
      expect(fields[field]()).toHaveFocus();
      expect(alertTexts(entryEditForm('10:35'))).toEqual([]);
      expect(fields.amount()).toHaveValue(25);
      expect(fields.note()).toHaveValue('ok');
    },
  );

  it.each([
    {
      code: 'unknown_exercise',
      message: 'exerciseId names no exercise',
      text: 'Error: This exercise no longer exists. Choose another one.',
    },
    {
      code: 'exercise_archived',
      message: 'The exercise is archived',
      text: 'Error: This exercise is archived. Choose another one.',
    },
  ] as const)(
    'shows $code at Exercise and keeps the input',
    async ({ code, message, text }) => {
      const user = userEvent.setup();
      const daemon = withEntries();
      daemon.api.updateEntry.mockRejectedValue(daemonError(code, message));
      await renderToday(daemon);

      const fields = await openEdit(user);
      await user.selectOptions(fields.exercise(), 'Plank');
      await replaceValue(user, fields.amount(), '60');
      await user.click(save());

      await waitFor(() => {
        expect(fieldError(fields.exercise())).toBe(text);
      });
      expect(fields.exercise()).toHaveFocus();
      expect(fields.exercise()).toHaveValue(PLANK_ID);
      expect(fields.amount()).toHaveValue(60);
    },
  );

  it.each([
    {
      case: 'invalid_request for no field',
      error: daemonError(
        'invalid_request',
        'must name at least one field to change',
      ),
      text: 'Couldn’t save the changes. must name at least one field to change.',
    },
    {
      case: 'storage_error',
      error: daemonError('storage_error', 'The data file could not be written'),
      text: 'Couldn’t save the changes. The data file could not be written.',
    },
    {
      case: 'internal_error',
      error: daemonError('internal_error', 'Something went wrong.'),
      text: 'Couldn’t save the changes. Something went wrong.',
    },
    {
      case: 'a network failure',
      error: daemonUnreachable(),
      text: 'Couldn’t save the changes. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    },
    {
      case: 'an answer that breaks the contract',
      error: answerUnreadable(),
      text: 'Couldn’t save the changes. The daemon’s answer could not be read. Reload the page; if it happens again, update DeskReps.',
    },
  ])(
    'shows $case above the form, keeps the input and focus on Save',
    async ({ error, text }) => {
      const user = userEvent.setup();
      const daemon = withEntries();
      daemon.api.updateEntry.mockRejectedValue(error);
      await renderToday(daemon);

      const fields = await openEdit(user);
      await replaceValue(user, fields.amount(), '25');
      await replaceValue(user, fields.note(), 'ok');
      await user.click(save());

      const form = entryEditForm('10:35');
      expect(await findAlertWithText(text, form)).toBeInTheDocument();
      expect(alertTexts(form)).toEqual([text]);
      expect(save()).toHaveFocus();
      expect(fields.amount()).toHaveValue(25);
      expect(fields.note()).toHaveValue('ok');
      expect(isBusy(form)).toBe(false);
    },
  );

  it('places the alert below the heading and above the fields', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    daemon.api.updateEntry.mockRejectedValue(daemonUnreachable());
    await renderToday(daemon);

    const fields = await openEdit(user);
    await replaceValue(user, fields.amount(), '25');
    await user.click(save());

    const form = entryEditForm('10:35');
    const [alert] = await within(form).findAllByRole('alert');
    const heading = within(form).getByRole('heading', { level: 4 });
    expect(
      heading.compareDocumentPosition(alert ?? heading) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      (alert ?? fields.exercise()).compareDocumentPosition(fields.exercise()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('keeps the alert above the form while fields change, until the next submit', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    daemon.api.updateEntry
      .mockRejectedValueOnce(daemonUnreachable())
      .mockReturnValueOnce(deferred<PatchEntryResponse>().promise);
    await renderToday(daemon);
    const text =
      'Couldn’t save the changes. Can’t reach the daemon. Check that DeskReps is running, then try again.';

    const fields = await openEdit(user);
    await replaceValue(user, fields.amount(), '25');
    await user.click(save());
    await findAlertWithText(text, entryEditForm('10:35'));

    await replaceValue(user, fields.amount(), '26');
    expect(alertTexts(entryEditForm('10:35'))).toEqual([text]);

    await user.click(save());
    await waitFor(() => {
      expect(daemon.api.updateEntry).toHaveBeenCalledTimes(2);
    });
    expect(alertTexts(entryEditForm('10:35'))).toEqual([]);
  });

  it('drops the alert with the form on Cancel', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    daemon.api.updateEntry.mockRejectedValue(daemonUnreachable());
    await renderToday(daemon);

    const fields = await openEdit(user);
    await replaceValue(user, fields.amount(), '25');
    await user.click(save());
    await findAlertWithText(
      'Couldn’t save the changes. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    );
    await user.click(fields.cancel());
    await openEdit(user);

    expect(alertTexts(entryEditForm('10:35'))).toEqual([]);
    expect(logFields(entryEditForm('10:35')).amount()).toHaveValue(20);
  });

  it('closes the form on not_found, announces the entry was deleted elsewhere and refetches', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);
    daemon.entries = [plankAt0958, pushUpsAt0840];

    const fields = await openEdit(user);
    await replaceValue(user, fields.amount(), '25');
    await user.click(save());

    await waitFor(() => {
      expect(announcer()).toHaveTextContent(
        /^Couldn’t save: the 10:35 entry was deleted elsewhere\.$/,
      );
    });
    expect(queryEntryEditForms()).toEqual([]);
    expect(alertTexts()).toEqual([]);
    await waitFor(() => {
      expect(entryRowTexts()).toEqual([
        '09:58 Plank: 45 seconds',
        '08:40 Push-ups: 25 reps',
      ]);
    });
  });

  it('shows a daemon message with markup as text', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    daemon.api.updateEntry.mockRejectedValue(
      daemonError('internal_error', '<b>broken</b>'),
    );
    await renderToday(daemon);

    const fields = await openEdit(user);
    await replaceValue(user, fields.amount(), '25');
    await user.click(save());

    const form = entryEditForm('10:35');
    expect(
      await findAlertWithText(
        'Couldn’t save the changes. <b>broken</b>.',
        form,
      ),
    ).toBeInTheDocument();
    expect(form.querySelector('b')).toBeNull();
  });
});

describe('An open edit form while the list changes (AC 9, UI draft §3.7)', () => {
  it('keeps what was typed through a refetch', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await replaceValue(user, fields.amount(), '30');
    daemon.entries = [
      pushUpsAt1035,
      { ...plankAt0958, amount: 60 },
      pushUpsAt0840,
    ];
    await daemon.sendChanged('entries');
    await waitFor(() => {
      expect(entryRowTexts()[1]).toBe('09:58 Plank: 60 seconds');
    });

    expect(logFields(entryEditForm('10:35')).amount()).toHaveValue(30);
  });

  it('lets untouched fields follow a refetch of its entry, and sends only the touched one', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await replaceValue(user, fields.amount(), '30');
    daemon.entries = [
      {
        ...pushUpsAt1035,
        exerciseId: PLANK_ID,
        sets: 3,
        note: 'Changed elsewhere',
      },
      plankAt0958,
      pushUpsAt0840,
    ];
    await daemon.sendChanged('entries');

    await waitFor(() => {
      expect(fields.note()).toHaveValue('Changed elsewhere');
    });
    expect(fields.exercise()).toHaveValue(PLANK_ID);
    expect(fields.sets()).toHaveValue(3);
    expect(fields.time()).toHaveValue('10:35');
    expect(fields.amount()).toHaveValue(30);

    await user.click(save());

    expect(daemon.api.updateEntry.mock.calls).toStrictEqual([
      [ENTRY_1035_ID, { amount: 30 }],
    ]);
  });

  it('keeps a touched field as typed when a refetch changes it, and sends it', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    const fields = await openEdit(user);
    await replaceValue(user, fields.note(), 'Mine');
    daemon.entries = [
      { ...pushUpsAt1035, amount: 22, note: 'Theirs' },
      plankAt0958,
      pushUpsAt0840,
    ];
    await daemon.sendChanged('entries');

    await waitFor(() => {
      expect(fields.amount()).toHaveValue(22);
    });
    expect(fields.note()).toHaveValue('Mine');

    await user.click(save());

    expect(daemon.api.updateEntry.mock.calls).toStrictEqual([
      [ENTRY_1035_ID, { note: 'Mine' }],
    ]);
  });

  it('closes when its entry leaves the list and announces it', async () => {
    const user = userEvent.setup();
    const daemon = withEntries();
    await renderToday(daemon);

    await openEdit(user);
    daemon.entries = [plankAt0958, pushUpsAt0840];
    await daemon.sendChanged('entries');

    await waitFor(() => {
      expect(queryEntryEditForms()).toEqual([]);
    });
    expect(announcer()).toHaveTextContent(
      /^The 10:35 Push-ups entry was deleted or moved elsewhere\.$/,
    );
  });

  it('closes on a new day, drops the input and announces it', async () => {
    const user = userEvent.setup();
    vi.setSystemTime(localMoment(23, 59));
    const daemon = fakeDaemon({
      entries: [entryWith({ at: isoFromLocalTime(23, 30) })],
    });
    await renderToday(daemon);

    const fields = await openEdit(user, '23:30 Push-ups', '23:30');
    await replaceValue(user, fields.amount(), '30');
    vi.setSystemTime(new Date(2026, 10, 20, 0, 1));
    await daemon.sendState(daemon.state);

    await waitFor(() => {
      expect(queryEntryEditForms()).toEqual([]);
    });
    expect(announcer()).toHaveTextContent(/^Edit closed: a new day started\.$/);
    expect(daemon.api.updateEntry).not.toHaveBeenCalled();
  });
});
