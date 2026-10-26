import { describe, expect, it } from 'vitest';

import { turnRequestSchema } from './driver.js';

/**
 * The turn route's own validation.
 *
 * This route is outside tRPC, so it is outside the Zod parse every procedure
 * gets for free. Everything it admits is checked again by the procedures the
 * turn calls — but a body that reaches the driver malformed fails somewhere
 * much less legible than here.
 */
describe('what a turn request must contain', () => {
  const valid = {
    workspaceId: '00000000-0000-4000-8000-000000000001',
    prompt: 'summarise #general',
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
  };

  it('accepts a plain question', () => {
    expect(turnRequestSchema.safeParse(valid).success).toBe(true);
  });

  it('refuses a provider with no adapter', () => {
    expect(turnRequestSchema.safeParse({ ...valid, provider: 'mystery' }).success).toBe(false);
  });

  it('refuses a workspace id that is not one', () => {
    // The choke point would refuse it too, but from inside a middleware that
    // names a policy rather than the field the caller got wrong.
    expect(turnRequestSchema.safeParse({ ...valid, workspaceId: 'acme' }).success).toBe(false);
  });

  it('refuses an empty question', () => {
    expect(turnRequestSchema.safeParse({ ...valid, prompt: '   ' }).success).toBe(false);
  });

  it('accepts a conversation carried forward', () => {
    const parsed = turnRequestSchema.safeParse({
      ...valid,
      history: [
        { role: 'user', content: [{ type: 'text', text: 'hello' }] },
        {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'c1', name: 'message_list', input: {} }],
        },
        {
          role: 'user',
          content: [{ type: 'tool_result', toolUseId: 'c1', content: '[]' }],
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it('refuses a history block it does not recognise', () => {
    // The adapters translate these by `type`. An unknown one is silently
    // dropped by the translation, so the model would be sent a conversation
    // with a hole in it and answer confidently about the wrong thing.
    const parsed = turnRequestSchema.safeParse({
      ...valid,
      history: [{ role: 'user', content: [{ type: 'image', url: 'http://x' }] }],
    });
    expect(parsed.success).toBe(false);
  });

  it('bounds how much history one request may carry', () => {
    const long = Array.from({ length: 200 }, () => ({
      role: 'user' as const,
      content: [{ type: 'text' as const, text: 'x' }],
    }));
    expect(turnRequestSchema.safeParse({ ...valid, history: long }).success).toBe(false);
  });
});
