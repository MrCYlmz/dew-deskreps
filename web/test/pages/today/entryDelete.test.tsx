import { cleanup, screen, waitFor, within } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntriesResponse } from '../../../../src/api/contract';
import {
  ENTRY_1035_ID,
  deleteConfirmation,
  entryButton,
  entryRow,
  entryRowTexts,
  plankAt0958,
  pushUpsAt0840,
  pushUpsAt1035,
  queryDeleteConfirmations,
  todaysEntries,
  totalsLines,
} from '../../helpers/entries';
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
  findAlertWithText,
  isBusy,
} from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from '../../helpers/renderToday';
import { localMoment } from '../../helpers/state';

type User = ReturnType<typeof userEvent.setup>;

const plainText =
  'It leaves today’s totals; the next reminder keeps its time. This can’t be undone.';
const linkedText =
  'It leaves today’s totals. The reminder it counted for stays done, and the next reminder keeps its time. This can’t be undone.';

function confirmButton(entry: string, name: 'Delete' | 'Cancel'): HTMLElement {
  return within(deleteConfirmation(entry)).getByRole('button', { name });
}

async function confirmDelete(user: User, entry: string): Promise<void> {
  await user.click(entryButton('Delete', entry));
  await user.click(confirmButton(entry, 'Delete'));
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

describe('Delete confirmation (AC 8, UI draft §3.6)', () => {
  it('asks first, in place of the row’s buttons, with the row’s text above it', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: todaysEntries });
    await renderToday(daemon);

    await user.click(entryButton('Delete', '09:58 Plank'));

    const row = entryRow(1);
    const confirmation = deleteConfirmation('09:58 Plank');
    expect(row.contains(confirmation)).toBe(true);
    expect(within(confirmation).getByText(plainText)).toBeInTheDocument();
    expect(within(row).getAllByRole('button')).toEqual([
      confirmButton('09:58 Plank', 'Delete'),
      confirmButton('09:58 Plank', 'Cancel'),
    ]);
    expect(within(row).getByText('09:58')).toBeInTheDocument();
    expect(daemon.api.deleteEntry).not.toHaveBeenCalled();
  });

  it('tells for an entry linked to a reminder that the reminder stays done', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon({ entries: todaysEntries }));

    await user.click(entryButton('Delete', '10:35 Push-ups'));

    expect(
      within(deleteConfirmation('10:35 Push-ups')).getByText(linkedText),
    ).toBeInTheDocument();
  });

  it('closes on Cancel without sending', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: todaysEntries });
    await renderToday(daemon);

    await user.click(entryButton('Delete', '09:58 Plank'));
    await user.click(confirmButton('09:58 Plank', 'Cancel'));

    expect(queryDeleteConfirmations()).toEqual([]);
    expect(daemon.api.deleteEntry).not.toHaveBeenCalled();
  });

  it('closes on Escape without sending', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: todaysEntries });
    await renderToday(daemon);

    await user.click(entryButton('Delete', '09:58 Plank'));
    await user.keyboard('{Escape}');

    expect(queryDeleteConfirmations()).toEqual([]);
    expect(daemon.api.deleteEntry).not.toHaveBeenCalled();
  });

  it('deletes that entry on Delete', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: todaysEntries });
    await renderToday(daemon);

    await confirmDelete(user, '10:35 Push-ups');

    expect(daemon.api.deleteEntry.mock.calls).toStrictEqual([[ENTRY_1035_ID]]);
  });

  it('renders a name with markup as text in the question', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: [pushUpsAt1035] });
    daemon.exercises = daemon.exercises.map((exercise) =>
      exercise.id === pushUpsAt1035.exerciseId
        ? { ...exercise, name: '<i>Push</i>' }
        : exercise,
    );
    await renderToday(daemon);

    await user.click(entryButton('Delete', '10:35 <i>Push</i>'));

    expect(
      deleteConfirmation('10:35 <i>Push</i>').querySelector('i'),
    ).toBeNull();
  });
});

describe('Delete while it is sent (AC 8)', () => {
  it('marks the item busy and both buttons unavailable, and sends once', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: todaysEntries });
    daemon.api.deleteEntry.mockReturnValue(deferred<undefined>().promise);
    await renderToday(daemon);

    await confirmDelete(user, '09:58 Plank');
    await user.click(confirmButton('09:58 Plank', 'Delete'));

    expect(isBusy(entryRow(1))).toBe(true);
    expect(confirmButton('09:58 Plank', 'Delete')).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(confirmButton('09:58 Plank', 'Cancel')).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(daemon.api.deleteEntry).toHaveBeenCalledOnce();
  });

  it('ignores Cancel and Escape while it is sent', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: todaysEntries });
    daemon.api.deleteEntry.mockReturnValue(deferred<undefined>().promise);
    await renderToday(daemon);

    await confirmDelete(user, '09:58 Plank');
    await user.keyboard('{Escape}');
    await user.click(confirmButton('09:58 Plank', 'Cancel'));

    expect(deleteConfirmation('09:58 Plank')).toBeInTheDocument();
  });
});

