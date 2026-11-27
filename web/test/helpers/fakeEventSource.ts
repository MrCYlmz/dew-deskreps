// Stands in for the browser's EventSource, so the client's subscription can be
// driven without a daemon. Each instance is kept in `FakeEventSource.opened`.
export class FakeEventSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static opened: FakeEventSource[] = [];

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readonly url: string;
  readonly withCredentials = false;
  readyState = FakeEventSource.CONNECTING;
  closed = false;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(url: string | URL) {
    super();
    this.url = String(url);
    FakeEventSource.opened.push(this);
  }

  close(): void {
    this.closed = true;
    this.readyState = FakeEventSource.CLOSED;
  }

  open(): void {
    this.readyState = FakeEventSource.OPEN;
    const event = new Event('open');
    this.dispatchEvent(event);
    this.onopen?.(event);
  }

  // A named event as the daemon sends it: `event: <name>`, `data: <data>`.
  emit(name: string, data: string): void {
    const event = new MessageEvent(name, { data });
    this.dispatchEvent(event);
    if (name === 'message') this.onmessage?.(event);
  }

  emitJson(name: string, data: unknown): void {
    this.emit(name, JSON.stringify(data));
  }

  // EventSource fires `error` both while it retries (CONNECTING) and when it
  // gives up (CLOSED); only readyState tells the two apart.
  fail(readyState: number): void {
    this.readyState = readyState;
    const event = new Event('error');
    this.dispatchEvent(event);
    this.onerror?.(event);
  }
}
