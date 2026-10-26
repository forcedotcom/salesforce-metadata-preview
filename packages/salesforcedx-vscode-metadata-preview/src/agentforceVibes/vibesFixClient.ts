import * as vscode from 'vscode';
import { randomUUID } from 'node:crypto';
import type { ILogger } from '@salesforce/metadata-preview-core';
import {
  AFV_EXTENSION_ID,
  AFV_SIDEBAR_COMMANDS,
  SUBMIT_PROMPT_COMMAND,
  SUBMIT_PROMPT_MIN_AFV_STABLE_VERSION,
  SUBMIT_PROMPT_MIN_AFV_VERSION,
  type SubmitPromptErrorCode,
  type SubmitPromptRequest,
  type SubmitPromptResult
} from './agentforceVibesApi';

/** Extension id stamped on every request for attribution. It grants nothing. */
export const CALLER_ID = 'salesforce.salesforcedx-vscode-metadata-preview';

/** Why a hand-off did not reach Agentforce Vibes (AFV). A low-cardinality enum, safe for telemetry. */
export type HandOffFailureReason =
  | 'not-installed' // AFV is not installed, or is disabled (VS Code reports both the same way)
  | 'too-old' // AFV is installed but predates the submitPrompt command
  | 'unavailable' // the command never appeared (AFV still starting)
  | 'unreachable' // the command exists but threw or timed out on every attempt
  | 'busy' // AFV kept answering BUSY
  | 'not-ready' // AFV kept answering NOT_READY (still starting or rebuilding its agent, or no default org)
  | 'rejected' // a terminal rejection code
  | 'unacknowledged' // the command returned nothing (a pre-contract AFV build)
  | 'unrecognized' // a result shape or version this client cannot read
  | 'cancelled'; // the caller cancelled before AFV accepted the request

/** What a hand-off did, in terms the UI and telemetry can use without parsing text. */
export type HandOffOutcome =
  | {
      delivered: true;
      conversationId?: string;
      /** True when the first attempt continued an existing conversation. */
      isContinuation: boolean;
      /** True when an evicted conversation was replaced by a fresh one. */
      freshRetry: boolean;
      attempts: number;
    }
  | {
      delivered: false;
      reason: HandOffFailureReason;
      /** Ready to show to the user as-is. */
      userMessage: string;
      rejectCode?: SubmitPromptErrorCode;
      deferReason?: 'BUSY' | 'NOT_READY';
      isContinuation: boolean;
      freshRetry: boolean;
      attempts: number;
    };

/** The text to hand off. Both fields are built by `buildFixRequest`. */
export interface HandOffPayload {
  prompt: string;
  context?: string;
}

export interface VibesFixClientOptions {
  /** Backoff (ms) between attempts; its length sets the retries after the first try. */
  retryBackoffMs?: readonly number[];
  /** Cap (ms) on one AFV command, so a command that never settles cannot wedge a hand-off. */
  commandTimeoutMs?: number;
  /** Total budget (ms) for one hand-off, retries included. */
  deadlineMs?: number;
  logger?: Pick<ILogger, 'debug' | 'warn'>;
}

type TransientMiss = {
  kind: 'retry';
  registered: boolean;
  detail: string;
  reason?: 'busy' | 'not-ready' | 'duplicate';
};

/** The result of one submit attempt, before the retry policy decides what to do with it. */
type Attempt =
  | { kind: 'delivered'; conversationId?: string }
  | TransientMiss
  | { kind: 'retry-fresh'; detail: string }
  | { kind: 'cancelled' }
  | { kind: 'stop'; reason: HandOffFailureReason; userMessage: string; rejectCode?: SubmitPromptErrorCode };

class CommandTimeoutError extends Error {}

const KNOWN_REJECT_CODES: readonly SubmitPromptErrorCode[] = [
  'EMPTY_PROMPT',
  'DUPLICATE',
  'CONVERSATION_NOT_FOUND',
  'CONVERSATION_EXPIRED',
  'UNKNOWN'
];

/** Shown under the disabled button, and on a click that finds the command missing from an old build. */
export const TOO_OLD_MESSAGE = `Agentforce Vibes needs to be updated to use Fix with Vibes. Update it to version ${SUBMIT_PROMPT_MIN_AFV_VERSION} or later (${SUBMIT_PROMPT_MIN_AFV_STABLE_VERSION} or later on the stable channel).`;

