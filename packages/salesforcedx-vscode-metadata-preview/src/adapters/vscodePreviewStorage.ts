import { readdir } from 'node:fs/promises';
import { Global } from '@salesforce/core';
import { ILogger, IPreviewStorage, PreviewOrgRecord } from '@salesforce/metadata-preview-core';
import { PreviewOrgConfig } from './previewOrgConfig';

const CONFIG_SUFFIX = '.preview.json';

/** A Salesforce org id (15 or 18 chars). The id becomes a file name under `~/.sfdx/`, so nothing else is accepted. */
const ORG_ID_RE = /^00D(?:[a-zA-Z0-9]{12}|[a-zA-Z0-9]{15})$/;

/**
 * VS Code host implementation of {@link IPreviewStorage}. Persists only
 * non-credential metadata to {@link PreviewOrgConfig} files under `~/.sfdx/`
 * (`<orgId>.preview.json`). No access token is ever written: the live token is
 * re-minted in memory via `retrieve(recordId)` on each reuse, so this store
 * holds zero credentials and never touches `AuthInfo`.
 */
export class VSCodePreviewStorage implements IPreviewStorage {
  constructor(private readonly logger?: ILogger) {}

  /** True for a valid org id; otherwise warns (once per call) and returns false. */
  private validOrgId(orgId: unknown, where: string): orgId is string {
    if (typeof orgId === 'string' && ORG_ID_RE.test(orgId)) return true;
    this.logger?.warn(`Ignoring invalid org id in preview storage (${where})`);
    return false;
  }

  async list(): Promise<PreviewOrgRecord[]> {
    let entries: string[];
    try {
      entries = await readdir(Global.SFDX_DIR);
    } catch {
      return [];
    }

    const orgIds = entries
      .filter(name => name.endsWith(CONFIG_SUFFIX))
      .map(name => name.slice(0, -CONFIG_SUFFIX.length))
      .filter(orgId => this.validOrgId(orgId, 'list'));

    const records: PreviewOrgRecord[] = [];
    for (const orgId of orgIds) {
      const record = await this.loadRecord(orgId);
      if (record) records.push(record);
    }
    return records;
  }

  async get(orgId: string): Promise<PreviewOrgRecord | undefined> {
    if (!this.validOrgId(orgId, 'get')) return undefined;
    return this.loadRecord(orgId);
  }

  async save(record: PreviewOrgRecord): Promise<void> {
    // Throw (not a silent return) so the caller never believes an invalid record was persisted.
    if (!this.validOrgId(record.orgId, 'save')) throw new Error('Refusing to save preview record: invalid org id');
    const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(record.orgId));
    config.set('orgId', record.orgId);
    config.set('username', record.username);
    config.set('recordId', record.recordId);
    config.set('instanceUrl', record.instanceUrl);
    if (record.loginUrl !== undefined) config.set('loginUrl', record.loginUrl);
    if (record.userId !== undefined) config.set('userId', record.userId);
    if (record.sourceOrgId !== undefined) config.set('sourceOrgId', record.sourceOrgId);
    if (record.projectId !== undefined) config.set('projectId', record.projectId);
    if (record.createdAt !== undefined) config.set('createdAt', record.createdAt);
    if (record.expiresAt !== undefined) config.set('expiresAt', record.expiresAt);
    if (record.isDeploymentDone !== undefined) config.set('isDeploymentDone', record.isDeploymentDone);
    if (record.isPermsetAssignmentDone !== undefined) {
      config.set('isPermsetAssignmentDone', record.isPermsetAssignmentDone);
    }
    await config.write();
  }

  async delete(orgId: string): Promise<void> {
    if (!this.validOrgId(orgId, 'delete')) return;
    const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(orgId));
    if (await config.exists()) {
      await config.unlink();
    }
  }

  private async loadRecord(orgId: string): Promise<PreviewOrgRecord | undefined> {
    const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(orgId));
    if (!(await config.exists())) return undefined;

    // recordId is required for refresh-on-fetch; skip records without it so they
    // get recreated cleanly rather than driving a retrieve(undefined) call.
    const recordId = config.get('recordId');
    if (!recordId) return undefined;

    const username = config.get('username');
    const instanceUrl = config.get('instanceUrl');
    if (!username || !instanceUrl) return undefined;

    // The stored orgId is read from disk; a tampered value must not reach the plan files.
    // Not compared to the file name: a copied or renamed file would return another org's record.
    // Unrealistic, it needs a manual file copy or rename.
    const storedOrgId = config.get('orgId') ?? orgId;
    if (!this.validOrgId(storedOrgId, 'load')) return undefined;

    return {
      orgId: storedOrgId,
      username,
      recordId,
      instanceUrl,
      loginUrl: config.get('loginUrl'),
      userId: config.get('userId'),
      sourceOrgId: config.get('sourceOrgId'),
      projectId: config.get('projectId'),
      createdAt: config.get('createdAt'),
      expiresAt: config.get('expiresAt'),
      isDeploymentDone: config.get('isDeploymentDone'),
      isPermsetAssignmentDone: config.get('isPermsetAssignmentDone')
    };
  }
}
