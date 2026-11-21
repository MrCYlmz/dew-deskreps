import { EventEmitter } from 'node:events';

// The process handle a daemon run gets instead of the real process: signals
// and crashes are emitted by the test, the umask and stderr are recorded and
// never reach the test runner's own process.
export class FakeProcess extends EventEmitter {
  readonly pid: number;
  readonly umasks: number[] = [];
  stderrText = '';
  readonly stderr = {
    write: (text: string): boolean => {
      this.stderrText += text;
      return true;
    },
  };

  constructor(pid: number) {
    super();
    this.pid = pid;
  }

  umask(mask: number): number {
    this.umasks.push(mask);
    return 0o022;
  }
}
