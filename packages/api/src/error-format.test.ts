import { errors } from '@sprintwire/shared';
import { describe, expect, it } from 'vitest';

import { createFakeDb, fakeContext } from './testing/fake-db.js';
import { createCallerFactory, router, workspaceProcedure } from './trpc.js';

/**
 * What an error looks like by the time it reaches a browser.
 *
 * Exercised through `getErrorShape`, the same function the HTTP adapter uses to
 * serialise a failure — asserting on the thrown `TRPCError` would test the
 * message we hold, not the message we send.
 */

const testRouter = router({
  crashes: workspaceProcedure.meta({ permission: 'workspace:read' }).query(() => {
    throw new Error(
      'Failed query: insert into "work_items" ("title") values ($1)\\nparams: the secret title',
    );
  }),
  refuses: workspaceProcedure.meta({ permission: 'workspace:read' }).query(() => {
    throw errors.conflict('That title is already taken.');
  }),
});

async function shapeOf(call: () => Promise<unknown>) {
  try {
    await call();
  } catch (error) {
    return testRouter._def._config.errorFormatter({
      error: error as never,
      type: 'query',
      path: 'test',
      input: undefined,
      ctx: undefined,
      shape: {
        message: (error as Error).message,
        code: -32603,
        data: {
          code: (error as { code?: string }).code ?? 'INTERNAL_SERVER_ERROR',
          httpStatus: 500,
        },
      },
    } as never);
  }
  throw new Error('expected the call to fail');
}

describe('errors sent to the client', () => {
  const caller = () => createCallerFactory(testRouter)(fakeContext(createFakeDb().db));

  it('does not send a raw database failure, query or parameters', async () => {
    const shape = (await shapeOf(() => caller().crashes())) as { message: string };
    expect(shape.message).not.toContain('insert into');
    expect(shape.message).not.toContain('secret title');
    expect(shape.message).toMatch(/something went wrong/i);
  });

  it('still sends a message we wrote to be read', async () => {
    const shape = (await shapeOf(() => caller().refuses())) as { message: string };
    expect(shape.message).toBe('That title is already taken.');
  });
});
