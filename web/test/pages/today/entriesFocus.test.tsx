import { cleanup, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deleteConfirmation,
  entriesHeading,
  entryButton,
  entryEditForm,
  entryWith,
  plankAt0958,
  pushUpsAt0840,
  pushUpsAt1035,
  todaysEntries,
} from '../../helpers/entries';
import {
  daemonError,
  daemonUnreachable,
  fakeDaemon,
} from '../../helpers/fakeApiClient';
import { logFields } from '../../helpers/logForm';
import { findAlertWithText } from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from '../../helpers/renderToday';
import { isoFromLocalTime, localMoment } from '../../helpers/state';

type User = ReturnType<typeof userEvent.setup>;

async function replaceValue(
  user: User,
  field: HTMLElement,
  value: string,
): Promise<void> {
  await user.clear(field);
  if (value !== '') await user.type(field, value);
}

async function openEdit(user: User, entry: string, time: string) {
  await user.click(entryButton('Edit', entry));
  return logFields(entryEditForm(time));
}

async function confirmDelete(user: User, entry: string): Promise<void> {
  await user.click(entryButton('Delete', entry));
  await user.click(
    within(deleteConfirmation(entry)).getByRole('button', { name: 'Delete' }),
  );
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

describe('Focus in the entry edit form (AC 9, UI draft §5)', () => {
  it('moves focus to Exercise when the form opens', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon({ entries: todaysEntries }));

    const fields = await openEdit(user, '10:35 Push-ups', '10:35');

    expect(fields.exercise()).toHaveFocus();
  });

  it('puts focus back on the row’s Edit after Cancel', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon({ entries: todaysEntries }));

    const fields = await openEdit(user, '09:58 Plank', '09:58');
    await user.click(fields.cancel());

    expect(entryButton('Edit', '09:58 Plank')).toHaveFocus();
  });

  it('puts focus back on the row’s Edit after Escape', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon({ entries: todaysEntries }));

    await openEdit(user, '09:58 Plank', '09:58');
    await user.keyboard('{Escape}');

    expect(entryButton('Edit', '09:58 Plank')).toHaveFocus();
  });

  it('moves focus to the row’s Edit after a save, also when the row moved', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon({ entries: todaysEntries }));

    const fields = await openEdit(user, '10:35 Push-ups', '10:35');
    await replaceValue(user, fields.time(), '09:00');
    await user.click(fields.submit('Save'));

    await waitFor(() => {
      expect(entryButton('Edit', '09:00 Push-ups')).toHaveFocus();
    });
  });

  it('moves focus to the row’s Edit when there is nothing to save', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon({ entries: todaysEntries }));

    const fields = await openEdit(user, '09:58 Plank', '09:58');
    await user.click(fields.submit('Save'));

    expect(entryButton('Edit', '09:58 Plank')).toHaveFocus();
  });

  it('closes a form with an error on Escape and puts focus on the row’s Edit', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: todaysEntries });
    daemon.api.updateEntry.mockRejectedValue(daemonUnreachable());
    await renderToday(daemon);

    const fields = await openEdit(user, '09:58 Plank', '09:58');
    await replaceValue(user, fields.amount(), '50');
    await user.click(fields.submit('Save'));
    await findAlertWithText(
      'Couldn’t save the changes. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    );
    await user.keyboard('{Escape}');

    expect(entryButton('Edit', '09:58 Plank')).toHaveFocus();
  });

  it('moves focus as after a delete when the save answers not_found', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: todaysEntries });
    daemon.api.updateEntry.mockRejectedValue(
      daemonError('not_found', 'No such entry'),
    );
    await renderToday(daemon);

    const fields = await openEdit(user, '09:58 Plank', '09:58');
    await replaceValue(user, fields.amount(), '50');
    daemon.entries = [pushUpsAt1035, pushUpsAt0840];
    await user.click(fields.submit('Save'));

    await waitFor(() => {
      expect(entryButton('Edit', '08:40 Push-ups')).toHaveFocus();
    });
  });
});

