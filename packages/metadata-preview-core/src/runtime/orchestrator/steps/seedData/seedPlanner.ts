import { SeedObject, SeedReference } from './seedTypes';

export interface SeedPlan {
  /** Insert order: every object comes after the parents its insert-time lookups need. */
  order: string[];
  /** Per object, the lookups to set on insert. */
  insertReferences: Map<string, SeedReference[]>;
  /** Objects left out of `order` because a required lookup of theirs closes a cycle. */
  dropped: string[];
}

/**
 * Order objects parents-first. Port of data-seed's `TopologicalSorter`, with
 * one change: data-seed cuts whichever edge DFS meets first, but cutting a
 * required lookup leaves a child that can never insert. Here required edges are
 * never cut, and only optional lookups get dropped:
 *
 * 1. Required edges alone should form a DAG; an object whose required lookup
 *    closes a cycle is dropped from the plan (reported in `dropped`).
 * 2. Each optional edge child -> parent is kept only if it doesn't close a
 *    cycle (the parent doesn't already depend on the child). Otherwise it's
 *    dropped and the lookup stays empty. Self-lookups are always dropped.
 */
export function planSeedOrder(objects: SeedObject[]): SeedPlan {
  const names = objects.map(o => o.name);
  // child -> parents it must follow
  const dependsOn = new Map<string, Set<string>>(names.map(n => [n, new Set<string>()]));
  const insertReferences = new Map<string, SeedReference[]>(names.map(n => [n, []]));

  const dropped = new Set<string>();

  const reaches = (from: string, to: string): boolean => {
    const stack = [from];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (node === to) return true;
      if (seen.has(node)) continue;
      seen.add(node);
      stack.push(...(dependsOn.get(node) ?? []));
    }
    return false;
  };

  const edges = objects.flatMap(o => o.references.map(r => ({ ...r, object: o.name })));
  // Required first, so optional edges are judged against the fixed required DAG.
  edges.sort((a, b) => Number(b.required) - Number(a.required));

  for (const edge of edges) {
    if (!dependsOn.has(edge.target)) continue;
    const closesCycle = edge.object === edge.target || reaches(edge.target, edge.object);
    if (closesCycle) {
      if (edge.required) {
        dropped.add(edge.object);
      }
      continue;
    }
    dependsOn.get(edge.object)!.add(edge.target);
    insertReferences.get(edge.object)!.push({ field: edge.field, target: edge.target, required: edge.required });
  }

  // Kahn's algorithm, keeping input order as the tie-break so output is stable.
  const remaining = new Map([...dependsOn].map(([n, deps]) => [n, new Set(deps)]));
  const order: string[] = [];
  while (remaining.size > 0) {
    const ready = names.filter(n => remaining.has(n) && remaining.get(n)!.size === 0);
    // Unreachable: edges are only added when they don't close a cycle.
    if (ready.length === 0) throw new Error('Cannot seed: dependency cycle in seed plan');
    for (const n of ready) {
      order.push(n);
      remaining.delete(n);
      for (const deps of remaining.values()) deps.delete(n);
    }
  }

  return { order: order.filter(n => !dropped.has(n)), insertReferences, dropped: [...dropped] };
}
