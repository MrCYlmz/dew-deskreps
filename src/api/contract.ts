import { z } from 'zod';

// GET /api/state
// pendingReminder, nextDueAt and meeting are fixed stubs until the reminder
// and meeting stories widen them.
export const StateResponseSchema = z.object({
  session: z.object({
    startedAt: z.iso.datetime(),
  }),
  pendingReminder: z.null(),
  nextDueAt: z.null(),
  meeting: z.object({
    inMeeting: z.literal(false),
  }),
});
export type StateResponse = z.infer<typeof StateResponseSchema>;
