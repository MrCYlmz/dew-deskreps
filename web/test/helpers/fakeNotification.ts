import { act } from '@testing-library/preact';
import { vi, type MockInstance } from 'vitest';
import { deferred, type Deferred } from './fakeApiClient';

// Stands in for the browser's Notification API (SPEC §5, GH-55): the page
// reads `Notification.permission`, asks with `Notification.requestPermission()`
// and shows a notification with `new Notification()`. As in the browser, a new
// notification replaces a shown one with the same tag.
export class FakeNotification extends EventTarget {
  static permission: NotificationPermission = 'default';
  static requestPermission = vi.fn<() => Promise<NotificationPermission>>();
  static created: FakeNotification[] = [];

  readonly title: string;
  readonly options: NotificationOptions | undefined;
  closed = false;
  replaced = false;
  onclick: ((this: FakeNotification, event: Event) => unknown) | null = null;
  onclose: ((this: FakeNotification, event: Event) => unknown) | null = null;
  onshow: ((this: FakeNotification, event: Event) => unknown) | null = null;
  onerror: ((this: FakeNotification, event: Event) => unknown) | null = null;

  constructor(title: string, options?: NotificationOptions) {
    super();
    this.title = title;
    this.options = options;
    const tag = options?.tag;
    if (tag) {
      for (const shown of visibleNotifications()) {
        if (shown.options?.tag === tag) shown.replaced = true;
      }
    }
    FakeNotification.created.push(this);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const event = new Event('close');
    this.dispatchEvent(event);
    this.onclose?.call(this, event);
  }

  // The user clicks the notification's body.
  click(): void {
    const event = new Event('click', { cancelable: true });
    this.dispatchEvent(event);
    this.onclick?.call(this, event);
  }
}

// The Permissions API's status for `notifications`, which fires `change` when
// the permission changes outside the page's own request (site settings,
// another tab).
export class FakePermissionStatus extends EventTarget {
  readonly name = 'notifications';
  state: PermissionState = 'prompt';
  onchange: ((this: PermissionStatus, event: Event) => unknown) | null = null;

  change(state: PermissionState): void {
    this.state = state;
    const event = new Event('change');
    this.dispatchEvent(event);
    this.onchange?.call(this, event);
  }
}

function permissionStateOf(
  permission: NotificationPermission,
): PermissionState {
  return permission === 'default' ? 'prompt' : permission;
}

// The notifications on screen: neither closed nor replaced by a newer one
// with the same tag.
export function visibleNotifications(): FakeNotification[] {
  return FakeNotification.created.filter(
    (notification) => !notification.closed && !notification.replaced,
  );
}

export function theVisibleNotification(): FakeNotification {
  const shown = visibleNotifications();
  const [notification] = shown;
  if (shown.length !== 1 || !notification) {
    throw new Error(
      `expected one notification on screen, found ${String(shown.length)}`,
    );
  }
  return notification;
}

export interface NotificationBrowser {
  status: FakePermissionStatus;
  focus: MockInstance<() => void>;
  // Answers the open permission prompt. Browsers also fire `change` on the
  // permission status when the answer changes it; `changeEvent: false`
  // stands for one that does not.
  answerPrompt(
    answer: NotificationPermission,
    options?: { changeEvent: boolean },
  ): Promise<void>;
  // The permission changes from outside the page, as from the site settings.
  changePermission(permission: NotificationPermission): Promise<void>;
}

// Installs the fake Notification API with the site's permission as the page
// finds it on load, and spies on `window.focus`.
export function installNotifications(
  permission: NotificationPermission,
): NotificationBrowser {
  const status = new FakePermissionStatus();
  status.state = permissionStateOf(permission);
  FakeNotification.permission = permission;
  FakeNotification.created = [];
  let prompt: Deferred<NotificationPermission> | null = null;
  FakeNotification.requestPermission = vi.fn(() => {
    prompt = deferred<NotificationPermission>();
    return prompt.promise;
  });
  vi.stubGlobal('Notification', FakeNotification);
  vi.spyOn(navigator.permissions, 'query').mockImplementation((descriptor) =>
    descriptor.name === 'notifications'
      ? Promise.resolve(status)
      : Promise.reject(new TypeError(`no fake for ${descriptor.name}`)),
  );
  const focus = vi.spyOn(window, 'focus').mockImplementation(() => undefined);

  return {
    status,
    focus,
    async answerPrompt(answer, { changeEvent } = { changeEvent: true }) {
      const open = prompt;
      if (!open) throw new Error('the page has not asked for permission');
      prompt = null;
      await act(async () => {
        const changed = FakeNotification.permission !== answer;
        FakeNotification.permission = answer;
        if (changed && changeEvent) status.change(permissionStateOf(answer));
        open.resolve(answer);
        await open.promise;
      });
    },
    async changePermission(next) {
      await act(() => {
        FakeNotification.permission = next;
        status.change(permissionStateOf(next));
      });
    },
  };
}

let removedPermissions: {
  owner: object;
  descriptor: PropertyDescriptor;
} | null = null;

// A browser with the Notification API but without the Permissions API: the
// tab then follows only its own requests.
export function removePermissionsApi(): void {
  let owner: object | null = navigator;
  while (owner && !Object.hasOwn(owner, 'permissions')) {
    owner = Reflect.getPrototypeOf(owner);
  }
  const descriptor =
    owner && Reflect.getOwnPropertyDescriptor(owner, 'permissions');
  if (!owner || !descriptor) throw new Error('navigator has no permissions');
  Reflect.deleteProperty(owner, 'permissions');
  removedPermissions = { owner, descriptor };
}

export function uninstallNotifications(): void {
  if (removedPermissions) {
    const { owner, descriptor } = removedPermissions;
    Reflect.defineProperty(owner, 'permissions', descriptor);
    removedPermissions = null;
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}
