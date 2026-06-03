import { AuthInfo, AuthRemover, ConfigAggregator, StateAggregator } from '@salesforce/core';
import { IPreviewStorage, PreviewOrgRecord } from '@salesforce/metadata-preview-core';
import { PreviewOrgConfig } from './previewOrgConfig';

/**
 * VS Code host implementation of {@link IPreviewStorage}. Stores credentials
 * via `@salesforce/core`'s `AuthInfo` (encrypted on disk) and per-org pipeline
 * state via {@link PreviewOrgConfig} files under `~/.sfdx/`.
 *
 * The implementation joins three on-disk sources for `list()`:
 *   1. `StateAggregator.orgs` — to discover which usernames are tagged as
 *      preview orgs (`isPreview === true`).
 *   2. `AuthInfo` — to fetch the credentials for each preview username.
 *   3. `PreviewOrgConfig` — to fetch the per-org pipeline metadata (sourceOrgId,
 *      isDeploymentDone, etc.).
 */
interface PreviewAuthFields {
  isPreview?: boolean;
}

export class VSCodePreviewStorage implements IPreviewStorage {
  async list(): Promise<PreviewOrgRecord[]> {
    await ConfigAggregator.clearInstance();
    const stateAgg = await StateAggregator.getInstance();
    const allOrgs = await stateAgg.orgs.readAll(true);
    const previewUsernames = allOrgs
      .filter(a => (a as unknown as PreviewAuthFields).isPreview === true)
      .map(a => a.username)
      .filter((u): u is string => !!u);

    const records: PreviewOrgRecord[] = [];
    for (const username of previewUsernames) {
      const record = await this.buildRecordForUsername(username);
      if (record) records.push(record);
    }
    return records;
  }

  async get(orgId: string): Promise<PreviewOrgRecord | undefined> {
    const all = await this.list();
    return all.find(r => r.orgId === orgId);
  }

  async save(record: PreviewOrgRecord): Promise<void> {
    // 1. Persist credentials via AuthInfo. `AuthInfo.create({ accessTokenOptions })`
    //    throws AuthInfoOverwriteError when an auth file for the username already
    //    exists on disk — which is the case for every save after the first
    //    (e.g. markPreviewOrgDirty on a file edit, or afterExecute persisting
    //    isDeploymentDone). Recover by loading the existing auth and updating it
    //    in place with the supplied token, so the freshest token wins and the
    //    update still succeeds instead of being swallowed as a warning.
    try {
      const auth = await AuthInfo.create({
        username: record.username,
        accessTokenOptions: {
          accessToken: record.accessToken,
          instanceUrl: record.instanceUrl
        }
      });
      await auth.save();
    } catch (error) {
      if (error instanceof Error && error.name === 'AuthInfoOverwriteError') {
        const auth = await AuthInfo.create({ username: record.username });
        await auth.save({
          accessToken: record.accessToken,
          instanceUrl: record.instanceUrl
        });
      } else {
        throw error;
      }
    }

    // 2. Tag the auth as a preview org so list() can discover it later.
    const stateAgg = await StateAggregator.getInstance();
    stateAgg.orgs.update(record.username, {
      isPreview: true
    } as unknown as Parameters<typeof stateAgg.orgs.update>[1]);
    await stateAgg.orgs.write(record.username);

    // 3. Persist the per-org pipeline metadata.
    const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(record.orgId));
    config.set('orgId', record.orgId);
    config.set('username', record.username);
    config.set('recordId', record.recordId);
    if (record.loginUrl !== undefined) config.set('loginUrl', record.loginUrl);
    if (record.userId !== undefined) config.set('userId', record.userId);
    if (record.sourceOrgId !== undefined) config.set('sourceOrgId', record.sourceOrgId);
    if (record.createdAt !== undefined) config.set('createdAt', record.createdAt);
    if (record.expiresAt !== undefined) config.set('expiresAt', record.expiresAt);
    if (record.isDeploymentDone !== undefined) config.set('isDeploymentDone', record.isDeploymentDone);
    if (record.isPermsetAssignmentDone !== undefined) {
      config.set('isPermsetAssignmentDone', record.isPermsetAssignmentDone);
    }
    await config.write();
  }

  async delete(orgId: string): Promise<void> {
    const record = await this.get(orgId);
    if (!record) return;

    // 1. Remove the auth file (clears username + token).
    try {
      const remover = await AuthRemover.create();
      await remover.removeAuth(record.username);
    } catch {
      // Tolerate missing auth — the on-disk files might already be gone.
    }

    // 2. Remove the per-org config file.
    const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(orgId));
    if (await config.exists()) {
      await config.unlink();
    }
  }

  private async buildRecordForUsername(username: string): Promise<PreviewOrgRecord | undefined> {
    let auth: AuthInfo;
    try {
      auth = await AuthInfo.create({ username });
    } catch {
      return undefined;
    }
    const fields = auth.getFields();
    const orgId = fields.orgId;
    if (!orgId) return undefined;

    const config = await PreviewOrgConfig.create(PreviewOrgConfig.getOptions(orgId));
    if (!(await config.exists())) return undefined;

    const accessToken = fields.accessToken;
    const instanceUrl = fields.instanceUrl;
    if (!accessToken || !instanceUrl) return undefined;

    // `recordId` is required for refresh-on-fetch (retrieve(recordId)). Legacy
    // records written before this field existed lack it — skip them so they are
    // recreated cleanly rather than driving a retrieve(undefined) call.
    const recordId = config.get('recordId');
    if (!recordId) return undefined;

    return {
      orgId,
      username,
      recordId,
      accessToken,
      instanceUrl,
      loginUrl: config.get('loginUrl'),
      userId: config.get('userId'),
      sourceOrgId: config.get('sourceOrgId'),
      createdAt: config.get('createdAt'),
      expiresAt: config.get('expiresAt'),
      isDeploymentDone: config.get('isDeploymentDone'),
      isPermsetAssignmentDone: config.get('isPermsetAssignmentDone')
    };
  }
}
