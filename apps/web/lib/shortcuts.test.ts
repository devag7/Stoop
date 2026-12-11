import { describe, expect, it } from 'vitest';
import { stepConversation } from './shortcuts';

const order = [
  { id: 'a', hasUnread: false },
  { id: 'b', hasUnread: true },
  { id: 'c', hasUnread: false },
  { id: 'd', hasUnread: true },
];

describe('stepConversation (Alt+↑/↓)', () => {
  it('moves one row and wraps at both ends', () => {
    expect(stepConversation(order, 'a', 1)?.id).toBe('b');
    expect(stepConversation(order, 'd', 1)?.id).toBe('a');
    expect(stepConversation(order, 'a', -1)?.id).toBe('d');
  });

  it('starts from the top (or bottom) when no conversation is open', () => {
    expect(stepConversation(order, undefined, 1)?.id).toBe('a');
    expect(stepConversation(order, undefined, -1)?.id).toBe('d');
  });

  it('with Shift, goes to the next conversation with something new', () => {
    expect(stepConversation(order, 'a', 1, true)?.id).toBe('b');
    expect(stepConversation(order, 'b', 1, true)?.id).toBe('d');
    expect(stepConversation(order, 'd', 1, true)?.id).toBe('b');
    expect(stepConversation(order, 'c', -1, true)?.id).toBe('b');
    expect(stepConversation(order, 'b', -1, true)?.id).toBe('d');
  });

  it('with Shift and nothing unread elsewhere, stays put', () => {
    expect(stepConversation([{ id: 'a', hasUnread: true }], 'a', 1, true)).toBeUndefined();
    expect(stepConversation([], undefined, 1)).toBeUndefined();
  });
});
