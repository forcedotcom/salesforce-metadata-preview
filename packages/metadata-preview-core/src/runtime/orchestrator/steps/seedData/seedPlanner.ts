import { SeedObject, SeedReference } from './seedTypes';

/** An optional lookup left empty on insert because setting it would close a cycle. A later pass can update it. */
export interface SeedDeferredReference {
  object: string;
  field: string;
  target: string;
}

export interface SeedPlan {
  /** Insert order: every object comes after the parents its insert-time lookups need. */
  order: string[];
  /** Per object, the lookups to set on insert. */
  insertReferences: Map<string, SeedReference[]>;
  /** Optional lookups skipped because they close a cycle (or point at their own object). */
  deferred: SeedDeferredReference[];
  /** Objects left out of `order`: in a required-lookup cycle, or requiring a dropped object. Sorted. */
  dropped: string[];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const byEdge = (
  a: { object: string; target: string; field: string },
  b: { object: string; target: string; field: string }
): number => cmp(a.object, b.object) || cmp(a.target, b.target) || cmp(a.field, b.field);

/**
 * Order objects parents-first. Port of data-seed's `TopologicalSorter`, with
 * one change: data-seed cuts whichever edge DFS meets first, but cutting a
 * required lookup leaves a child that can never insert. Here required edges are
 * never cut, and only optional lookups get dropped:
 *
 * 1. Every object on a cycle of required lookups, or with a required lookup to an
 *    object not in the set, is dropped (reported in `dropped`), then so is
 *    anything with a required lookup to a dropped object.
 * 2. Each optional edge child -> parent is kept only if it doesn't close a
 *    cycle (the parent doesn't already depend on the child). Otherwise it's
 *    recorded in `deferred` and the lookup stays empty on insert. Self-lookups
 *    are always deferred.
 *
 * Edges and ties are processed in sorted name order (code-unit, not locale), so the result does not
 * depend on input order.
 */
export function planSeedOrder(objects: SeedObject[]): SeedPlan {
  const names = new Set(objects.map(o => o.name));
  const allEdges = objects.flatMap(o => o.references.map(r => ({ ...r, object: o.name })));
  const edges = allEdges.filter(e => names.has(e.target)).sort(byEdge);

  const reaches = (graph: Map<string, Set<string>>, from: string, to: string): boolean => {
    const stack = [from];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (node === to) return true;
      if (seen.has(node)) continue;
      seen.add(node);
      stack.push(...(graph.get(node) ?? []));
    }
    return false;
  };

  const requiredGraph = new Map<string, Set<string>>([...names].map(n => [n, new Set<string>()]));
  for (const e of edges.filter(r => r.required)) requiredGraph.get(e.object)!.add(e.target);

  // An object is on a required cycle if one of its required parents leads back to it.
  const dropped = new Set<string>(
    [...names].filter(n => [...requiredGraph.get(n)!].some(parent => reaches(requiredGraph, parent, n)))
  );
  // A required lookup to an object outside the set can never be satisfied: same as a dropped parent.
  for (const e of allEdges) if (e.required && !names.has(e.target)) dropped.add(e.object);
  for (let grew = true; grew; ) {
    grew = false;
    for (const e of edges) {
      if (e.required && dropped.has(e.target) && !dropped.has(e.object)) {
        dropped.add(e.object);
        grew = true;
      }
    }
  }

  const kept = [...names].filter(n => !dropped.has(n)).sort();
  // child -> parents it must follow
  const dependsOn = new Map<string, Set<string>>(kept.map(n => [n, new Set<string>()]));
  const insertReferences = new Map<string, SeedReference[]>(kept.map(n => [n, []]));
  const deferred: SeedDeferredReference[] = [];

  // Required first, so optional edges are judged against the fixed required DAG.
  const live = edges.filter(e => !dropped.has(e.object) && !dropped.has(e.target));
  for (const edge of [...live.filter(e => e.required), ...live.filter(e => !e.required)]) {
    if (edge.object === edge.target || reaches(dependsOn, edge.target, edge.object)) {
      deferred.push({ object: edge.object, field: edge.field, target: edge.target });
      continue;
    }
    dependsOn.get(edge.object)!.add(edge.target);
    insertReferences.get(edge.object)!.push({ field: edge.field, target: edge.target, required: edge.required });
  }

  // Kahn's algorithm, sorted names as the tie-break so output is stable.
  const remaining = new Map([...dependsOn].map(([n, deps]) => [n, new Set(deps)]));
  const order: string[] = [];
  while (remaining.size > 0) {
    const ready = kept.filter(n => remaining.has(n) && remaining.get(n)!.size === 0);
    // Unreachable: edges are only added when they don't close a cycle.
    if (ready.length === 0) throw new Error('Cannot seed: dependency cycle in seed plan');
    for (const n of ready) {
      order.push(n);
      remaining.delete(n);
      for (const deps of remaining.values()) deps.delete(n);
    }
  }

  return { order, insertReferences, deferred, dropped: [...dropped].sort() };
}
