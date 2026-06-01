import { Connection } from '@salesforce/core';
import { IUIService } from '../../../sdk/uiService';
import { ILogger } from '../../../sdk/logger';
import { IPreviewStorage, PreviewOrgRecord } from '../../../sdk/previewStorage';
import { IProjectFiles } from '../../../sdk/projectFiles';
import { StepConfigMap } from './setupStepConfig';

/**
 * Result of a setup step execution
 */
export interface SetupStepResult {
  success: boolean;
  message?: string;
  error?: unknown;
  data?: any;
}

/**
 * Shared context passed between setup steps.
 *
 * Phase 4c: replaces `org: Org` with `connection: Connection` + `record:
 * PreviewOrgRecord`, and threads `storage` + `projectFiles` so steps don't
 * have to receive them through their own constructors.
 */
export interface SetupContext {
  /** The connection to the preview org being set up. Set by GetOrCreateOrgStep. */
  connection?: Connection;

  /** The persisted preview-org record. Set by GetOrCreateOrgStep. */
  record?: PreviewOrgRecord;

  /** Whether to assign permission sets */
  assignPermsets: boolean;

  /** UI service for user interactions */
  uiService: IUIService;

  /** Engine-scoped structured logger; steps tag it via `logger.child(name)`. */
  logger: ILogger;

  /** Storage for preview-org records (credentials + state). */
  storage: IPreviewStorage;

  /** Project shape access (source paths to deploy, permission sets to assign). */
  projectFiles: IProjectFiles;

  /** Results from previously executed steps */
  results: Map<string, SetupStepResult>;

  /** Configuration for individual steps */
  stepConfigs?: StepConfigMap;
}