const MESSAGES = {
  notInstalled: 'Agentforce Vibes is not installed or is disabled. Install or enable it to use Fix with Vibes.',
  tooOld: TOO_OLD_MESSAGE,
  unavailable: 'Agentforce Vibes has not finished starting. Wait a moment, then try again.',
  unreachable: 'Agentforce Vibes could not be reached. Make sure it has finished starting, then try again.',
  busy: 'Agentforce Vibes is still working on another request in this conversation. Wait for it to finish, then try again.',
  notReady:
    'Agentforce Vibes is not ready yet. Make sure this project has a default org and Agentforce Vibes has finished starting, then try again.',
  unacknowledged: 'Agentforce Vibes did not confirm the request. Update the extensions and try again.',
  unrecognized:
    'Agentforce Vibes returned a response this extension does not recognize. Update the extensions and try again.',
  duplicate: 'Agentforce Vibes may already have received this request. Check the chat before sending it again.',
  rejected: (code: SubmitPromptErrorCode) =>
    `Agentforce Vibes could not run this request (${code}). Try again, or fix the errors yourself and re-run the preview.`,
  cancelled: 'The request to Agentforce Vibes was cancelled.'
} as const;

/** Parse the leading `major.minor.patch` of a version string, or undefined if it has none. */
const parseVersion = (version: unknown): [number, number, number] | undefined => {
  if (typeof version !== 'string') {
    return undefined;
  }
  const match = version.match(/^(\d+)\.(\d+)\.(\d+)/);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
};

/** True only when `version` parses and is strictly older than `minimum`. An unreadable version is not "older". */
export const isOlderThan = (version: unknown, minimum: string): boolean => {
  const actual = parseVersion(version);
  const floor = parseVersion(minimum);
  if (!actual || !floor) {
    return false;
  }
  for (let i = 0; i < 3; i++) {
    if (actual[i] !== floor[i]) {
      return actual[i] < floor[i];
    }
  }
  return false;
};

/**
 * What can be known about Agentforce Vibes without starting it. `usable` means it
 * is installed, enabled and not older than the first build with the command;
 * whether it has finished starting and is ready (a default org resolved) is only
 * found out by trying, so those states stay click-time notices. A disabled AFV is
 * invisible to `getExtension`, so it reads as `not-installed`.
 */
export type AfvAvailability = 'not-installed' | 'too-old' | 'usable';

/**
 * Synchronous, side-effect-free check used to shape the button before any click:
 * it never activates AFV or lists commands. An unreadable version counts as
 * `usable`, matching {@link isOlderThan}, so the click-time probe has the last word.
 */
export const getAfvAvailability = (): AfvAvailability => {
  const extension = vscode.extensions.getExtension(AFV_EXTENSION_ID);
  if (!extension) {
    return 'not-installed';
  }
  return isOlderThan(extension.packageJSON?.version, SUBMIT_PROMPT_MIN_AFV_VERSION) ? 'too-old' : 'usable';
};

/**
 * The leading `x.y.z` of the AFV version, else undefined. Only the three numbers are
 * returned, so nothing that follows them (a suffix) can reach telemetry: it is a
 * published version number, never user data.
 */
export const getAfvVersion = (): string | undefined => {
  const version: unknown = vscode.extensions.getExtension(AFV_EXTENSION_ID)?.packageJSON?.version;
  return parseVersion(version)?.join('.');
};

/**
 * Hands a prompt to Agentforce Vibes through its `agentforce.internal.submitPrompt`
 * command, which runs it as a real chat turn. This is the only place that knows
 * AFV exists; it never throws and never shows UI, so the caller decides how to
 * present an outcome.
 *
 * Delivery policy:
 *  - AFV is probed first (installed, active, command registered) so an absent or
 *    outdated AFV fails at once instead of burning the retry budget.
 *  - A transient miss (command not yet registered, a throw or timeout, a `deferred`
 *    result, or a `DUPLICATE` without a conversation id) is retried with a short
 *    backoff under ONE idempotency key, so a turn AFV durably queued on an earlier
 *    try is de-duplicated rather than run twice.
 *  - `CONVERSATION_NOT_FOUND` / `CONVERSATION_EXPIRED` mean the remembered
 *    conversation is gone: it is dropped and the request is retried once, as a
 *    fresh conversation under a NEW key (the old key would replay the rejection).
 *  - Any other rejection, an unacknowledged (`undefined`) result, an unknown
 *    shape, or a `deferred` reason other than `BUSY` and `NOT_READY` is terminal.
 *  - A caller's `AbortSignal` stops the hand-off before the next attempt, after a
 *    backoff, and just before the submit itself. A submit already sent cannot be
 *    recalled: if AFV accepted it, the outcome is still `delivered`.
 *
 * One conversation is kept per fix loop: the id AFV returns is sent back on the
 * next hand-off so the agent keeps its context. AFV owns the conversation (org
 * bound, fixed one hour lifetime), so a stale id self-heals as described above.
 */
