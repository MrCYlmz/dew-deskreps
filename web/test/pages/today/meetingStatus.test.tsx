import { act, cleanup, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Reminder, StateResponse } from '../../../../src/api/contract';
import { fakeDaemon } from '../../helpers/fakeApiClient';
import {
  alertWithText,
  announcer,
  byWholeText,
  cardRegion,
  pauseSection,
  sectionOf,
} from '../../helpers/queries';
import {
  installFaviconLink,
  removeFaviconLinks,
  renderToday,
} from '../../helpers/renderToday';
import {
  inMeetingSince,
  isoFromLocalTime,
  localMoment,
  reminderWith,
  stateWith,
} from '../../helpers/state';

// The meeting status line and the deferred card next to it (GH-12 AC 12,
// MR-4; UI draft §3).

const notInMeeting: StateResponse['meeting'] = {
  inMeeting: false,
  since: null,
  source: null,
};
const deferredReminder: Partial<Reminder> = {
  status: 'deferred',
  deferredBecause: 'meeting',
};
const pausedUntil1400 = { until: isoFromLocalTime(14, 0) };

function inMeetingAt1302(
  overrides: Partial<StateResponse> = {},
): StateResponse {
  return stateWith({
    nextDueAt: isoFromLocalTime(13, 35),
    meeting: inMeetingSince(isoFromLocalTime(13, 2)),
    ...overrides,
  });
}

function meetingHeading(): HTMLElement {
  return screen.getByRole('heading', { level: 2, name: 'Meeting' });
}

function meetingSection(): HTMLElement {
  return sectionOf(meetingHeading());
}

// The one line of the meeting section (UI draft §3.2: one <p>).
function meetingLine(): HTMLElement {
  const section = meetingSection();
  const lines = section.querySelectorAll('p');
  const [line] = lines;
  if (lines.length !== 1 || !line) {
    throw new Error(
      `expected one <p> in the meeting section, found ${String(lines.length)}`,
    );
  }
  return line;
}

function meetingLineText(): string {
  return meetingLine().textContent.replace(/\s+/g, ' ').trim();
}

