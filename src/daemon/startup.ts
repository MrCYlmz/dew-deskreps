import type { EventEmitter } from 'node:events';

import { createEventHub, type EventHub } from '../api/sse.js';
import { CHILD_STOP_WAIT_MS, STOP_WRITE_WAIT_MS } from '../config.js';
import { escapeControlCharacters } from '../domain/issues.js';
import type { Clock, Logger, Repository } from '../domain/ports.js';
import { createMicSource } from '../meetings/mic-source.js';
import { createNotifier } from '../notify/notifier.js';
import { groupPrograms, type RunProgram } from '../notify/programs.js';
import { createSoundPlayer } from '../notify/sound.js';
import { lookUpTools } from '../notify/tools.js';
import { loadConfig, saveConfig } from '../storage/config-store.js';
import { LoadRefusedError } from '../storage/errors.js';
import {
  claimDirectory,
  isErrorCode,
  statIfPresent,
} from '../storage/files.js';
import { openJsonStore } from '../storage/json-store.js';
import { bindDaemon, type BoundDaemon } from './daemon.js';
import { releaseLock, takeLock } from './lock.js';
import { createReminderService } from './reminder-service.js';
import { startScheduler } from './scheduler.js';

// SR-14: no file the daemon creates is readable by others.
const PRIVATE_UMASK = 0o077;

// What the daemon needs of the Node process; tests pass a fake one.
export interface DaemonProcess extends Pick<EventEmitter, 'on' | 'off'> {
  pid: number;
  umask(mask: number): number;
  stderr: { write(text: string): boolean };
}

export interface RunPaths {
  configDir: string;
  dataDir: string;
  stateDir: string;
  lockFile: string;
  // The /proc to read for the lock's staleness check.
  procDir: string;
  // Built UI (web/dist/).
  staticRoot?: string;
}

export interface RunOptions {
  paths: RunPaths;
  clock: Clock;
  logger: Logger;
  process: DaemonProcess;
  // Replaces the config's port for the bind only: tests bind port 0, which
  // the config refuses.
  listenPort?: number;
  // Where notify-send, the sound players and pactl are looked up, and how
  // they run (SPEC §5).
  tools: { path: string | undefined; run: RunProgram };
}

export interface DaemonRun {
  // The bound port right after the bind, or undefined if the start ended
  // before it.
  bound: Promise<number | undefined>;
  // The exit code, once the daemon has stopped or refused to start.
  exited: Promise<number>;
}

interface Started {
  daemon: BoundDaemon;
  events: EventHub;
  repository: Repository;
  // Stops the scheduler and the mic source.
  stopTimers: () => void;
}

type StopReason =
  | { kind: 'signal' }
  | { kind: 'crash'; event: 'uncaught exception' | 'unhandled rejection' };

export function runDaemon(options: RunOptions): DaemonRun {
  const bound = Promise.withResolvers<number | undefined>();
  const exited = run(options, (port) => {
    bound.resolve(port);
  }).finally(() => {
    bound.resolve(undefined);
  });
  return { bound: bound.promise, exited };
}

