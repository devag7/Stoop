import { z } from 'zod';

/** Longest message body, in characters. The composer, `send` and `scheduledMessage` all agree on it. */
export const MESSAGE_BODY_MAX = 10_000;

/**
 * Who or what a message names. Shared so that a scheduled message can carry
 * exactly the mentions a sent one can, and cannot smuggle a shape `send` would
 * refuse.
 */
export const mentionSchema = z.object({
  type: z.enum(['user', 'team', 'channel', 'work_item', 'document', 'everyone']),
  id: z.string().uuid().optional(),
  offset: z.number().int().nonnegative().optional(),
  length: z.number().int().nonnegative().optional(),
});

export type Mention = z.infer<typeof mentionSchema>;