function expectNoMeetingStatus(): void {
  expect(
    screen.queryByRole('heading', { name: 'Meeting' }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText(/In meeting/)).not.toBeInTheDocument();
}

function cardButtonNames(region: HTMLElement): string[] {
  return within(region)
    .getAllByRole('button')
    .map((element) => element.textContent.trim());
}

function precedes(first: Element, second: Element): boolean {
  return Boolean(
    first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(localMoment(13, 30));
  installFaviconLink();
});

afterEach(() => {
  cleanup();
  removeFaviconLinks();
  vi.useRealTimers();
});

describe('Meeting status line (AC 12, MR-4)', () => {
  it('shows "In meeting since 13:02 · source: mic" for a meeting that began at 13:02 today', async () => {
    await renderToday(fakeDaemon({ state: inMeetingAt1302() }));

    expect(meetingLineText()).toBe('In meeting since 13:02 · source: mic');
  });

  it('adds "yesterday" to a start on the local day before today', async () => {
    vi.setSystemTime(localMoment(0, 20));
    await renderToday(
      fakeDaemon({
        state: stateWith({
          meeting: inMeetingSince(new Date(2026, 10, 18, 23, 40).toISOString()),
        }),
      }),
    );

    expect(meetingLineText()).toBe(
      'In meeting since 23:40 yesterday · source: mic',
    );
  });

  it('adds the local day and short month to a start on an earlier local day', async () => {
    const since = new Date(2026, 10, 17, 23, 40);
    const dayAndMonth = new Intl.DateTimeFormat(undefined, {
      day: 'numeric',
      month: 'short',
    }).format(since);
    await renderToday(
      fakeDaemon({
        state: stateWith({ meeting: inMeetingSince(since.toISOString()) }),
      }),
    );

    expect(meetingLineText()).toBe(
      `In meeting since 23:40 on ${dayAndMonth} · source: mic`,
    );
  });

  it('leaves out the time when the meeting has no start', async () => {
    await renderToday(
      fakeDaemon({
        state: stateWith({
          meeting: { inMeeting: true, since: null, source: 'mic' },
        }),
      }),
    );

    expect(meetingLineText()).toBe('In meeting · source: mic');
  });

  it('leaves out the source when the meeting has none', async () => {
    await renderToday(
      fakeDaemon({
        state: stateWith({
          meeting: {
            inMeeting: true,
            since: isoFromLocalTime(13, 2),
            source: null,
          },
        }),
      }),
    );

    expect(meetingLineText()).toBe('In meeting since 13:02');
  });

  it('shows no meeting status while not in a meeting, and the next reminder as before', async () => {
    await renderToday(
      fakeDaemon({
        state: stateWith({
          nextDueAt: isoFromLocalTime(13, 35),
          meeting: notInMeeting,
        }),
      }),
    );

    expect(
      screen.getByRole('heading', { level: 2, name: 'Next reminder at 13:35' }),
    ).toBeInTheDocument();
    expectNoMeetingStatus();
  });

  it('sits after the warnings and before the card place and the pause control', async () => {
    await renderToday(
      fakeDaemon({
        state: inMeetingAt1302({
          warnings: [
            { code: 'mic_check_failed', message: 'The mic check failed' },
          ],
        }),
      }),
    );

    const warnings = sectionOf(
      screen.getByRole('heading', { level: 2, name: 'Warnings' }),
    );
    const meeting = meetingSection();
    const nextReminder = screen.getByRole('heading', {
      level: 2,
      name: 'Next reminder at 13:35',
    });
    expect(precedes(warnings, meeting)).toBe(true);
    expect(precedes(meeting, nextReminder)).toBe(true);
    expect(precedes(meeting, pauseSection())).toBe(true);
  });

  it('shows the line above the pause status while paused in a meeting with no open reminder', async () => {
    await renderToday(
      fakeDaemon({
        state: inMeetingAt1302({ nextDueAt: null, pause: pausedUntil1400 }),
      }),
    );

    expect(meetingLineText()).toBe('In meeting since 13:02 · source: mic');
    expect(
      within(pauseSection()).getByText(byWholeText('Paused until 14:00')),
    ).toBeInTheDocument();
    expect(precedes(meetingSection(), pauseSection())).toBe(true);
  });

  it('keeps the line unchanged while the mic check fails, with the warning above it (A42)', async () => {
    const message =
      'The microphone check failed; meeting detection keeps its last result until a check succeeds. The daemon log names the reason';
    await renderToday(
      fakeDaemon({
        state: inMeetingAt1302({
          warnings: [{ code: 'mic_check_failed', message }],
        }),
      }),
    );

    expect(
      screen.getByText(byWholeText(`Warning: ${message}`)),
    ).toBeInTheDocument();
    expect(meetingLineText()).toBe('In meeting since 13:02 · source: mic');
  });
});

describe('Meeting status live updates (AC 12, AC 5)', () => {
  it('appears with the state event that starts the meeting and goes with the one that ends it', async () => {
    const daemon = fakeDaemon({
      state: stateWith({ nextDueAt: isoFromLocalTime(13, 35) }),
    });
    await renderToday(daemon);
    expectNoMeetingStatus();

    await daemon.sendState(inMeetingAt1302());
    expect(meetingLineText()).toBe('In meeting since 13:02 · source: mic');

    await daemon.sendState(
      stateWith({ nextDueAt: isoFromLocalTime(13, 35), meeting: notInMeeting }),
    );
    expectNoMeetingStatus();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Next reminder at 13:35' }),
    ).toBeInTheDocument();
  });

  it('shows the new start when a state event changes it', async () => {
    const daemon = fakeDaemon({ state: inMeetingAt1302() });
    await renderToday(daemon);

    await daemon.sendState(
      inMeetingAt1302({ meeting: inMeetingSince(isoFromLocalTime(13, 20)) }),
    );

    expect(meetingLineText()).toBe('In meeting since 13:20 · source: mic');
  });

  // The daemon sends a `state` event on every connect (SPEC §7).
  it('follows the state event sent after the stream reconnects', async () => {
    const daemon = fakeDaemon({
      state: stateWith({ nextDueAt: isoFromLocalTime(13, 35) }),
    });
    await renderToday(daemon);

    await daemon.reconnectStream();
    await daemon.sendState(inMeetingAt1302());

    expect(meetingLineText()).toBe('In meeting since 13:02 · source: mic');
  });

  it('keeps the last line received under the alert when live updates stop', async () => {
    const daemon = fakeDaemon({ state: inMeetingAt1302() });
    await renderToday(daemon);

    await daemon.closeStream();

    const alert = alertWithText(
      'Live updates stopped. Close other DeskReps tabs, then reload this page.',
    );
    expect(meetingLineText()).toBe('In meeting since 13:02 · source: mic');
    expect(precedes(alert, meetingSection())).toBe(true);
  });
});

