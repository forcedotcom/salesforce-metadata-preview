import { Connection } from '@salesforce/core';
import { IUIService } from '../../../sdk/uiService';
import { ILogger } from '../../../sdk/logger';
import { IPreviewStorage, PreviewOrgRecord } from '../../../sdk/previewStorage';
import { IProjectFiles } from '../../../sdk/projectFiles';
import { StepConfigMap } from './setupStepConfig';
import { StagePlanner } from '../stagePlanner';

/**
 * Coarse, per-step result category. A step reports it via `result.telemetry`
 * so the orchestrator can learn what really happened without knowing step
 * internals. Currently NOT emitted to telemetry; wired in a follow-up.
 */
export type StepOutcome = 'success' | 'partial' | 'failed' | 'skipped';

export const isStepOutcome = (value: unknown): value is StepOutcome =>
  value === 'success' || value === 'partial' || value === 'failed' || value === 'skipped';

/**
 * Telemetry hints a step can attach to its result. The orchestrator resolves
 * them but does not emit them yet (wired in a follow-up). Never put file names,
 * paths, usernames, emails, or content here.
 */
export interface SetupStepTelemetry {
  /**
   * Finer-grained outcome than `success`. Use it when a step always returns
   * `success: true` (best-effort steps) but wants to report what really
   * happened. Defaults to the success/failed status when absent.
   */
  outcome?: StepOutcome;
}

/**
 * Result of a setup step execution
 */
export interface SetupStepResult {
  success: boolean;
  message?: string;
  error?: unknown;
  data?: any;
  /** Optional telemetry hints for the orchestrator's per-step event. */
  telemetry?: SetupStepTelemetry;
  /**
   * Optional human-readable diagnostic chain a step can surface alongside its
   * `message`, ONE entry per line. Unlike `error` (the raw capture, kept for
   * telemetry/routing) these are formatted, display-safe strings (e.g. a deploy
   * component-failure summary, one entry per failing component) — never a raw JS
   * stack, never `"[object Object]"`.
   */
  detail?: string[];
  /**
   * Signals that the failure is a user-code error an agent can repair by editing
   * source (deploy component failures) — as opposed to a preview-org lifecycle
   * failure (expiry, ineligibility, transient unavailability). Only failure
   * results set this; success results and non-repairable failures leave it unset.
   */
  fixable?: boolean;
}

/**
 * Shared context threaded through the setup steps. Carries the preview-org
 * connection + record, the host services (storage, project files, UI, logger),
 * and per-step config, so steps don't take their own constructor dependencies.
 */
export interface SetupContext {
  /** The connection to the preview org being set up. Set by GetOrCreateOrgStep. */
  connection?: Connection;

  /** The persisted preview-org record. Set by GetOrCreateOrgStep. */
  record?: PreviewOrgRecord;

  /**
   * The source (sandbox) org id, captured by GetOrCreateOrgStep the moment it
   * resolves — BEFORE a preview org is provisioned. Unlike `record.sourceOrgId`
   * (set only once an org is created/reused), this survives a PRE-org failure, so
   * the orchestrator can stamp the source org onto a failed run's telemetry.
   */
  sourceOrgId?: string;

  /** Whether to assign permission sets */
  assignPermsets: boolean;

  /** UI service for user interactions */
  uiService: IUIService;

  /** Engine-scoped structured logger; steps tag it via `logger.child(name)`. */
  logger: ILogger;

  /** Storage for preview-org records (per-org pipeline state; no credentials). */
  storage: IPreviewStorage;

  /** Project shape access (source paths to deploy, permission sets to assign). */
  projectFiles: IProjectFiles;

  /** Results of the steps run so far, keyed by step name. */
  results: Map<string, SetupStepResult>;

  /** Configuration for individual steps */
  stepConfigs?: StepConfigMap;

  /**
   * Attempted deploy component count, stamped by the deploy step the moment its
   * ComponentSet is built — BEFORE the server round-trip. Lets the orchestrator
   * emit a deploy-scale bucket even for a no-response deploy failure (timeout /
   * transport / auth), where no DeployResult (and thus no `numberComponentsTotal`)
   * ever comes back. A plain count only; never a path, name, or identifier.
   */
  deployComponentCount?: number;

  /**
   * Dynamic "Stage N of M" planner. Steps emit their progress stage through it
   * (deploy/perms when they execute); the org step seeds it once the record is
   * resolved. Optional so non-orchestrated callers don't need one.
   */
  stagePlanner?: StagePlanner;
}
