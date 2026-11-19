import { describe, expect, it } from 'vitest';

import { parseRoom } from './collab.js';

/**
 * The room name: the piece of the collaboration server that is ours.
 *
 * Hocuspocus does the syncing, and testing it here would be testing somebody
 * else's library. What is ours is the room name, which decides *whose*
 * workspace a connection is authorized against. The text mirror is tested in
 * `@stoop/server-core` (`collab-text.test.ts`).
 */

const WORKSPACE = 'a0000000-0000-4000-8000-000000000ff1';
const DOCUMENT = 'b0000000-0000-4000-8000-000000000ff2';

describe('room names', () => {
  it('reads a workspace and a document out of one', () => {
    expect(parseRoom(`${WORKSPACE}:${DOCUMENT}`)).toEqual({
      workspaceId: WORKSPACE,
      documentId: DOCUMENT,
    });
  });

  it('refuses anything it cannot attribute to one workspace', () => {
    // A room name is chosen by the client. One that parses loosely means
    // something else decides which tenant this connection belongs to, and that
    // decision would happen outside any scope.
    for (const name of [
      '',
      DOCUMENT,
      `${WORKSPACE}:`,
      `:${DOCUMENT}`,
      `${WORKSPACE}:${DOCUMENT}:extra`,
      `not-a-uuid:${DOCUMENT}`,
      `${WORKSPACE}:not-a-uuid`,
      `${WORKSPACE}/${DOCUMENT}`,
    ]) {
      expect(parseRoom(name), name).toBeNull();
    }
  });
});