describe('Meeting status for screen readers (AC 12; UI draft §3.6, §3.7)', () => {
  it('opens its own section with a visually hidden level-2 heading "Meeting"', async () => {
    await renderToday(fakeDaemon({ state: inMeetingAt1302() }));

    expect(meetingHeading()).toHaveClass('visually-hidden');
    expect(
      within(meetingSection()).getByText(
        byWholeText('In meeting since 13:02 · source: mic'),
      ),
    ).toBe(meetingLine());
  });

  it('holds nothing focusable', async () => {
    await renderToday(fakeDaemon({ state: inMeetingAt1302() }));

    expect(
      meetingSection().querySelectorAll(
        '[tabindex], a, button, input, select, textarea',
      ),
    ).toHaveLength(0);
  });

  it('is no live region and announces nothing when a meeting starts or ends', async () => {
    const daemon = fakeDaemon({
      state: stateWith({ nextDueAt: isoFromLocalTime(13, 35) }),
    });
    await renderToday(daemon);

    await daemon.sendState(inMeetingAt1302());
    const section = meetingSection();
    expect(
      section.closest(
        '[aria-live], [role="status"], [role="alert"], [role="log"]',
      ),
    ).toBeNull();
    expect(
      section.querySelectorAll(
        '[aria-live], [role="status"], [role="alert"], [role="log"]',
      ),
    ).toHaveLength(0);
    expect(announcer()).toHaveTextContent(/^$/);

    await daemon.sendState(
      stateWith({ nextDueAt: isoFromLocalTime(13, 35), meeting: notInMeeting }),
    );
    expect(announcer()).toHaveTextContent(/^$/);
  });

  it('leaves focus where it is when the line appears', async () => {
    const daemon = fakeDaemon({
      state: stateWith({ nextDueAt: isoFromLocalTime(13, 35) }),
    });
    await renderToday(daemon);
    const [pauseButton] = within(pauseSection()).getAllByRole('button');
    if (!pauseButton) throw new Error('the pause control has no button');
    await act(() => {
      pauseButton.focus();
    });

    await daemon.sendState(inMeetingAt1302());

    expect(meetingLineText()).toBe('In meeting since 13:02 · source: mic');
    expect(pauseButton).toHaveFocus();
  });
});

