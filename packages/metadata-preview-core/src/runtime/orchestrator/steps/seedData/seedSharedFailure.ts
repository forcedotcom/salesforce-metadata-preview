import { SeedRowFailure } from './seedWriter';
import { isTransientError } from './seedWriter';
import { SkippedObject } from './seedTypes';
import { normalizeFlowLabel } from './seedUsageExtractors';

/** A piece of customer code a write error points at. */
export interface FailingComponent {
  kind: 'trigger' | 'class' | 'flow';
  name: string;
}

/** What a message names, before it is looked up in the scanned project. */
export type FailingRef =
  | { kind: 'trigger'; name: string }
  /** Dotted frame segments (`Outer.Inner`, `ns.Svc`): each is tried on its own. */
  | { kind: 'class'; names: string[] }
  | { kind: 'flowLabel'; label: string };

const TRIGGER_STATUS = 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY';
const FLOW_STATUS = 'CANNOT_EXECUTE_FLOW_TRIGGER';

// Quote characters seen around names: " ' and the curly pairs.
const Q = '["\'\\u201C\\u201D\\u2018\\u2019]';
const ID = '[A-Za-z][A-Za-z0-9_]*';
// A name as written: `Name` or `ns.Name`. Looked up whole, then by its last segment.
const NAME = `(${ID}(?:\\.${ID})?)`;
const EVENT = '(?:Before|After)(?:Insert|Update|Delete|Undelete)';

const TRIGGER_PATTERNS: RegExp[] = [
  // "Trigger.CarTrigger: line 4, column 1"
  new RegExp(`\\bTrigger\\.${NAME}: line \\d+`),
  // "Apex trigger CarTrigger caused an unexpected exception"
  new RegExp(`\\bApex trigger ${NAME} caused an unexpected exception`, 'i'),
  // "CarTrigger: execution of BeforeInsert", at the start, after "CODE:" or after "first error: CODE, "
  new RegExp(`(?:^|[:,]\\s*)${NAME}: execution of ${EVENT}\\b`),
  // "ADM_WorkTrigger: System.LimitException: Too many query rows: 50001"
  new RegExp(`(?:^|[:,]\\s*)${NAME}: System\\.\\w*Exception\\b`)
];
// "Class.CarService.run: line 12, column 3" / "Class.Outer.Inner.run: line 3". Every frame counts.
const CLASS_FRAME = new RegExp(`\\bClass\\.((?:${ID}\\.)+${ID}): line \\d+`, 'g');
const FLOW_LABEL_PATTERNS: RegExp[] = [
  // "because the "My Flow" process failed"
  new RegExp(`\\bthe ${Q}([^"\\u201C\\u201D]+?)${Q} process failed`, 'i'),
  // "an error occurred in the process "My Flow.""
  new RegExp(`\\bin the process ${Q}([^"\\u201C\\u201D]+?)${Q}`, 'i')
];

/**
 * What an error names, by status code. Trigger and class patterns run only for
 * CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY, flow patterns only for CANNOT_EXECUTE_FLOW_TRIGGER.
 * Anything else (validation, locks, unknown code) names nothing.
 */
export function parseFailingRefs(message: string, statusCode: string | undefined): FailingRef[] {
  const refs: FailingRef[] = [];
  if (statusCode === TRIGGER_STATUS) {
    for (const re of TRIGGER_PATTERNS) {
      const name = message.match(re)?.[1];
      if (name) {
        refs.push({ kind: 'trigger', name });
        break;
      }
    }
    for (const frame of message.matchAll(CLASS_FRAME)) {
      // The last segment is the method.
      const names = frame[1].split('.').slice(0, -1);
      if (names.length > 0) refs.push({ kind: 'class', names });
    }
  } else if (statusCode === FLOW_STATUS) {
    const text = message.replace(/<[^<>]*>/g, '');
    for (const re of FLOW_LABEL_PATTERNS) {
      const label = text.match(re)?.[1]?.replace(/\.$/, '');
      if (label && normalizeFlowLabel(label)) {
        refs.push({ kind: 'flowLabel', label });
        break;
      }
    }
  }
  return refs;
}

export interface SharedFailureInput {
  /** The object whose rows failed, and its failures. */
  object: string;
  failures: readonly SeedRowFailure[];
  /** Objects still to come in this run (not yet inserted). */
  pending: readonly string[];
  /** Scanner map: lowercased component name -> objects it runs on. */
  components: ReadonlyMap<string, ReadonlySet<string>>;
  /** Scanner map: normalized flow label -> lowercased flow API names. */
  flowLabels: ReadonlyMap<string, ReadonlySet<string>>;
  /** Scanner map: which components are triggers or flows. Without it the fallback below is off. */
  componentKinds?: ReadonlyMap<string, 'trigger' | 'flow'>;
}

