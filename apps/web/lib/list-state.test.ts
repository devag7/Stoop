import { describe, expect, it, vi } from 'vitest';
import { listState } from './list-state';

const query = (state: Partial<{ isPending: boolean; isError: boolean }>) => ({
  isPending: false,
  isError: false,
  refetch: vi.fn(),
  ...state,
});

describe('listState', () => {
  it('is an error, not a skeleton, when the workspace failed and the list is still waiting on it', () => {
    const workspace = query({ isError: true });
    const list = query({ isPending: true });
    const state = listState(workspace, list);
    expect(state.status).toBe('error');
    state.retry();
    expect(workspace.refetch).toHaveBeenCalledOnce();
    expect(list.refetch).not.toHaveBeenCalled();
  });

  it('is an error, not an empty list, when the list failed', () => {
    expect(listState(query({}), query({ isError: true })).status).toBe('error');
  });

  it('waits while anything is pending, and is ready once everything is in', () => {
    expect(listState(query({ isPending: true }), query({ isPending: true })).status).toBe(
      'loading',
    );
    expect(listState(query({}), query({})).status).toBe('ready');
  });
});
