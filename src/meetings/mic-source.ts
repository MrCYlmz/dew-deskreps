import { z } from 'zod';

import { CHILD_TIMEOUT_MS, type Config } from '../config.js';
import type {
  Clock,
  Logger,
  MeetingCheck,
  MeetingSource,
  ProgramExit,
  RunProgram,
} from '../domain/ports.js';

const MS_PER_SECOND = 1000;

const PACTL_ARGS = ['-f', 'json', 'list', 'source-outputs'] as const;

// SPEC §10 item 27: pactl prints every property value as a string. Only the
// properties are read; the other fields of a source output are left as they
// are.
const SourceOutputsSchema = z.array(
  z.looseObject({ properties: z.record(z.string(), z.string()) }),
);

type SourceOutputs = z.infer<typeof SourceOutputsSchema>;

type PollOutcome = { outputs: SourceOutputs } | { failure: string };

// SPEC §6 source A: the property that names the capturing process.
const PROCESS_BINARY = 'application.process.binary';

export type MicWarning = 'mic_check_failed';

export interface MicSource extends MeetingSource {
  warnings(): readonly MicWarning[];
}

export interface MicSourceOptions {
  // Undefined when pactl was not found at startup (SPEC §5).
  pactl: string | undefined;
  run: RunProgram;
  clock: Clock;
  // Read at each poll.
  config: () => Config;
  logger: Logger;
  // Called when warnings() changes.
  onWarningsChanged: () => void;
}

export function createMicSource({
  pactl,
  run,
  clock,
  config,
  logger,
  onWarningsChanged,
}: MicSourceOptions): MicSource {
  let checkFailed = false;

  function setCheckFailed(failed: boolean): void {
    if (failed === checkFailed) return;
    checkFailed = failed;
    onWarningsChanged();
  }

  // A42: a failed poll reports nothing, so the last result stands. Only the
  // first failure in a row is logged, so a pactl that keeps failing does not
  // fill the log every poll.
  function followOutcome(outcome: PollOutcome): MeetingCheck | undefined {
    if ('failure' in outcome) {
      if (!checkFailed) {
        logger.warn(
          `the microphone check failed (${outcome.failure}); keeping the last result until a check succeeds`,
        );
      }
      setCheckFailed(true);
      return undefined;
    }
    if (checkFailed) logger.info('the microphone check succeeds again');
    setCheckFailed(false);
    return busyOrFree(outcome.outputs);
  }

  // SPEC §6 source A: a whole-value match, ignoring case; mute and corked
  // are ignored, so a muted mic still counts.
  function busyOrFree(outputs: SourceOutputs): MeetingCheck {
    const { processNames } = config().meetings.mic;
    for (const { properties } of outputs) {
      const binary = properties[PROCESS_BINARY]?.toLowerCase();
      if (binary === undefined) continue;
      const matched = processNames.find(
        (name) => name.toLowerCase() === binary,
      );
      if (matched !== undefined) return { busy: true, reason: matched };
    }
    return { busy: false };
  }

  return {
    start(report) {
      if (pactl === undefined) {
        return () => {
          // Nothing polls without pactl (SPEC §5).
        };
      }
      const file = pactl;
      // AC 3: at most one poll at a time; an interval that finds one still
      // running is skipped.
      let polling = false;
      let stopped = false;

      async function poll(): Promise<void> {
        if (polling || !config().meetings.mic.enabled) return;
        polling = true;
        try {
          const exit = await run(file, PACTL_ARGS, {
            timeoutMs: CHILD_TIMEOUT_MS,
          }).exit;
          // A poll that ends after the stop changes nothing. SIGINT comes
          // only from the daemon's stop, which is no failure.
          if (stopped) return;
          if (exit.kind === 'signalled' && exit.signal === 'SIGINT') return;
          const check = followOutcome(outcomeOf(exit));
          if (check !== undefined) await report(check);
        } finally {
          polling = false;
        }
      }

      const cancel = clock.every(
        config().meetings.mic.pollSeconds * MS_PER_SECOND,
        poll,
      );
      return () => {
        stopped = true;
        cancel();
      };
    },

    warnings: () => (checkFailed ? ['mic_check_failed'] : []),
  };
}

// SR-19: the output holds personal values and, in media.name, the page
// title, so a failure names none of it.
function outcomeOf(exit: ProgramExit): PollOutcome {
  if (exit.kind === 'failed') {
    return { failure: `pactl could not start: ${exit.message}` };
  }
  if (exit.kind === 'signalled') {
    return {
      failure:
        exit.signal === 'SIGTERM'
          ? `pactl did not answer within ${String(CHILD_TIMEOUT_MS)} ms`
          : `pactl was ended by ${exit.signal}`,
    };
  }
  if (exit.code !== 0) {
    return { failure: `pactl exited with code ${String(exit.code)}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(exit.stdout);
  } catch {
    // The parser's message quotes the output.
    return { failure: 'pactl printed no valid JSON' };
  }
  const outputs = SourceOutputsSchema.safeParse(parsed);
  return outputs.success
    ? { outputs: outputs.data }
    : { failure: 'pactl printed no list of source outputs' };
}
