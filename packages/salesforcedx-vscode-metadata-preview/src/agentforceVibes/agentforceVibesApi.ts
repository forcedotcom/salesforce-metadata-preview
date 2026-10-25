/**
 * The `agentforce.internal.submitPrompt` contract, copied from Agentforce Vibes'
 * (AFV) `packages/agentforce-vibes-api/src/index.ts` as of AFV v4.40.1. That
 * package is private to the AFV repo and not published, so it cannot be a
 * dependency; the Metadata Visualizer vendors it the same way. The types erase at
 * build time and cannot prove which AFV build is installed, so callers must treat
 * every result as untrusted at runtime (see `vibesFixClient.ts`).
 *
 * The command ships from AFV v4.39.1 (pre-release) and v4.40.0 (stable). AFV
 * raises the result's `version` when it adds a field and never removes or
 * reshapes one, so callers accept any `version >= 1`; a field added later is
 * simply absent here until this copy is refreshed.
 *
 * The constants after the types are this extension's own, not part of the contract.
 */

/** A request to start an AFV turn, optionally continuing a dedicated external-submit conversation. */
export interface SubmitPromptRequest {
  /** The instruction shown in the chat bubble and sent to the model. */
  readonly prompt: string;
  /** The caller's own extension id, carried for attribution only; it grants nothing. */
  readonly callerId?: string;
  /** Caller-minted idempotency and stream-correlation key for this turn. */
  readonly requestId: string;
  /** Silent context folded into the model message only; never shown in the bubble, never persisted. */
  readonly context?: string;
  /** Existing dedicated external-submit conversation to continue; omitted creates a fresh one. */
  readonly conversationId?: string;
}

/** Why a submit was rejected. Transient back-pressure is a `deferred` outcome, not a rejection. */
export type SubmitPromptErrorCode =
  | 'EMPTY_PROMPT'
  | 'DUPLICATE'
  | 'CONVERSATION_NOT_FOUND'
  | 'CONVERSATION_EXPIRED'
  | 'UNKNOWN';

/** The discriminated outcome returned by the command: accepted, transiently deferred, or rejected. */
export type SubmitPromptResult =
  | { readonly version: 1; readonly status: 'accepted'; readonly conversationId: string }
  | { readonly version: 1; readonly status: 'deferred'; readonly reason: 'BUSY' | 'NOT_READY' }
  | {
      readonly version: 1;
      readonly status: 'rejected';
      readonly code: SubmitPromptErrorCode;
      readonly detail?: string;
      /** Echoed only on `DUPLICATE`: the conversation the in-flight original is bound to. */
      readonly conversationId?: string;
    };

/** Extension id of Agentforce Vibes, the provider of {@link SUBMIT_PROMPT_COMMAND}. */
export const AFV_EXTENSION_ID = 'salesforce.salesforcedx-einstein-gpt';

/** The AFV command that submits a prompt and runs it as a real chat turn. */
export const SUBMIT_PROMPT_COMMAND = 'agentforce.internal.submitPrompt';

/** First AFV release that registers {@link SUBMIT_PROMPT_COMMAND}. */
export const SUBMIT_PROMPT_MIN_AFV_VERSION = '4.39.1';

/** First AFV release on the stable channel that registers {@link SUBMIT_PROMPT_COMMAND} (4.39.1 is pre-release only). */
export const SUBMIT_PROMPT_MIN_AFV_STABLE_VERSION = '4.40.0';

/**
 * Commands that reveal the AFV chat sidebar so its webview mounts before a turn
 * is submitted. Tried in order; the first one that is registered is used.
 */
export const AFV_SIDEBAR_COMMANDS: readonly string[] = [
  'agentic-chat.SidebarProvider.focus',
  'workbench.view.extension.agentic-chat'
];
