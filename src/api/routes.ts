import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';

import type { Config } from '../config.js';
import type { ReminderService } from '../daemon/reminder-service.js';
import type { Repository } from '../domain/ports.js';
import {
  DoneRequestSchema,
  EntriesQuerySchema,
  PostEntriesRequestSchema,
  ReminderIdParamsSchema,
  RemindersQuerySchema,
  SkipRequestSchema,
  SnoozeRequestSchema,
  type ConfigResponse,
  type DoneResponse,
  type EntriesResponse,
  type ExercisesResponse,
  type PostEntriesResponse,
  type RemindersResponse,
  type SkipResponse,
  type SnoozeResponse,
  type StateResponse,
  type WarningCode,
} from './contract.js';
import {
  entryResponse,
  exerciseResponse,
  reminderResponse,
  suggestionResponse,
} from './responses.js';
import { plainMessages, rejectInvalid } from './validation.js';

export interface RouteDeps {
  repository: Repository;
  reminders: ReminderService;
  config: () => Config;
}

// The warnings this story raises, by their SPEC §5 code.
const WARNING_MESSAGES = {
  data_limit_reached:
    'The data file holds the most reminders it can; no new reminder is created',
  storage_write_failed: 'The data file could not be written',
} satisfies Partial<Record<WarningCode, string>>;

// SPEC §7. Path ids are checked before the body, the body before anything
// the service checks (AC 21).
export function registerRoutes(
  app: Hono,
  { repository, reminders, config }: RouteDeps,
): void {
  const reminderId = zValidator(
    'param',
    ReminderIdParamsSchema,
    rejectInvalid,
    plainMessages,
  );

  app.get('/api/state', (c) => {
    const state = reminders.state();
    const body: StateResponse = {
      session: { startedAt: state.startedAt.toISOString() },
      openReminder:
        state.openReminder === undefined
          ? null
          : reminderResponse(state.openReminder),
      nextDueAt: state.nextDueAt?.toISOString() ?? null,
      // Filled by the pause (#21) and meeting (#12) stories.
      pause: null,
      meeting: { inMeeting: false, since: null, source: null },
      suggestion:
        state.suggestion === undefined
          ? null
          : suggestionResponse(state.suggestion),
      warnings: state.warnings.map((code) => ({
        code,
        message: WARNING_MESSAGES[code],
      })),
    };
    return c.json(body);
  });

  app.get('/api/config', (c) => {
    const body: ConfigResponse = config();
    return c.json(body);
  });

  app.get('/api/exercises', (c) => {
    const { exercises, entries } = repository.data();
    const logged = new Set(entries.map(({ exerciseId }) => exerciseId));
    const body: ExercisesResponse = {
      exercises: exercises.map((exercise) =>
        exerciseResponse(exercise, logged.has(exercise.id)),
      ),
    };
    return c.json(body);
  });

  app.get(
    '/api/entries',
    zValidator('query', EntriesQuerySchema, rejectInvalid, plainMessages),
    (c) => {
      const page = reminders.entries(c.req.valid('query'));
      const body: EntriesResponse = {
        entries: page.items.map(entryResponse),
        total: page.total,
      };
      return c.json(body);
    },
  );

  app.post(
    '/api/entries',
    zValidator('json', PostEntriesRequestSchema, rejectInvalid, plainMessages),
    async (c) => {
      const logged = await reminders.log(c.req.valid('json'));
      const body: PostEntriesResponse = {
        entries: logged.entries.map(entryResponse),
        reminder:
          logged.reminder === undefined
            ? null
            : reminderResponse(logged.reminder),
      };
      return c.json(body, 201);
    },
  );

  app.get(
    '/api/reminders',
    zValidator('query', RemindersQuerySchema, rejectInvalid, plainMessages),
    (c) => {
      const page = reminders.reminders(c.req.valid('query'));
      const body: RemindersResponse = {
        reminders: page.items.map(reminderResponse),
        total: page.total,
      };
      return c.json(body);
    },
  );

  app.post(
    '/api/reminders/:id/done',
    reminderId,
    zValidator('json', DoneRequestSchema, rejectInvalid, plainMessages),
    async (c) => {
      const done = await reminders.done(c.req.valid('param').id);
      const body: DoneResponse = {
        reminder: reminderResponse(done.reminder),
        entries: done.entries.map(entryResponse),
      };
      return c.json(body);
    },
  );

  app.post(
    '/api/reminders/:id/snooze',
    reminderId,
    zValidator('json', SnoozeRequestSchema, rejectInvalid, plainMessages),
    async (c) => {
      const snoozed = await reminders.snooze(c.req.valid('param').id);
      const body: SnoozeResponse = { reminder: reminderResponse(snoozed) };
      return c.json(body);
    },
  );

  app.post(
    '/api/reminders/:id/skip',
    reminderId,
    zValidator('json', SkipRequestSchema, rejectInvalid, plainMessages),
    async (c) => {
      const skipped = await reminders.skip(
        c.req.valid('param').id,
        c.req.valid('json').reason,
      );
      const body: SkipResponse = { reminder: reminderResponse(skipped) };
      return c.json(body);
    },
  );
}