/** The scanned components a ref resolves to, with the objects each runs on. */
function resolve(
  ref: FailingRef,
  input: SharedFailureInput
): Array<{ component: FailingComponent; runsOn: ReadonlySet<string> }> {
  const lookup = (name: string) => input.components.get(name.toLowerCase());
  const found: Array<{ component: FailingComponent; runsOn: ReadonlySet<string> }> = [];
  if (ref.kind === 'trigger') {
    // As written first; the last segment only when the whole is unknown.
    const last = ref.name.split('.').pop()!;
    const runsOn = lookup(ref.name) ?? lookup(last);
    if (runsOn) found.push({ component: { kind: 'trigger', name: ref.name }, runsOn });
  } else if (ref.kind === 'class') {
    for (const name of ref.names) {
      const runsOn = lookup(name);
      if (runsOn) found.push({ component: { kind: 'class', name }, runsOn });
    }
  } else {
    for (const api of input.flowLabels.get(normalizeFlowLabel(ref.label)) ?? []) {
      const runsOn = lookup(api);
      if (runsOn) found.push({ component: { kind: 'flow', name: api }, runsOn });
    }
  }
  return found;
}

/**
 * Fallback for when the error text is not English or not in a known format: the
 * status code says a trigger (or a flow) failed, but no name could be read from the
 * message. Treat every scanned trigger (or flow) that runs on the failed object as
 * the cause. May skip more than needed. The failed object itself is never skipped.
 */
function sharedByStatus(
  input: SharedFailureInput,
  code: string | undefined
): { components: FailingComponent[]; skipped: Map<string, SkippedObject> } | undefined {
  const kind = code === TRIGGER_STATUS ? 'trigger' : code === FLOW_STATUS ? 'flow' : undefined;
  if (!kind || !input.componentKinds) return undefined;
  const failed = input.object.toLowerCase();
  const components: FailingComponent[] = [];
  const skipped = new Map<string, SkippedObject>();
  for (const [name, objects] of input.components) {
    const runsOn = new Set([...objects].map(o => o.toLowerCase()));
    if (input.componentKinds.get(name) !== kind || !runsOn.has(failed)) continue;
    let hit = false;
    for (const object of input.pending) {
      if (object.toLowerCase() === failed || !runsOn.has(object.toLowerCase())) continue;
      hit = true;
      if (!skipped.has(object))
        skipped.set(object, {
          object,
          reason: `shared-failure with ${kind} ${name} (assumed: error text not recognized)`
        });
    }
    if (hit) components.push({ kind, name });
  }
  return { components, skipped };
}

/**
 * Objects to skip because a non-transient failure names customer code that also
 * runs on them. Only objects in `pending` can be skipped; the failed object itself
 * and anything already written are left alone. Undefined when the component is not in
 * the scanned project or runs on no other pending object. When the message names no
 * component at all, {@link sharedByStatus} decides from the status code and the scan.
 */
export function findSharedFailure(
  input: SharedFailureInput
): { components: FailingComponent[]; skipped: SkippedObject[] } | undefined {
  for (const failure of input.failures) {
    if (isTransientError(failure.code, failure.message)) continue;
    const components: FailingComponent[] = [];
    const skipped = new Map<string, SkippedObject>();
    const refs = parseFailingRefs(failure.message, failure.code);
    if (refs.length === 0) {
      const byStatus = sharedByStatus(input, failure.code);
      if (byStatus && byStatus.skipped.size > 0)
        return { components: byStatus.components, skipped: [...byStatus.skipped.values()] };
      continue;
    }
    for (const ref of refs) {
      for (const { component, runsOn } of resolve(ref, input)) {
        const others = new Set([...runsOn].map(o => o.toLowerCase()));
        let hit = false;
        for (const object of input.pending) {
          if (object === input.object || !others.has(object.toLowerCase())) continue;
          hit = true;
          if (!skipped.has(object))
            skipped.set(object, { object, reason: `shared-failure with ${component.kind} ${component.name}` });
        }
        if (hit) components.push(component);
      }
    }
    if (skipped.size > 0) return { components, skipped: [...skipped.values()] };
  }
  return undefined;
}
