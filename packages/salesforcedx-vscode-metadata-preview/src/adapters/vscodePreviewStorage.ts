import { readdir } from 'node:fs/promises';
import { Global } from '@salesforce/core';
import { IPreviewStorage, PreviewOrgRecord } from '@salesforce/metadata-preview-core';
import { PreviewOrgConfig } from './previewOrgConfig';

const CONFIG_SUFFIX = '.preview.json';

/**
 * VS Code host implementation of {@link IPreviewStorage}. Persists only
 * non-credential metadata to {@link PreviewOrgConfig} files under `~/.sfdx/`
 * (`<orgId>.preview.json`). No access token is ever written: the live token is
 * re-minted in memory via `retrieve(recordId)` on each reuse, so this store
 * holds zero credentials and never touches `AuthInfo`.
 */
export class VSCodePreviewStorage implements IPreviewStorage {
  async list(): Promise<PreviewOrgRecord[]> {
    let entries: string[];
    try {
      entries = await readdir(Global.SFDX_DIR);
    } catch {
      return [];
    }

    const orgIds = entries
      .filter(name => name.endsWith(CONFIG_SUFFIX))
      .map(name => name.slice(0, -CONFIG_SUFFIX.length));

    const records: PreviewOrgRecord[] = [];
    for (const orgId of orgIds) {
      const record = await this.loadRecord(orgId);
      if (record) records.push(record);
    }
    return records;
  }

  async get(orgId: string): Promise<PreviewOrgRecord | undefined> {
    return this.loadRecord(orgId);
  }

  async save(record: PreviewOrgRecord): Promise<void> {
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
    // Persist the destructive-diff baseline (the {fullName,type} set the last
    // deploy pushed) so the next deploy can detect components removed from source.
    if (record.deployedComponents !== undefined) {
      config.set('deployedComponents', record.deployedComponents);
    }
    await config.write();
  }

  async delete(orgId: string): Promise<void> {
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

    return {
      orgId: config.get('orgId') ?? orgId,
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
      isPermsetAssignmentDone: config.get('isPermsetAssignmentDone'),
      deployedComponents: config.get('deployedComponents')
    };
  }
}