describe('Focus around Delete (AC 9, UI draft §5)', () => {
  it('moves focus to the confirmation’s Cancel when it opens', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon({ entries: todaysEntries }));

    await user.click(entryButton('Delete', '09:58 Plank'));

    expect(
      within(deleteConfirmation('09:58 Plank')).getByRole('button', {
        name: 'Cancel',
      }),
    ).toHaveFocus();
  });

  it('puts focus back on the row’s Delete after Cancel', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon({ entries: todaysEntries }));

    await user.click(entryButton('Delete', '09:58 Plank'));
    await user.click(
      within(deleteConfirmation('09:58 Plank')).getByRole('button', {
        name: 'Cancel',
      }),
    );

    expect(entryButton('Delete', '09:58 Plank')).toHaveFocus();
  });

  it('puts focus back on the row’s Delete after Escape', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon({ entries: todaysEntries }));

    await user.click(entryButton('Delete', '09:58 Plank'));
    await user.keyboard('{Escape}');

    expect(entryButton('Delete', '09:58 Plank')).toHaveFocus();
  });

  it('moves focus to the next row’s Edit after a delete', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon({ entries: todaysEntries }));

    await confirmDelete(user, '09:58 Plank');

    await waitFor(() => {
      expect(entryButton('Edit', '08:40 Push-ups')).toHaveFocus();
    });
  });

  it('moves focus to the previous row’s Edit after deleting the last row', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon({ entries: todaysEntries }));

    await confirmDelete(user, '08:40 Push-ups');

    await waitFor(() => {
      expect(entryButton('Edit', '09:58 Plank')).toHaveFocus();
    });
  });

  it('moves focus to the Today’s entries heading after deleting the only row', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon({ entries: [plankAt0958] }));

    await confirmDelete(user, '09:58 Plank');

    await waitFor(() => {
      expect(entriesHeading()).toHaveFocus();
    });
  });

  it('moves focus as after a delete when it answers not_found', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: todaysEntries });
    await renderToday(daemon);
    daemon.entries = [pushUpsAt1035, pushUpsAt0840];

    await confirmDelete(user, '09:58 Plank');

    await waitFor(() => {
      expect(entryButton('Edit', '08:40 Push-ups')).toHaveFocus();
    });
  });

  it('keeps focus on the confirmation’s Delete when it fails', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: todaysEntries });
    daemon.api.deleteEntry.mockRejectedValue(daemonUnreachable());
    await renderToday(daemon);

    await confirmDelete(user, '09:58 Plank');
    await findAlertWithText(
      'Couldn’t delete it. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    );

    expect(
      within(deleteConfirmation('09:58 Plank')).getByRole('button', {
        name: 'Delete',
      }),
    ).toHaveFocus();
  });

  it('closes a failed confirmation on Escape and puts focus on the row’s Delete', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: todaysEntries });
    daemon.api.deleteEntry.mockRejectedValue(daemonUnreachable());
    await renderToday(daemon);

    await confirmDelete(user, '09:58 Plank');
    await findAlertWithText(
      'Couldn’t delete it. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    );
    await user.keyboard('{Escape}');

    expect(entryButton('Delete', '09:58 Plank')).toHaveFocus();
  });
});

describe('Focus when an entry changes elsewhere (AC 9, UI draft §3.7, §5)', () => {
  it('moves focus as after a delete when the open form’s entry leaves the list', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: todaysEntries });
    await renderToday(daemon);

    await openEdit(user, '09:58 Plank', '09:58');
    daemon.entries = [pushUpsAt1035, pushUpsAt0840];
    await daemon.sendChanged('entries');

    await waitFor(() => {
      expect(entryButton('Edit', '08:40 Push-ups')).toHaveFocus();
    });
  });

  it('leaves focus where it is when the entry of a form it is not in leaves the list', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: todaysEntries });
    await renderToday(daemon);

    await openEdit(user, '09:58 Plank', '09:58');
    entryButton('Delete', '10:35 Push-ups').focus();
    daemon.entries = [pushUpsAt1035, pushUpsAt0840];
    await daemon.sendChanged('entries');
    await waitFor(() => {
      expect(() => entryEditForm('09:58')).toThrow();
    });

    expect(entryButton('Delete', '10:35 Push-ups')).toHaveFocus();
  });

  it('moves focus to the heading on a new day when the row with focus is gone', async () => {
    const user = userEvent.setup();
    vi.setSystemTime(localMoment(23, 59));
    const daemon = fakeDaemon({
      entries: [entryWith({ at: isoFromLocalTime(23, 30) })],
    });
    await renderToday(daemon);

    await openEdit(user, '23:30 Push-ups', '23:30');
    vi.setSystemTime(new Date(2026, 10, 20, 0, 1));
    await daemon.sendState(daemon.state);

    await waitFor(() => {
      expect(entriesHeading()).toHaveFocus();
    });
  });
});
