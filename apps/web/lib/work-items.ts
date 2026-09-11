import type { RouterInputs, RouterOutputs } from './trpc';

/* -------------------------------------------------------------------------- */
/* Types                                                                       */
/*                                                                             */
/* Everything is derived from the router rather than restated. A field that     */
/* changes shape in `packages/api` breaks the build here, which is the point.   */
/* -------------------------------------------------------------------------- */

export type ProjectDetail = RouterOutputs['project']['byId'];
export type WorkflowState = ProjectDetail['states'][number];
export type StateGroup = WorkflowState['group'];
export type Priority = RouterOutputs['workItem']['list']['items'][number]['priority'];
export type WorkItemListInput = RouterInputs['workItem']['list'];

/**
 * `workItem.list` returns the item rows only — assignees live in a join table
 * and are fetched per item by `workItem.byId`. Rather than issue one query per
 * row to fill a table column, the assignee field is modelled as optional: the
 * table renders "not loaded" today and lights up the moment `list` carries
 * `assigneeIds`, with no change to any component.
 */
export type WorkItemView = RouterOutputs['workItem']['list']['items'][number] & {
  assigneeIds?: string[];
};

export type MemberSummary = RouterOutputs['workspace']['members']['members'][number];

/* -------------------------------------------------------------------------- */
/* Domain colour                                                               */
/*                                                                             */
/* Written out as whole class names, never assembled from fragments: Tailwind   */
/* scans source text, so `text-state-${group}` would emit nothing at all.       */
/* -------------------------------------------------------------------------- */

export const STATE_TEXT: Record<StateGroup, string> = {
  backlog: 'text-state-backlog',
  unstarted: 'text-state-unstarted',
  started: 'text-state-started',
  completed: 'text-state-completed',
  cancelled: 'text-state-cancelled',
};

export const PRIORITY_TEXT: Record<Priority, string> = {
  urgent: 'text-priority-urgent',
  high: 'text-priority-high',
  medium: 'text-priority-medium',
  low: 'text-priority-low',
  none: 'text-priority-none',
};

export const PRIORITY_LABEL: Record<Priority, string> = {
  urgent: 'Urgent',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  none: 'No priority',
};

/** Fills in each priority's colour — the dot on a priority badge. */
export const PRIORITY_DOT: Record<Priority, string> = {
  urgent: 'bg-priority-urgent',
  high: 'bg-priority-high',
  medium: 'bg-priority-medium',
  low: 'bg-priority-low',
  none: 'bg-priority-none',
};

/** Fills in each state group's colour — timeline bars and progress. */
export const STATE_BG: Record<StateGroup, string> = {
  backlog: 'bg-state-backlog',
  unstarted: 'bg-state-unstarted',
  started: 'bg-state-started',
  completed: 'bg-state-completed',
  cancelled: 'bg-state-cancelled',
};

/** Board column order, and the order the list layout groups in. */
export const STATE_GROUP_ORDER: StateGroup[] = [
  'backlog',
  'unstarted',
  'started',
  'completed',
  'cancelled',
];

/* -------------------------------------------------------------------------- */
/* Grouping                                                                    */
/* -------------------------------------------------------------------------- */

export interface GroupedItems {
  /** Keyed by state id, in the workflow order the project defines. */
  byState: Map<string, WorkItemView[]>;
  /**
   * Items whose `stateId` is null. They are real work and must stay visible,
   * but they cannot be a drop target: `workItem.move` requires a state id.
   */
  stateless: WorkItemView[];
}

/**
 * Groups while preserving array order.
 *
 * The server returns items ordered by `sortOrder`, so the order within each
 * group is already correct. Keeping the UI's notion of order tied to array
 * position rather than to the numeric `sortOrder` means an optimistic reorder
 * only has to splice the array — it never has to invent plausible fractional
 * positions that the server would then contradict.
 */
export function groupByState(
  items: readonly WorkItemView[],
  states: WorkflowState[],
): GroupedItems {
  const byState = new Map<string, WorkItemView[]>();
  for (const state of states) byState.set(state.id, []);

  const stateless: WorkItemView[] = [];
  for (const item of items) {
    const bucket = item.stateId === null ? undefined : byState.get(item.stateId);
    if (bucket) bucket.push(item);
    else stateless.push(item);
  }

  return { byState, stateless };
}

/**
 * The optimistic half of a drag.
 *
 * `index` is a slot in the destination column *with the moved item removed* —
 * the same convention `workItem.move` uses server-side, so the predicted order
 * and the persisted order cannot disagree.
 */
export function applyMove(
  items: readonly WorkItemView[],
  id: string,
  stateId: string,
  index: number,
): WorkItemView[] {
  const moving = items.find((item) => item.id === id);
  if (!moving) return [...items];

  const rest = items.filter((item) => item.id !== id);
  const moved: WorkItemView = { ...moving, stateId };

  // Positions, within `rest`, of every item already in the destination column.
  const slots: number[] = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i]?.stateId === stateId) slots.push(i);
  }

  const clamped = Math.min(Math.max(index, 0), slots.length);
  let insertAt: number;
  if (slots.length === 0) {
    insertAt = rest.length;
  } else if (clamped === slots.length) {
    insertAt = (slots[slots.length - 1] ?? rest.length - 1) + 1;
  } else {
    insertAt = slots[clamped] ?? rest.length;
  }

  const next = [...rest];
  next.splice(insertAt, 0, moved);
  return next;
}

/* -------------------------------------------------------------------------- */
/* Formatting                                                                  */
/* -------------------------------------------------------------------------- */

/** `SW-142` — the identifier a person actually says out loud. */
export function identifierFor(projectKey: string, sequence: number): string {
  return `${projectKey}-${sequence}`;
}

const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const dateFormatWithYear = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
});

/**
 * `date` columns arrive as `YYYY-MM-DD`. Parsing that with `new Date(value)`
 * treats it as UTC midnight, which renders as the previous day for anyone west
 * of Greenwich — the classic off-by-one. Splitting the parts avoids it.
 */
function parseDateOnly(value: string): Date | null {
  const parts = value.split('-');
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
  return new Date(year, month - 1, day);
}

export function formatDate(value: string | null): string | null {
  if (!value) return null;
  const parsed = parseDateOnly(value);
  if (!parsed) return null;
  const sameYear = parsed.getFullYear() === new Date().getFullYear();
  return (sameYear ? dateFormat : dateFormatWithYear).format(parsed);
}

/** A target date in the past, on work that is still open. */
export function isOverdue(value: string | null, group: StateGroup | undefined): boolean {
  if (!value) return false;
  if (group === 'completed' || group === 'cancelled') return false;
  const parsed = parseDateOnly(value);
  if (!parsed) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return parsed.getTime() < today.getTime();
}
