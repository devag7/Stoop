/**
 * What `workItem.list` returns beside the items: who is on each, its labels,
 * how much talk and how many sub-tasks. Flat rows on the wire; every layout
 * wants them by item.
 */

export interface CardFacets {
  assignees: { userId: string; name: string; image: string | null }[];
  labels: { labelId: string; name: string; color: string | null }[];
  commentCount: number;
  subItemCount: number;
}

export interface BoardFacets {
  assignees: { workItemId: string; userId: string; name: string; image: string | null }[];
  itemLabels: { workItemId: string; labelId: string; name: string; color: string | null }[];
  commentCounts: { workItemId: string; count: number }[];
  subItemCounts: { workItemId: string; count: number }[];
}

export const NO_FACETS: CardFacets = {
  assignees: [],
  labels: [],
  commentCount: 0,
  subItemCount: 0,
};

/**
 * One pass over each flat array, rather than a filter per card: a column of
 * thirty items filtering four arrays each is a hundred and twenty passes on
 * every realtime event, and the board re-renders on all of them.
 */
export function indexFacets(facets: BoardFacets | undefined): Map<string, CardFacets> {
  const map = new Map<string, CardFacets>();
  const ensure = (id: string) => {
    const existing = map.get(id);
    if (existing) return existing;
    const created: CardFacets = { assignees: [], labels: [], commentCount: 0, subItemCount: 0 };
    map.set(id, created);
    return created;
  };

  for (const row of facets?.assignees ?? []) ensure(row.workItemId).assignees.push(row);
  for (const row of facets?.itemLabels ?? []) ensure(row.workItemId).labels.push(row);
  for (const row of facets?.commentCounts ?? []) ensure(row.workItemId).commentCount = row.count;
  for (const row of facets?.subItemCounts ?? []) ensure(row.workItemId).subItemCount = row.count;

  return map;
}
