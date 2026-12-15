import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';

import type { Config } from '../config.js';
import type { ExerciseService } from '../daemon/exercise-service.js';
import type { ReminderService } from '../daemon/reminder-service.js';
import type { Repository } from '../domain/ports.js';
import {
  DeleteEntryRequestSchema,
  DoneRequestSchema,
  EntryIdParamsSchema,
  EntriesQuerySchema,
  EventsQuerySchema,
  ExerciseIdParamsSchema,
  PatchEntryRequestSchema,
  PatchExerciseRequestSchema,
  PauseRequestSchema,
  PostExerciseRequestSchema,
  PostEntriesRequestSchema,
  ReminderIdParamsSchema,
  RemindersQuerySchema,
  ResumeRequestSchema,
  SkipRequestSchema,
  SnoozeRequestSchema,
  StatsQuerySchema,
  type ConfigResponse,
  type DoneResponse,
  type EntriesResponse,
  type ExercisesResponse,
  type PatchEntryResponse,
  type PatchExerciseResponse,
  type PauseResponse,
  type PostEntriesResponse,
  type PostExerciseResponse,
  type RemindersResponse,
  type SkipResponse,
  type SnoozeResponse,
  type StateResponse,
  type StatsResponse,
} from './contract.js';
import {
  entryResponse,
  exerciseResponse,
  reminderResponse,
  statsResponse,
} from './responses.js';
import type { EventHub } from './sse.js';
import { plainMessages, rejectInvalid } from './validation.js';

export interface RouteDeps {
  repository: Repository;
  reminders: ReminderService;
  exercises: ExerciseService;
  events: EventHub;
  config: () => Config;
  state: () => StateResponse;
}

// SPEC §7. Path ids are checked before the body, the body before anything
// the service checks (AC 21).
export function registerRoutes(
  app: Hono,
  { repository, reminders, exercises, events, config, state }: RouteDeps,
): void {
  const reminderId = zValidator(
    'param',
    ReminderIdParamsSchema,
    rejectInvalid,
    plainMessages,
  );

  const entryId = zValidator(
    'param',
    EntryIdParamsSchema,
    rejectInvalid,
    plainMessages,
  );

  app.get('/api/state', (c) => {
    const body: StateResponse = state();
    return c.json(body);
  });

  app.get(
    '/api/events',
    zValidator('query', EventsQuerySchema, rejectInvalid, plainMessages),
    (c) => events.connect(c, c.req.valid('query').notifications === 'on'),
  );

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

  app.post(
    '/api/exercises',
    zValidator('json', PostExerciseRequestSchema, rejectInvalid, plainMessages),
    async (c) => {
      const added = await exercises.add(c.req.valid('json'));
      const body: PostExerciseResponse = exerciseResponse(
        added.exercise,
        added.hasEntries,
      );
      return c.json(body, 201);
    },
  );

  app.patch(
    '/api/exercises/:id',
    zValidator('param', ExerciseIdParamsSchema, rejectInvalid, plainMessages),
    zValidator(
      'json',
      PatchExerciseRequestSchema,
      rejectInvalid,
      plainMessages,
    ),
    async (c) => {
      const changed = await exercises.change(
        c.req.valid('param').id,
        c.req.valid('json'),
      );
      const body: PatchExerciseResponse = exerciseResponse(
        changed.exercise,
        changed.hasEntries,
      );
      return c.json(body);
    },
  );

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

  app.patch(
    '/api/entries/:id',
    entryId,
    zValidator('json', PatchEntryRequestSchema, rejectInvalid, plainMessages),
    async (c) => {
      const edited = await reminders.editEntry(
        c.req.valid('param').id,
        c.req.valid('json'),
      );
      const body: PatchEntryResponse = entryResponse(edited);
      return c.json(body);
    },
  );

  app.delete(
    '/api/entries/:id',
    entryId,
    zValidator('json', DeleteEntryRequestSchema, rejectInvalid, plainMessages),
    async (c) => {
      await reminders.deleteEntry(c.req.valid('param').id);
      return c.body(null, 204);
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

  app.get(
    '/api/stats',
    zValidator('query', StatsQuerySchema, rejectInvalid, plainMessages),
    (c) => {
      const body: StatsResponse = statsResponse(reminders.stats());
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

  app.post(
    '/api/pause',
    zValidator('json', PauseRequestSchema, rejectInvalid, plainMessages),
    async (c) => {
      const until = await reminders.pause(c.req.valid('json'));
      const body: PauseResponse = { pause: { until: until.toISOString() } };
      return c.json(body);
    },
  );

  app.post(
    '/api/resume',
    zValidator('json', ResumeRequestSchema, rejectInvalid, plainMessages),
    async (c) => {
      await reminders.resume();
      return c.body(null, 204);
    },
  );
}