describe('After a delete (AC 8, UI draft §3.6)', () => {
  it('takes the row and its amount out at once, before the refetch lands, and announces it', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: todaysEntries });
    await renderToday(daemon);
    daemon.api.getEntries.mockReturnValue(deferred<EntriesResponse>().promise);

    await confirmDelete(user, '10:35 Push-ups');

    await waitFor(() => {
      expect(entryRowTexts()).toEqual([
        '09:58 Plank: 45 seconds',
        '08:40 Push-ups: 25 reps',
      ]);
    });
    expect(totalsLines()).toEqual(['Plank 45 seconds', 'Push-ups 25 reps']);
    expect(announcer()).toHaveTextContent(
      /^Deleted the 10:35 Push-ups entry\.$/,
    );
  });

  it('refetches the list after it, with the stream closed for good', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: todaysEntries });
    await renderToday(daemon);
    await daemon.closeStream();
    daemon.changeOnWrite(() => {
      daemon.entries = [pushUpsAt0840];
    });

    await confirmDelete(user, '10:35 Push-ups');

    await waitFor(() => {
      expect(entryRowTexts()).toEqual(['08:40 Push-ups: 25 reps']);
    });
    expect(daemon.api.getEntries).toHaveBeenCalledTimes(2);
  });

  it('treats not_found as done: the row goes, the list refetches and it is announced', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: todaysEntries });
    await renderToday(daemon);
    daemon.entries = [plankAt0958, pushUpsAt0840];

    await confirmDelete(user, '10:35 Push-ups');

    await waitFor(() => {
      expect(announcer()).toHaveTextContent(
        /^The 10:35 Push-ups entry was already deleted\.$/,
      );
    });
    expect(entryRowTexts()).toEqual([
      '09:58 Plank: 45 seconds',
      '08:40 Push-ups: 25 reps',
    ]);
    expect(alertTexts()).toEqual([]);
    expect(daemon.api.getEntries).toHaveBeenCalledTimes(2);
  });

  it('shows the empty line after deleting the only entry', async () => {
    const user = userEvent.setup();
    await renderToday(fakeDaemon({ entries: [plankAt0958] }));

    await confirmDelete(user, '09:58 Plank');

    expect(
      await screen.findByText('Nothing logged today.'),
    ).toBeInTheDocument();
  });
});

describe('Delete errors (AC 8, 9)', () => {
  it.each([
    {
      case: 'storage_error',
      error: daemonError('storage_error', 'The data file could not be written'),
      text: 'Couldn’t delete it. The data file could not be written.',
    },
    {
      case: 'a network failure',
      error: daemonUnreachable(),
      text: 'Couldn’t delete it. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    },
    {
      case: 'an answer that cannot be read',
      error: answerUnreadable(),
      text: 'Couldn’t delete it. The daemon’s answer could not be read. Reload the page; if it happens again, update DeskReps.',
    },
  ])(
    'keeps the confirmation open with $case under its buttons',
    async ({ error, text }) => {
      const user = userEvent.setup();
      const daemon = fakeDaemon({ entries: todaysEntries });
      daemon.api.deleteEntry.mockRejectedValue(error);
      await renderToday(daemon);

      await confirmDelete(user, '09:58 Plank');

      const confirmation = deleteConfirmation('09:58 Plank');
      const alert = await findAlertWithText(text, confirmation);
      expect(
        confirmButton('09:58 Plank', 'Cancel').compareDocumentPosition(alert) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(confirmButton('09:58 Plank', 'Delete')).not.toHaveAttribute(
        'aria-disabled',
        'true',
      );
      expect(entryRowTexts()).toHaveLength(3);
    },
  );

  it('clears the alert when Delete is pressed again', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: todaysEntries });
    daemon.api.deleteEntry
      .mockRejectedValueOnce(daemonUnreachable())
      .mockReturnValueOnce(deferred<undefined>().promise);
    await renderToday(daemon);

    await confirmDelete(user, '09:58 Plank');
    await findAlertWithText(
      'Couldn’t delete it. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    );
    await user.click(confirmButton('09:58 Plank', 'Delete'));

    await waitFor(() => {
      expect(daemon.api.deleteEntry).toHaveBeenCalledTimes(2);
    });
    expect(alertTexts(deleteConfirmation('09:58 Plank'))).toEqual([]);
  });

  it('drops the alert when the confirmation closes', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: todaysEntries });
    daemon.api.deleteEntry.mockRejectedValue(daemonUnreachable());
    await renderToday(daemon);

    await confirmDelete(user, '09:58 Plank');
    await findAlertWithText(
      'Couldn’t delete it. Can’t reach the daemon. Check that DeskReps is running, then try again.',
    );
    await user.click(confirmButton('09:58 Plank', 'Cancel'));

    expect(alertTexts()).toEqual([]);
    await user.click(entryButton('Delete', '09:58 Plank'));
    expect(alertTexts(deleteConfirmation('09:58 Plank'))).toEqual([]);
  });

  it('closes when its entry leaves the list elsewhere and announces it', async () => {
    const user = userEvent.setup();
    const daemon = fakeDaemon({ entries: todaysEntries });
    await renderToday(daemon);

    await user.click(entryButton('Delete', '10:35 Push-ups'));
    daemon.entries = [plankAt0958, pushUpsAt0840];
    await daemon.sendChanged('entries');

    await waitFor(() => {
      expect(queryDeleteConfirmations()).toEqual([]);
    });
    expect(announcer()).toHaveTextContent(
      /^The 10:35 Push-ups entry was deleted or moved elsewhere\.$/,
    );
  });
});