export class VibesFixClient {
  private readonly retryBackoffMs: readonly number[];
  private readonly commandTimeoutMs: number;
  private readonly deadlineMs: number;
  private readonly logger?: Pick<ILogger, 'debug' | 'warn'>;

  /** The remembered AFV conversation, or undefined before the first accepted turn and after a reset. */
  private conversationId?: string;
  /** The source org the remembered conversation was started for. */
  private sourceOrgId?: string;
  /**
   * Bumped by {@link resetConversation}. A hand-off captures it at the start and
   * only adopts the id AFV returns if it is still current, so a reset that lands
   * mid-flight cannot be undone by a late accept.
   */
  private epoch = 0;
  /** Tail of the serialized hand-off chain, so overlapping calls reuse one conversation. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(options: VibesFixClientOptions = {}) {
    this.retryBackoffMs = options.retryBackoffMs ?? [400, 900];
    // Three attempts of (sidebar focus + submit) at 15 s each plus backoff stay inside the budget.
    this.commandTimeoutMs = options.commandTimeoutMs ?? 15_000;
    this.deadlineMs = options.deadlineMs ?? 105_000;
    this.logger = options.logger;
  }

  /** Whether the next hand-off will continue an existing conversation. */
  get hasConversation(): boolean {
    return this.conversationId !== undefined;
  }

  /** Forget the conversation so the next hand-off starts a new one. Call when a fix loop ends. */
  resetConversation(): void {
    this.conversationId = undefined;
    this.sourceOrgId = undefined;
    this.epoch++;
  }