describe('Deferred card heading next to the meeting (AC 12, MR-2, FR-4; UI draft §3.4)', () => {
  it('reads "Waiting for your meeting to end" while in the meeting', async () => {
    await renderToday(
      fakeDaemon({
        state: inMeetingAt1302({
          openReminder: reminderWith(deferredReminder),
          nextDueAt: null,
        }),
      }),
    );

    const card = cardRegion('Waiting for your meeting to end');
    expect(within(card).getByText('Push-ups: 15 reps')).toBeInTheDocument();
    expect(cardButtonNames(card)).toEqual(['Done', 'Skip', 'Log other…']);
    expect(meetingLineText()).toBe('In meeting since 13:02 · source: mic');
  });

  it('reads "Waiting for your meeting to end" while paused in the meeting', async () => {
    await renderToday(
      fakeDaemon({
        state: inMeetingAt1302({
          openReminder: reminderWith(deferredReminder),
          nextDueAt: null,
          pause: pausedUntil1400,
        }),
      }),
    );

    expect(
      cardButtonNames(cardRegion('Waiting for your meeting to end')),
    ).toEqual(['Done', 'Skip', 'Log other…']);
  });

  it('reads "Back shortly: your meeting ended" once the meeting has ended and nothing is paused', async () => {
    await renderToday(
      fakeDaemon({
        state: stateWith({
          openReminder: reminderWith(deferredReminder),
          nextDueAt: null,
          meeting: notInMeeting,
        }),
      }),
    );

    const card = cardRegion('Back shortly: your meeting ended');
    expect(within(card).getByText('Push-ups: 15 reps')).toBeInTheDocument();
    expect(cardButtonNames(card)).toEqual(['Done', 'Skip', 'Log other…']);
    expectNoMeetingStatus();
  });

  it('reads "Back after the pause: your meeting ended" once the meeting has ended while paused', async () => {
    await renderToday(
      fakeDaemon({
        state: stateWith({
          openReminder: reminderWith(deferredReminder),
          nextDueAt: null,
          meeting: notInMeeting,
          pause: pausedUntil1400,
        }),
      }),
    );

    const card = cardRegion('Back after the pause: your meeting ended');
    expect(cardButtonNames(card)).toEqual(['Done', 'Skip', 'Log other…']);
    expectNoMeetingStatus();
  });

  it('keeps "Waiting for your meeting to end" for a deferred reminder without deferredBecause', async () => {
    await renderToday(
      fakeDaemon({
        state: stateWith({
          openReminder: reminderWith({ status: 'deferred' }),
          nextDueAt: null,
          meeting: notInMeeting,
        }),
      }),
    );

    expect(
      cardButtonNames(cardRegion('Waiting for your meeting to end')),
    ).toEqual(['Done', 'Skip', 'Log other…']);
  });

  it('switches to "Back shortly: your meeting ended" with the state event that ends the meeting, keeping focus on Done', async () => {
    const daemon = fakeDaemon({
      state: inMeetingAt1302({
        openReminder: reminderWith(deferredReminder),
        nextDueAt: null,
      }),
    });
    await renderToday(daemon);
    const done = within(
      cardRegion('Waiting for your meeting to end'),
    ).getByRole('button', { name: 'Done' });
    await act(() => {
      done.focus();
    });

    await daemon.sendState(
      stateWith({
        openReminder: reminderWith(deferredReminder),
        nextDueAt: null,
        meeting: notInMeeting,
      }),
    );

    const card = cardRegion('Back shortly: your meeting ended');
    expectNoMeetingStatus();
    expect(within(card).getByRole('button', { name: 'Done' })).toHaveFocus();
  });

  it('switches to "Back after the pause: your meeting ended" when the meeting ends while paused', async () => {
    const daemon = fakeDaemon({
      state: inMeetingAt1302({
        openReminder: reminderWith(deferredReminder),
        nextDueAt: null,
        pause: pausedUntil1400,
      }),
    });
    await renderToday(daemon);

    await daemon.sendState(
      stateWith({
        openReminder: reminderWith(deferredReminder),
        nextDueAt: null,
        meeting: notInMeeting,
        pause: pausedUntil1400,
      }),
    );

    expect(
      cardButtonNames(cardRegion('Back after the pause: your meeting ended')),
    ).toEqual(['Done', 'Skip', 'Log other…']);
  });

  it('turns a pending card deferred, without Snooze, in the same state event that shows the meeting (MR-6)', async () => {
    const daemon = fakeDaemon({
      state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
    });
    await renderToday(daemon);
    await act(() => {
      within(cardRegion('Time to move'))
        .getByRole('button', { name: 'Skip' })
        .focus();
    });

    await daemon.sendState(
      inMeetingAt1302({
        openReminder: reminderWith(deferredReminder),
        nextDueAt: null,
      }),
    );

    const card = cardRegion('Waiting for your meeting to end');
    expect(cardButtonNames(card)).toEqual(['Done', 'Skip', 'Log other…']);
    expect(meetingLineText()).toBe('In meeting since 13:02 · source: mic');
    expect(
      within(card).getByRole('heading', {
        level: 2,
        name: 'Waiting for your meeting to end',
      }),
    ).toHaveFocus();
  });

  it('drops "(!)" from the tab title when a meeting start defers the pending card (MR-6)', async () => {
    const daemon = fakeDaemon({
      state: stateWith({ openReminder: reminderWith({}), nextDueAt: null }),
    });
    await renderToday(daemon);
    await waitFor(() => {
      expect(document.title).toBe('(!) DeskReps');
    });

    await daemon.sendState(
      inMeetingAt1302({
        openReminder: reminderWith(deferredReminder),
        nextDueAt: null,
      }),
    );

    expect(document.title).toBe('DeskReps');
  });

  it('keeps a snoozed card as it is when a meeting starts (MR-7)', async () => {
    const snoozedUntil1340: Partial<Reminder> = {
      status: 'snoozed',
      snoozedUntil: isoFromLocalTime(13, 40),
      snoozeCount: 1,
    };
    const daemon = fakeDaemon({
      state: stateWith({
        openReminder: reminderWith(snoozedUntil1340),
        nextDueAt: null,
      }),
    });
    await renderToday(daemon);

    await daemon.sendState(
      inMeetingAt1302({
        openReminder: reminderWith(snoozedUntil1340),
        nextDueAt: null,
      }),
    );

    const card = cardRegion('Snoozed until 13:40');
    expect(within(card).getByText('Push-ups: 15 reps')).toBeInTheDocument();
    expect(cardButtonNames(card)).toEqual(['Done', 'Skip', 'Log other…']);
    expect(meetingLineText()).toBe('In meeting since 13:02 · source: mic');
  });

  it('keeps a pending card as "Time to move" while paused in a meeting (FR-4)', async () => {
    await renderToday(
      fakeDaemon({
        state: inMeetingAt1302({
          openReminder: reminderWith({}),
          nextDueAt: null,
          pause: pausedUntil1400,
        }),
      }),
    );

    expect(cardButtonNames(cardRegion('Time to move'))).toEqual([
      'Done',
      'Snooze 10 min',
      'Skip',
      'Log other…',
    ]);
    expect(meetingLineText()).toBe('In meeting since 13:02 · source: mic');
  });
});