async function run(
  {
    paths,
    clock,
    logger,
    process: daemonProcess,
    listenPort,
    tools: toolOptions,
  }: RunOptions,
  reportBound: (port: number) => void,
): Promise<number> {
  const stopRequested = Promise.withResolvers<StopReason>();
  // Set once the reminder service exists.
  let beginStop: (() => void) | undefined;
  // AC 16: in the same turn as the signal, so a notification action that
  // arrives with it is ignored.
  const requestStop = (reason: StopReason) => {
    beginStop?.();
    stopRequested.resolve(reason);
  };
  const onSignal = () => {
    requestStop({ kind: 'signal' });
  };
  const onException = () => {
    requestStop({ kind: 'crash', event: 'uncaught exception' });
  };
  const onRejection = () => {
    requestStop({ kind: 'crash', event: 'unhandled rejection' });
  };
  daemonProcess.on('SIGTERM', onSignal);
  daemonProcess.on('SIGINT', onSignal);
  daemonProcess.on('uncaughtException', onException);
  daemonProcess.on('unhandledRejection', onRejection);

  // One line on stderr and in the log, no stack trace (SPEC §3.5, A30).
  const reportFailure = (message: string): void => {
    const line = escapeControlCharacters(message);
    daemonProcess.stderr.write(`${line}\n`);
    logger.error(line);
  };
  const release = () =>
    releaseLock(paths.lockFile, daemonProcess.pid).catch((error: unknown) => {
      logger.warn(`removing the lock file failed: ${messageOf(error)}`);
    });

  // No child program outlives the daemon (SPEC §5 lifecycle).
  const programs = groupPrograms(toolOptions.run);
  // AC 16: SIGINT closes a notification; a child that ignores it is killed.
  async function endPrograms(): Promise<void> {
    if (await within(clock, CHILD_STOP_WAIT_MS, programs.interruptAll())) {
      return;
    }
    logger.warn(
      `a child program did not end within ${String(CHILD_STOP_WAIT_MS)} ms of SIGINT; killing it`,
    );
    await programs.killAll();
  }

  // What a failed start must undo.
  const taken: { lock: boolean; daemon?: BoundDaemon } = { lock: false };

  // Checked here, so a dev run before a build gets one line in the log, not
  // the static handler's console warning.
  async function builtUi(
    staticRoot: string | undefined,
  ): Promise<string | undefined> {
    if (staticRoot === undefined) return undefined;
    if ((await statIfPresent(staticRoot)) !== undefined) return staticRoot;
    logger.warn(
      `the built UI is missing at ${staticRoot}; run npm run build to serve it`,
    );
    return undefined;
  }

  // SPEC §3.5 startup order (A47): nothing in the data folder is written
  // before the bind.
  async function start(): Promise<Started> {
    daemonProcess.umask(PRIVATE_UMASK);
    for (const directory of [paths.configDir, paths.dataDir, paths.stateDir]) {
      await claimDirectory(directory);
    }
    const { config, missing } = await loadConfig(paths.configDir);
    await takeLock({
      lockFile: paths.lockFile,
      pid: daemonProcess.pid,
      procDir: paths.procDir,
    });
    taken.lock = true;

    const staticRoot = await builtUi(paths.staticRoot);
    const port = listenPort ?? config.port;
    let daemon: BoundDaemon;
    try {
      daemon = await bindDaemon({
        port,
        ...(staticRoot !== undefined && { staticRoot }),
        config: () => config,
        logger,
      });
    } catch (error) {
      if (isErrorCode(error, 'EADDRINUSE')) {
        throw new LoadRefusedError(
          `port ${String(port)} is in use; stop the other program or change port in config.json`,
        );
      }
      throw error;
    }
    taken.daemon = daemon;
    reportBound(daemon.port);

    if (missing) await saveConfig(paths.configDir, config);
    const repository = await openJsonStore({ dataDir: paths.dataDir, clock });
    const tools = await lookUpTools({
      path: toolOptions.path,
      run: programs.run,
      logger,
    });
    const notifier = createNotifier({
      notifySend: tools.notifySend,
      run: programs.run,
      logger,
      port: daemon.port,
    });
    const startedAt = clock.now();
    const events = createEventHub({
      clock,
      onNoTabAfterGrace: () => {
        notifier.showNoTabHint();
      },
    });
    const sound = createSoundPlayer({
      player: tools.soundPlayer,
      run: programs.run,
      config: () => config,
      logger,
      onWarningsChanged: () => {
        events.stateChanged();
      },
    });
    const reminders = createReminderService({
      repository,
      clock,
      config: () => config,
      startedAt,
      events,
      notifier,
      sound,
      logger,
    });
    const micSource = createMicSource({
      pactl: tools.pactl,
      run: programs.run,
      clock,
      config: () => config,
      logger,
      onWarningsChanged: () => {
        events.stateChanged();
      },
    });
    // AC 4 (GH-12): a missing pactl matters only while the mic source is on.
    const pactlMissing =
      tools.pactl === undefined && config.meetings.mic.enabled;
    if (pactlMissing) {
      logger.warn(
        'pactl was not found in PATH; install pulseaudio-utils for meeting detection; reminders can fire during calls',
      );
    }
    beginStop = () => {
      reminders.beginStop();
    };
    // FR-27: before a held request is answered and before the first tick.
    // Its state event reaches nobody (AC 16): the hub has no client and no
    // state reader until `daemon.serve`.
    await reminders.markOpenRemindersMissed(startedAt);
    daemon.serve({
      repository,
      reminders,
      events,
      desktopWarnings: () => [
        ...tools.warnings,
        ...(pactlMissing ? (['pactl_missing'] as const) : []),
        ...sound.warnings(),
        ...micSource.warnings(),
      ],
    });
    const stopScheduler = startScheduler({ clock, reminders, logger });
    const stopMicSource = micSource.start((check) =>
      reminders.meetingCheck(check),
    );
    logger.info(`listening on http://127.0.0.1:${String(daemon.port)}`);
    return {
      daemon,
      events,
      repository,
      stopTimers: () => {
        stopMicSource();
        stopScheduler();
      },
    };
  }

  let started: Started;
  try {
    started = await start();
  } catch (error) {
    reportFailure(
      error instanceof LoadRefusedError
        ? error.message
        : `DeskReps could not start: ${messageOf(error)}`,
    );
    if (taken.daemon !== undefined) {
      // Held requests are never answered (decision Q1).
      taken.daemon.closeConnections();
      await taken.daemon.stop().catch(() => undefined);
    }
    await endPrograms();
    if (taken.lock) await release();
    removeListeners();
    return 1;
  }

  const { daemon, events, repository, stopTimers } = started;
  const reason = await stopRequested.promise;
  stopTimers();
  // AC 12: open event streams never end on their own and would hold the
  // server's close.
  events.close();
  const closed = daemon.stop().catch((error: unknown) => {
    logger.warn(`closing the server failed: ${messageOf(error)}`);
  });
  let code: number;
  if (reason.kind === 'signal') {
    logger.info('stopping');
    // Decision Q4: a write queued before the signal is finished first.
    if (!(await within(clock, STOP_WRITE_WAIT_MS, repository.settled()))) {
      logger.warn(
        `the pending writes did not finish within ${String(STOP_WRITE_WAIT_MS)} ms`,
      );
    }
    code = 0;
  } else {
    // The error itself may hold values (A57).
    reportFailure(`stopping after an ${reason.event}`);
    code = 1;
  }
  daemon.closeConnections();
  // The open notification closes with its notify-send (SPEC §5).
  await endPrograms();
  await closed;
  await release();
  removeListeners();
  return code;

  function removeListeners(): void {
    daemonProcess.off('SIGTERM', onSignal);
    daemonProcess.off('SIGINT', onSignal);
    daemonProcess.off('uncaughtException', onException);
    daemonProcess.off('unhandledRejection', onRejection);
  }
}

// True when `work` settled within `ms`; timed by the injected clock.
function within(
  clock: Clock,
  ms: number,
  work: Promise<void>,
): Promise<boolean> {
  return new Promise((resolve) => {
    const cancel = clock.every(ms, () => {
      cancel();
      resolve(false);
      return Promise.resolve();
    });
    void work.then(() => {
      cancel();
      resolve(true);
    });
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