  /**
   * Hand `payload` to AFV. Never throws. `sourceOrgId` scopes the remembered
   * conversation: any change of org drops it first, since AFV conversations are org
   * bound. That includes an org that becomes known or unknown, because the
   * conversation can no longer be shown to belong to the same org.
   * `signal` cancels the hand-off if it has not reached AFV yet.
   */
  handOff(payload: HandOffPayload, sourceOrgId?: string, signal?: AbortSignal): Promise<HandOffOutcome> {
    const run = this.chain.then(() => this.handOffExclusive(payload, sourceOrgId, signal));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async handOffExclusive(
    payload: HandOffPayload,
    sourceOrgId: string | undefined,
    signal: AbortSignal | undefined
  ): Promise<HandOffOutcome> {
    if (sourceOrgId !== this.sourceOrgId) {
      this.conversationId = undefined;
    }
    const epoch = this.epoch;
    const isContinuation = this.conversationId !== undefined;
    const deadline = Date.now() + this.deadlineMs;
    const maxAttempts = this.retryBackoffMs.length + 1;
    let requestId = randomUUID();
    let freshRetry = false;
    // The loop counter for the transient-retry budget. The one fresh retry is on top of
    // it, so {@link submitted} is what to report.
    let attempts = 0;
    const submitted = (): number => attempts + (freshRetry ? 1 : 0);
    let sawCommand = false;
    let last: TransientMiss | undefined;

    while (attempts < maxAttempts && Date.now() < deadline) {
      attempts++;
      let attempt = await this.attemptSubmit(payload, requestId, epoch, sourceOrgId, deadline, signal);

      if (attempt.kind === 'retry-fresh') {
        this.conversationId = undefined;
        if (!freshRetry) {
          freshRetry = true;
          // Attempt one was REJECTED, not queued, so its key would replay the same rejection.
          requestId = randomUUID();
          this.logger?.debug?.(`[VibesFix] conversation gone (${attempt.detail}); retrying once as a fresh request`);
          attempt = await this.attemptSubmit(payload, requestId, epoch, sourceOrgId, deadline, signal);
        }
        if (attempt.kind === 'retry-fresh') {
          return this.failed(
            'rejected',
            MESSAGES.rejected('CONVERSATION_NOT_FOUND'),
            { isContinuation, freshRetry, attempts: submitted() },
            { rejectCode: 'CONVERSATION_NOT_FOUND' }
          );
        }
      }

      if (attempt.kind === 'cancelled') {
        return this.failed('cancelled', MESSAGES.cancelled, { isContinuation, freshRetry, attempts: submitted() });
      }
      if (attempt.kind === 'delivered') {
        return {
          delivered: true,
          conversationId: attempt.conversationId,
          isContinuation,
          freshRetry,
          attempts: submitted()
        };
      }
      if (attempt.kind === 'stop') {
        return this.failed(
          attempt.reason,
          attempt.userMessage,
          { isContinuation, freshRetry, attempts: submitted() },
          { rejectCode: attempt.rejectCode }
        );
      }

      // A transient miss.
      sawCommand = sawCommand || attempt.registered;
      last = attempt;
      if (attempts < maxAttempts) {
        this.logger?.debug?.(`[VibesFix] attempt ${attempts}/${maxAttempts} missed (${attempt.detail}); retrying`);
        await this.delay(this.retryBackoffMs[attempts - 1], signal);
      }
    }

    const base = { isContinuation, freshRetry, attempts: submitted() };
    if (signal?.aborted) {
      return this.failed('cancelled', MESSAGES.cancelled, base);
    }
    this.logger?.warn?.(`[VibesFix] gave up after ${submitted()} attempt(s); last miss: ${last?.detail ?? 'deadline'}`);
    if (last?.reason === 'duplicate') {
      return this.failed('rejected', MESSAGES.duplicate, base, { rejectCode: 'DUPLICATE' });
    }
    if (last?.reason === 'busy') {
      return this.failed('busy', MESSAGES.busy, base, { deferReason: 'BUSY' });
    }
    if (last?.reason === 'not-ready') {
      return this.failed('not-ready', MESSAGES.notReady, base, { deferReason: 'NOT_READY' });
    }
    return sawCommand
      ? this.failed('unreachable', MESSAGES.unreachable, base)
      : this.failed('unavailable', MESSAGES.unavailable, base);
  }

  private failed(
    reason: HandOffFailureReason,
    userMessage: string,
    base: { isContinuation: boolean; freshRetry: boolean; attempts: number },
    extra: { rejectCode?: SubmitPromptErrorCode; deferReason?: 'BUSY' | 'NOT_READY' } = {}
  ): HandOffOutcome {
    return {
      delivered: false,
      reason,
      userMessage,
      ...(extra.rejectCode ? { rejectCode: extra.rejectCode } : {}),
      ...(extra.deferReason ? { deferReason: extra.deferReason } : {}),
      ...base
    };
  }

  /** One probe-and-submit attempt, classified for the retry policy. Neither sleeps nor shows UI. */
  private async attemptSubmit(
    payload: HandOffPayload,
    requestId: string,
    epoch: number,
    sourceOrgId: string | undefined,
    deadline: number,
    signal: AbortSignal | undefined
  ): Promise<Attempt> {
    if (signal?.aborted) {
      return { kind: 'cancelled' };
    }
    try {
      const extension = vscode.extensions.getExtension(AFV_EXTENSION_ID);
      if (!extension) {
        return { kind: 'stop', reason: 'not-installed', userMessage: MESSAGES.notInstalled };
      }
      if (!extension.isActive) {
        await this.withTimeout(extension.activate(), deadline, 'activate Agentforce Vibes');
      }

      const commands = await this.withTimeout(vscode.commands.getCommands(true), deadline, 'getCommands');
      if (!commands.includes(SUBMIT_PROMPT_COMMAND)) {
        if (isOlderThan(extension.packageJSON?.version, SUBMIT_PROMPT_MIN_AFV_VERSION)) {
          return { kind: 'stop', reason: 'too-old', userMessage: MESSAGES.tooOld };
        }
        // Possibly still activating: retryable, but flagged so an exhausted run says "unavailable".
        return { kind: 'retry', registered: false, detail: 'submitPrompt not registered' };
      }

      await this.focusSidebar(commands, deadline);
      if (Date.now() >= deadline) {
        return { kind: 'retry', registered: true, detail: 'deadline exceeded' };
      }
      // Starting AFV can take seconds, so check once more before the one step with a side effect.
      if (signal?.aborted) {
        return { kind: 'cancelled' };
      }

      const request: SubmitPromptRequest = {
        prompt: payload.prompt,
        requestId,
        callerId: CALLER_ID,
        ...(payload.context ? { context: payload.context } : {}),
        ...(this.conversationId ? { conversationId: this.conversationId } : {})
      };
      const result = await this.withTimeout(
        vscode.commands.executeCommand<SubmitPromptResult | undefined>(SUBMIT_PROMPT_COMMAND, request),
        deadline,
        SUBMIT_PROMPT_COMMAND
      );
      return this.classify(result, epoch, sourceOrgId);
    } catch (error) {
      this.logger?.warn?.(`[VibesFix] submit ${error instanceof CommandTimeoutError ? 'timed out' : 'threw'}`);
      return { kind: 'retry', registered: true, detail: 'submit threw or timed out' };
    }
  }

  private classify(result: SubmitPromptResult | undefined, epoch: number, sourceOrgId: string | undefined): Attempt {
    // Invoking the command proves nothing; an older build registered it as a void command.
    if (result === undefined || result === null) {
      return { kind: 'stop', reason: 'unacknowledged', userMessage: MESSAGES.unacknowledged };
    }
    // AFV raises `version` when it adds fields and never removes or reshapes one, so
    // every version from 1 up still has the shape read below.
    const version: unknown = typeof result === 'object' ? (result as { version?: unknown }).version : undefined;
    if (!(typeof version === 'number' && version >= 1)) {
      return { kind: 'stop', reason: 'unrecognized', userMessage: MESSAGES.unrecognized };
    }

    if (result.status === 'accepted') {
      if (this.isId(result.conversationId)) {
        this.remember(result.conversationId, epoch, sourceOrgId);
        return { kind: 'delivered', conversationId: result.conversationId };
      }
      // Accepted without an id: the turn ran, the next hand-off simply starts fresh.
      return { kind: 'delivered' };
    }

    if (result.status === 'deferred') {
      // A reason added after this contract was written: waiting will not change it, and
      // the user cannot act on "could not be reached", so stop and say what to do.
      if (result.reason !== 'BUSY' && result.reason !== 'NOT_READY') {
        return { kind: 'stop', reason: 'unrecognized', userMessage: MESSAGES.unrecognized };
      }
      return {
        kind: 'retry',
        registered: true,
        detail: `deferred: ${result.reason}`,
        reason: result.reason === 'BUSY' ? 'busy' : 'not-ready'
      };
    }

    if (result.status === 'rejected') {
      const code = KNOWN_REJECT_CODES.includes(result.code) ? result.code : 'UNKNOWN';
      if (code === 'DUPLICATE') {
        // With an echoed id the original WAS queued, so this counts as delivered. Without
        // one, the original is still being set up (AFV attaches the id once its new
        // conversation exists), so ask again under the same key rather than give up.
        if (this.isId(result.conversationId)) {
          this.remember(result.conversationId, epoch, sourceOrgId);
          return { kind: 'delivered', conversationId: result.conversationId };
        }
        return { kind: 'retry', registered: true, detail: 'duplicate: original still starting', reason: 'duplicate' };
      }
      if (code === 'CONVERSATION_NOT_FOUND' || code === 'CONVERSATION_EXPIRED') {
        return { kind: 'retry-fresh', detail: `rejected: ${code}` };
      }
      return { kind: 'stop', reason: 'rejected', userMessage: MESSAGES.rejected(code), rejectCode: code };
    }

    return { kind: 'stop', reason: 'unrecognized', userMessage: MESSAGES.unrecognized };
  }

  private isId(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0;
  }

  /** Adopt AFV's conversation id, unless a reset landed while the hand-off was in flight. */
  private remember(conversationId: string, epoch: number, sourceOrgId: string | undefined): void {
    if (this.epoch === epoch) {
      this.conversationId = conversationId;
      this.sourceOrgId = sourceOrgId;
    }
  }

  /** Reveal the AFV chat sidebar so its webview mounts. Best effort: a failure here is not a failure to submit. */
  private async focusSidebar(availableCommands: readonly string[], deadline: number): Promise<void> {
    for (const command of AFV_SIDEBAR_COMMANDS) {
      if (!availableCommands.includes(command) || Date.now() >= deadline) {
        continue;
      }
      try {
        await this.withTimeout(vscode.commands.executeCommand(command), deadline, command);
        return;
      } catch (error) {
        this.logger?.warn?.(
          `[VibesFix] could not focus the AFV sidebar via ${command} (${error instanceof CommandTimeoutError ? 'timeout' : 'error'})`
        );
      }
    }
  }

  /** Wait `ms`, or less if `signal` aborts first; the next attempt then sees the abort. */
  private delay(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise(resolve => {
      if (signal?.aborted) {
        resolve();
        return;
      }
      const onAbort = (): void => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /**
   * Race `work` against the per-command cap, also bounded by what is left of the
   * overall budget. Rejects with a labeled error on expiry, which the caller
   * classifies as transient. The timer is always cleared.
   */
  private withTimeout<T>(work: Thenable<T>, deadline: number, label: string): Promise<T> {
    const ms = Math.min(this.commandTimeoutMs, Math.max(1, deadline - Date.now()));
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new CommandTimeoutError(`${label} timed out after ${ms}ms`)), ms);
      Promise.resolve(work).then(
        value => {
          clearTimeout(timer);
          resolve(value);
        },
        error => {
          clearTimeout(timer);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      );
    });
  }
}
