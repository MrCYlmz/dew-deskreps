import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntriesResponse } from '../../../../src/api/contract';
import { App } from '../../../src/App';
import {
  ENTRY_0815_ID,
  dayQuery,
  entriesHeading,
  entriesSection,
  entryButton,
  entryRow,
  entryRowTexts,
  entryRows,
  entryWith,
  oldPushUps,
  oldPushUpsAt0815,
  plankAt0958,
  pushUpsAt0840,
  pushUpsAt1035,
  todaysEntries,
  totalsLines,
} from '../../helpers/entries';
import {
  answerUnreadable,
  daemonUnreachable,
  deferred,
  fakeDaemon,
} from '../../helpers/fakeApiClient';
import { findAlertWithText, missedSection } from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from '../../helpers/renderToday';
import {
  DELETED_EXERCISE_ID,
  PLANK_ID,
  TODAY,
  exerciseWith,
  isoFromLocalTime,
  localMoment,
  plank,
  pushUps,
  reminderWith,
  stateWith,
} from '../../helpers/state';

const unreachableOnLoad =
  'Can’t reach the daemon. Check that DeskReps is running, then reload the page.';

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

describe('Today’s entries section (AC 5, UI draft §3.1, §3.3)', () => {
  it('sits last on the Today view, after Missed today', async () => {
    await renderToday(fakeDaemon({ entries: todaysEntries }));

    const sections = Array.from(document.querySelectorAll('main section'));
    expect(sections.at(-1)).toBe(entriesSection());
    expect(
      missedSection().compareDocumentPosition(entriesSection()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('is labelled by its h2, which is a focus target', async () => {
    await renderToday(fakeDaemon({ entries: todaysEntries }));

    expect(
      screen.getByRole('region', { name: 'Today’s entries' }),
    ).toBeInTheDocument();
    expect(entriesHeading()).toHaveAttribute('tabindex', '-1');
  });

  it('shows the empty line, and no totals or entries headings, when nothing was logged today', async () => {
    await renderToday(fakeDaemon({ entries: [] }));

    expect(
      within(entriesSection()).getByText('Nothing logged today.'),
    ).toBeInTheDocument();
    expect(within(entriesSection()).queryAllByRole('heading')).toEqual([
      entriesHeading(),
    ]);
    expect(within(entriesSection()).queryAllByRole('listitem')).toEqual([]);
  });

  it.each([
    {
      case: 'a pending reminder',
      state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
    },
    {
      case: 'paused',
      state: stateWith({
        nextDueAt: null,
        pause: { until: isoFromLocalTime(12, 30) },
      }),
    },
    { case: 'no reminder', state: stateWith({}) },
  ])('shows the section with $case', async ({ state }) => {
    await renderToday(fakeDaemon({ state, entries: todaysEntries }));

    expect(entryRows()).toHaveLength(3);
  });
});

describe('Today’s entry rows (AC 5, UI draft §3.4)', () => {
  it('lists today’s entries newest first with local time, name, amount and unit, sets and note', async () => {
    await renderToday(
      fakeDaemon({ entries: [pushUpsAt0840, pushUpsAt1035, plankAt0958] }),
    );

    expect(entryRowTexts()).toEqual([
      '10:35 Push-ups: 20 reps · 2 sets Slow tempo, full range',
      '09:58 Plank: 45 seconds',
      '08:40 Push-ups: 25 reps',
    ]);
  });

  it('shows the note on its own line under the entry', async () => {
    await renderToday(fakeDaemon({ entries: [pushUpsAt1035] }));

    expect(
      within(entryRow(0)).getByText('Slow tempo, full range'),
    ).toBeInTheDocument();
  });

  it('writes one rep, one second and one set in the singular', async () => {
    await renderToday(
      fakeDaemon({
        entries: [
          entryWith({ amount: 1, sets: 1 }),
          entryWith({
            id: plankAt0958.id,
            exerciseId: PLANK_ID,
            amount: 1,
            at: isoFromLocalTime(9, 58),
          }),
        ],
      }),
    );

    expect(entryRowTexts()).toEqual([
      '10:35 Push-ups: 1 rep · 1 set',
      '09:58 Plank: 1 second',
    ]);
  });

  it('leaves an empty note out', async () => {
    await renderToday(fakeDaemon({ entries: [entryWith({ note: '' })] }));

    expect(entryRowTexts()).toEqual(['10:35 Push-ups: 20 reps']);
  });

  it('names an archived exercise’s entry as stored', async () => {
    await renderToday(
      fakeDaemon({
        exercises: [pushUps, plank, oldPushUps],
        entries: [oldPushUpsAt0815],
      }),
    );

    expect(entryRowTexts()).toEqual(['08:15 Old push-ups: 10 reps']);
  });

  it('shows an entry whose exercise is not in the loaded list as Unknown exercise, without a unit', async () => {
    await renderToday(
      fakeDaemon({
        entries: [entryWith({ exerciseId: DELETED_EXERCISE_ID })],
      }),
    );

    expect(entryRowTexts()).toEqual(['10:35 Unknown exercise: 20']);
    expect(totalsLines()).toEqual(['Unknown exercise 20']);
  });

  it('gives each row Edit and Delete, named with the entry’s time and exercise', async () => {
    await renderToday(fakeDaemon({ entries: [pushUpsAt1035] }));

    const row = entryRow(0);
    expect(within(row).getAllByRole('button')).toEqual([
      entryButton('Edit', '10:35 Push-ups'),
      entryButton('Delete', '10:35 Push-ups'),
    ]);
    expect(entryButton('Edit', '10:35 Push-ups')).toHaveTextContent(/^Edit$/);
    expect(entryButton('Delete', '10:35 Push-ups')).toHaveTextContent(
      /^Delete$/,
    );
  });

  it('looks the same for an entry linked to a reminder', async () => {
    await renderToday(
      fakeDaemon({
        entries: [
          pushUpsAt1035,
          { ...pushUpsAt1035, id: ENTRY_0815_ID, reminderId: undefined },
        ],
      }),
    );

    const [linked, unlinked] = entryRowTexts();
    expect(linked).toBe(unlinked);
  });

  it('renders exercise names and notes with markup as text', async () => {
    await renderToday(
      fakeDaemon({
        exercises: [exerciseWith({ name: '<b>Push</b>' })],
        entries: [entryWith({ note: '<img src=x onerror=alert(1)>' })],
      }),
    );

    expect(entryRowTexts()).toEqual([
      '10:35 <b>Push</b>: 20 reps <img src=x onerror=alert(1)>',
    ]);
    expect(entriesSection().querySelector('b, img')).toBeNull();
    expect(entryButton('Edit', '10:35 <b>Push</b>')).toBeInTheDocument();
  });
});

describe('Totals per exercise (AC 6, UI draft §3.3)', () => {
  it('sums today’s amounts per exercise with the unit, by name', async () => {
    await renderToday(fakeDaemon({ entries: todaysEntries }));

    expect(totalsLines()).toEqual(['Plank 45 seconds', 'Push-ups 45 reps']);
  });

  it('does not multiply by sets', async () => {
    await renderToday(
      fakeDaemon({ entries: [entryWith({ amount: 20, sets: 3 })] }),
    );

    expect(totalsLines()).toEqual(['Push-ups 20 reps']);
  });

  it('orders by name ignoring case', async () => {
    await renderToday(
      fakeDaemon({
        exercises: [pushUps, exerciseWith({ ...plank, name: 'abs plank' })],
        entries: todaysEntries,
      }),
    );

    expect(totalsLines()).toEqual(['abs plank 45 seconds', 'Push-ups 45 reps']);
  });

  it('counts and names archived exercises like the others', async () => {
    await renderToday(
      fakeDaemon({
        exercises: [pushUps, plank, oldPushUps],
        entries: [...todaysEntries, oldPushUpsAt0815],
      }),
    );

    expect(totalsLines()).toEqual([
      'Old push-ups 10 reps',
      'Plank 45 seconds',
      'Push-ups 45 reps',
    ]);
  });

  it('writes one rep and one second in the singular', async () => {
    await renderToday(
      fakeDaemon({
        entries: [entryWith({ amount: 1 }), { ...plankAt0958, amount: 1 }],
      }),
    );

    expect(totalsLines()).toEqual(['Plank 1 second', 'Push-ups 1 rep']);
  });

  it('puts the totals before the entries', async () => {
    await renderToday(fakeDaemon({ entries: todaysEntries }));

    const totals = within(entriesSection()).getByRole('heading', {
      level: 3,
      name: 'Totals',
    });
    const entries = within(entriesSection()).getByRole('heading', {
      level: 3,
      name: 'Entries',
    });
    expect(
      totals.compareDocumentPosition(entries) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe('Loading today’s entries (AC 5, UI draft §3.2)', () => {
  it('asks for today’s entries with limit 500 from offset 0', async () => {
    const daemon = fakeDaemon({ entries: todaysEntries });

    await renderToday(daemon);

    expect(daemon.api.getEntries).toHaveBeenCalledOnce();
    expect(daemon.api.getEntries).toHaveBeenCalledWith(dayQuery(TODAY));
  });

  it.each([
    { moment: 'just after local midnight', at: localMoment(0, 30) },
    { moment: 'just before local midnight', at: localMoment(23, 30) },
  ])('asks for the browser’s local date $moment', async ({ at }) => {
    vi.setSystemTime(at);
    const daemon = fakeDaemon();

    await renderToday(daemon);

    expect(daemon.api.getEntries).toHaveBeenCalledWith(dayQuery(TODAY));
  });

  it('fetches the next pages with the count loaded so far as offset while the total is larger', async () => {
    const daemon = fakeDaemon();
    daemon.api.getEntries
      .mockResolvedValueOnce({ entries: [pushUpsAt1035], total: 3 })
      .mockResolvedValueOnce({ entries: [plankAt0958], total: 3 })
      .mockResolvedValueOnce({ entries: [pushUpsAt0840], total: 3 });

    await renderToday(daemon);

    expect(daemon.api.getEntries.mock.calls).toEqual([
      [dayQuery(TODAY, 0)],
      [dayQuery(TODAY, 1)],
      [dayQuery(TODAY, 2)],
    ]);
    expect(entryRowTexts()).toEqual([
      '10:35 Push-ups: 20 reps · 2 sets Slow tempo, full range',
      '09:58 Plank: 45 seconds',
      '08:40 Push-ups: 25 reps',
    ]);
    expect(totalsLines()).toEqual(['Plank 45 seconds', 'Push-ups 45 reps']);
  });

  it('shows Loading… until every page of today’s entries is in', async () => {
    const daemon = fakeDaemon();
    const secondPage = deferred<EntriesResponse>();
    daemon.api.getEntries
      .mockResolvedValueOnce({ entries: [pushUpsAt1035], total: 2 })
      .mockReturnValueOnce(secondPage.promise);

    render(<App api={daemon.api} />);
    await waitFor(() => {
      expect(daemon.api.getEntries).toHaveBeenCalledTimes(2);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText('Loading…')).toBeInTheDocument();
    expect(screen.queryByText(/Session started at/)).not.toBeInTheDocument();

    await act(() => {
      secondPage.resolve({ entries: [plankAt0958], total: 2 });
    });

    expect(
      await screen.findByText('Session started at 08:12'),
    ).toBeInTheDocument();
    expect(entryRows()).toHaveLength(2);
  });

  it.each([
    { case: 'cannot reach the daemon', error: daemonUnreachable() },
    {
      case: 'gets an answer that breaks the contract',
      error: answerUnreadable(),
    },
  ])(
    'shows the unreachable message when the first page $case',
    async ({ error }) => {
      const daemon = fakeDaemon({ entries: todaysEntries });
      daemon.api.getEntries.mockRejectedValue(error);

      render(<App api={daemon.api} />);

      expect(await findAlertWithText(unreachableOnLoad)).toBeInTheDocument();
      expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
      expect(screen.queryByText(/Session started at/)).not.toBeInTheDocument();
    },
  );

  it('shows the unreachable message when a later page fails on load', async () => {
    const daemon = fakeDaemon();
    daemon.api.getEntries
      .mockResolvedValueOnce({ entries: [pushUpsAt1035], total: 2 })
      .mockRejectedValueOnce(answerUnreadable());

    render(<App api={daemon.api} />);

    expect(await findAlertWithText(unreachableOnLoad)).toBeInTheDocument();
    expect(screen.queryByText(/Session started at/)).not.toBeInTheDocument();
  });
});
