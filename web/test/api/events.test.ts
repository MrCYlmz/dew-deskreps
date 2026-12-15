import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiClient, type EventHandlers } from '../../src/api/client';
import { FakeEventSource } from '../helpers/fakeEventSource';
import { OPEN_REMINDER_ID, reminderWith, stateWith } from '../helpers/state';

function handlers() {
  return {
    onState: vi.fn<EventHandlers['onState']>(),
    onChanged: vi.fn<EventHandlers['onChanged']>(),
    onClosed: vi.fn<EventHandlers['onClosed']>(),
    onReconnected: vi.fn<EventHandlers['onReconnected']>(),
    onOpenLogForm: vi.fn<EventHandlers['onOpenLogForm']>(),
    onShowNotification: vi.fn<EventHandlers['onShowNotification']>(),
    onCloseNotification: vi.fn<EventHandlers['onCloseNotification']>(),
  };
}

function theStream(): FakeEventSource {
  expect(FakeEventSource.opened).toHaveLength(1);
  const [stream] = FakeEventSource.opened;
  if (!stream) throw new Error('no EventSource was opened');
  return stream;
}

const state = stateWith({ openReminder: reminderWith({}), nextDueAt: null });

beforeEach(() => {
  FakeEventSource.opened = [];
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createApiClient().subscribe', () => {
  it('opens one EventSource on /api/events', () => {
    createApiClient().subscribe(handlers());

    expect(theStream().url).toBe('/api/events');
  });

  it('opens the stream without notifications=on for a tab that cannot show notifications (GH-55 AC 2)', () => {
    createApiClient().subscribe(handlers(), { notifications: false });

    expect(theStream().url).toBe('/api/events');
  });

  it('opens the stream with notifications=on for a tab that can show notifications (GH-55 AC 2)', () => {
    createApiClient().subscribe(handlers(), { notifications: true });

    expect(theStream().url).toBe('/api/events?notifications=on');
  });

  it('hands a state event to onState, parsed with its schema', () => {
    const subscriber = handlers();
    createApiClient().subscribe(subscriber);
    const stream = theStream();
    stream.open();

    stream.emitJson('state', state);

    expect(subscriber.onState).toHaveBeenCalledOnce();
    expect(subscriber.onState).toHaveBeenCalledWith(state);
  });

  it('drops a state event that breaks the contract', () => {
    const subscriber = handlers();
    createApiClient().subscribe(subscriber);
    const stream = theStream();
    stream.open();

    stream.emitJson('state', { ...state, warnings: undefined });
    stream.emitJson('state', {
      ...state,
      openReminder: { ...reminderWith({}), status: 'asleep' },
    });
    stream.emit('state', 'not json');

    expect(subscriber.onState).not.toHaveBeenCalled();
  });

  it.each(['exercises', 'entries', 'reminders', 'config'] as const)(
    'hands a changed event for %s to onChanged',
    (kind) => {
      const subscriber = handlers();
      createApiClient().subscribe(subscriber);
      const stream = theStream();
      stream.open();

      stream.emitJson('changed', { kind });

      expect(subscriber.onChanged).toHaveBeenCalledOnce();
      expect(subscriber.onChanged).toHaveBeenCalledWith(kind);
    },
  );

  it('drops a changed event that breaks the contract', () => {
    const subscriber = handlers();
    createApiClient().subscribe(subscriber);
    const stream = theStream();
    stream.open();

    stream.emitJson('changed', { kind: 'meetings' });
    stream.emitJson('changed', {});
    stream.emit('changed', '{kind: reminders}');

    expect(subscriber.onChanged).not.toHaveBeenCalled();
  });

  it('hands an openLogForm event to onOpenLogForm with its reminder id (GH-23 AC 1)', () => {
    const subscriber = handlers();
    createApiClient().subscribe(subscriber);
    const stream = theStream();
    stream.open();

    stream.emitJson('openLogForm', { reminderId: OPEN_REMINDER_ID });

    expect(subscriber.onOpenLogForm).toHaveBeenCalledOnce();
    expect(subscriber.onOpenLogForm).toHaveBeenCalledWith(OPEN_REMINDER_ID);
    expect(subscriber.onState).not.toHaveBeenCalled();
    expect(subscriber.onChanged).not.toHaveBeenCalled();
    expect(subscriber.onClosed).not.toHaveBeenCalled();
  });

  it('drops an openLogForm event that breaks the contract', () => {
    const subscriber = handlers();
    createApiClient().subscribe(subscriber);
    const stream = theStream();
    stream.open();

    stream.emitJson('openLogForm', { reminderId: 'not-a-uuid' });
    stream.emitJson('openLogForm', {});
    stream.emitJson('openLogForm', {
      reminderId: OPEN_REMINDER_ID,
      focus: true,
    });
    stream.emit('openLogForm', OPEN_REMINDER_ID);
    stream.emitJson('openLogForm', { reminderId: OPEN_REMINDER_ID });

    expect(subscriber.onOpenLogForm).toHaveBeenCalledOnce();
    expect(subscriber.onOpenLogForm).toHaveBeenCalledWith(OPEN_REMINDER_ID);
  });

  it('hands a showNotification event to onShowNotification with its reminder id, title and body (GH-55 AC 4)', () => {
    const subscriber = handlers();
    createApiClient().subscribe(subscriber, { notifications: true });
    const stream = theStream();
    stream.open();
    const notification = {
      reminderId: OPEN_REMINDER_ID,
      title: 'Time to move',
      body: 'Push-ups: 15 reps?\nClick to log something else.',
    };

    stream.emitJson('showNotification', notification);

    expect(subscriber.onShowNotification).toHaveBeenCalledOnce();
    expect(subscriber.onShowNotification).toHaveBeenCalledWith(notification);
    expect(subscriber.onOpenLogForm).not.toHaveBeenCalled();
  });

  it('passes markup in a showNotification body on unchanged, as plain text (A61)', () => {
    const subscriber = handlers();
    createApiClient().subscribe(subscriber, { notifications: true });
    const stream = theStream();
    stream.open();
    const notification = {
      reminderId: OPEN_REMINDER_ID,
      title: 'Time to move',
      body: 'Dips & <rings>: 15 reps?\nClick to log something else.',
    };

    stream.emitJson('showNotification', notification);

    expect(subscriber.onShowNotification).toHaveBeenCalledWith(notification);
  });

  it('drops a showNotification event that breaks the contract', () => {
    const subscriber = handlers();
    createApiClient().subscribe(subscriber, { notifications: true });
    const stream = theStream();
    stream.open();
    const valid = {
      reminderId: OPEN_REMINDER_ID,
      title: 'Time to move',
      body: 'No exercise to suggest.\nClick to log one.',
    };

    stream.emitJson('showNotification', { ...valid, reminderId: 'not-a-uuid' });
    stream.emitJson('showNotification', { ...valid, title: undefined });
    stream.emitJson('showNotification', { ...valid, title: '' });
    stream.emitJson('showNotification', { ...valid, title: 'x'.repeat(101) });
    stream.emitJson('showNotification', { ...valid, body: undefined });
    stream.emitJson('showNotification', { ...valid, body: 'x'.repeat(301) });
    stream.emitJson('showNotification', { ...valid, body: 42 });
    stream.emitJson('showNotification', {
      ...valid,
      icon: 'https://example.com/icon.png',
    });
    stream.emit('showNotification', 'Time to move');
    stream.emitJson('showNotification', valid);

    expect(subscriber.onShowNotification).toHaveBeenCalledOnce();
    expect(subscriber.onShowNotification).toHaveBeenCalledWith(valid);
  });

  it('hands a closeNotification event to onCloseNotification with its reminder id (GH-55 AC 6)', () => {
    const subscriber = handlers();
    createApiClient().subscribe(subscriber);
    const stream = theStream();
    stream.open();

    stream.emitJson('closeNotification', { reminderId: OPEN_REMINDER_ID });

    expect(subscriber.onCloseNotification).toHaveBeenCalledOnce();
    expect(subscriber.onCloseNotification).toHaveBeenCalledWith(
      OPEN_REMINDER_ID,
    );
    expect(subscriber.onShowNotification).not.toHaveBeenCalled();
  });

  it('drops a closeNotification event that breaks the contract', () => {
    const subscriber = handlers();
    createApiClient().subscribe(subscriber);
    const stream = theStream();
    stream.open();

    stream.emitJson('closeNotification', { reminderId: 'not-a-uuid' });
    stream.emitJson('closeNotification', {});
    stream.emitJson('closeNotification', {
      reminderId: OPEN_REMINDER_ID,
      all: true,
    });
    stream.emit('closeNotification', OPEN_REMINDER_ID);
    stream.emitJson('closeNotification', { reminderId: OPEN_REMINDER_ID });

    expect(subscriber.onCloseNotification).toHaveBeenCalledOnce();
    expect(subscriber.onCloseNotification).toHaveBeenCalledWith(
      OPEN_REMINDER_ID,
    );
  });

  it('reports the stream as closed when EventSource gives up', () => {
    const subscriber = handlers();
    createApiClient().subscribe(subscriber);

    theStream().fail(FakeEventSource.CLOSED);

    expect(subscriber.onClosed).toHaveBeenCalledOnce();
  });

  it('reports nothing while EventSource reconnects on its own', () => {
    const subscriber = handlers();
    createApiClient().subscribe(subscriber);
    const stream = theStream();
    stream.open();

    stream.fail(FakeEventSource.CONNECTING);

    expect(subscriber.onClosed).not.toHaveBeenCalled();
  });

  it('reports a reconnect when EventSource opens again after losing the stream (AC 3)', () => {
    const subscriber = handlers();
    createApiClient().subscribe(subscriber);
    const stream = theStream();
    stream.open();
    stream.fail(FakeEventSource.CONNECTING);

    stream.open();

    expect(subscriber.onReconnected).toHaveBeenCalledOnce();
    expect(subscriber.onClosed).not.toHaveBeenCalled();
  });

  it('reports each reconnect once', () => {
    const subscriber = handlers();
    createApiClient().subscribe(subscriber);
    const stream = theStream();
    stream.open();

    stream.fail(FakeEventSource.CONNECTING);
    stream.open();
    stream.fail(FakeEventSource.CONNECTING);
    stream.open();

    expect(subscriber.onReconnected).toHaveBeenCalledTimes(2);
  });

  it('reports no reconnect for the first open', () => {
    const subscriber = handlers();
    createApiClient().subscribe(subscriber);

    theStream().open();

    expect(subscriber.onReconnected).not.toHaveBeenCalled();
  });

  it('closes the EventSource when unsubscribed', () => {
    const unsubscribe = createApiClient().subscribe(handlers());

    unsubscribe();

    expect(theStream().closed).toBe(true);
  });
});
