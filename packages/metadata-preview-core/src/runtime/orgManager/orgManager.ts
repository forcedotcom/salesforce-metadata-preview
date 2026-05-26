import { Connection, Org } from '@salesforce/core';
import { IPlatformContext, ILogger, IPreviewOrgStore, ISourceOrgResolver, PreviewOrgMetadata } from '../../sdk';
import { createOrg } from './createOrg';
import { PreviewOrgLoader } from './previewOrgLoader';

/**
 * Manages preview org lifecycle in a host-agnostic way.
 * All platform-specific operations go through the injected platform context.
 */
export class OrgManager {
  private readonly logger: ILogger;
  private readonly previewOrgStore: IPreviewOrgStore;
  private readonly sourceOrgResolver: ISourceOrgResolver;
  private readonly previewOrgLoader: PreviewOrgLoader;

  constructor(platform: IPlatformContext, previewOrgLoader: PreviewOrgLoader) {
    this.logger = platform.logger;
    this.previewOrgStore = platform.previewOrgStore;
    this.sourceOrgResolver = platform.sourceOrgResolver;
    this.previewOrgLoader = previewOrgLoader;
  }

  /**
   * Get or create a preview org, returning a live Org object and its ID.
   * Raw credentials are never surfaced to callers.
   */
  async getOrCreatePreviewOrg(sourceConnection: Connection): Promise<{ org: Org; orgId: string } | undefined> {
    const sourceOrgId = sourceConnection.getAuthInfoFields().orgId;
    if (!sourceOrgId) {
      throw new Error('Source org ID not found in connection');
    }

    const metadata = await this.findPreviewOrgForSource(sourceOrgId);

    if (metadata) {
      if (!metadata.recordId) {
        this.logger.info('Found preview org without recordId, cleaning up');
        await this.previewOrgStore.delete(metadata.orgId);
      } else {
        this.logger.info('Reusing existing preview org');

        let lastError: unknown;
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            const org = await this.previewOrgLoader.load(metadata.recordId, sourceConnection);
            if (attempt > 1) {
              this.logger.info('Successfully loaded org after retry', { attempt });
            }
            return { org, orgId: metadata.orgId };
          } catch (error) {
            lastError = error;
            if (attempt < 3) {
              const delayMs = Math.min(1000 * Math.pow(2, attempt - 1), 4000);
              this.logger.warn(`Failed to load org (attempt ${attempt}/3), retrying in ${delayMs}ms`, {
                error: error instanceof Error ? error.message : String(error)
              });
              await new Promise(resolve => setTimeout(resolve, delayMs));
            }
          }
        }

        this.logger.warn('Failed to load org after 3 attempts, will create new preview org', {
          error: lastError instanceof Error ? lastError.message : String(lastError)
        });
        try {
          await this.previewOrgStore.delete(metadata.orgId);
        } catch (deleteError) {
          this.logger.warn('Failed to delete invalid metadata', {
            error: deleteError instanceof Error ? deleteError.message : String(deleteError)
          });
        }
      }
    }

    try {
      const { orgId, recordId } = await createOrg(sourceConnection, this.logger, this.previewOrgStore);
      const org = await this.previewOrgLoader.load(recordId, sourceConnection);
      return { org, orgId };
    } catch (error) {
      this.logger.error('Failed to create preview org', error instanceof Error ? error : undefined);
      throw error;
    }
  }

  /**
   * Delete the current preview org
   */
  async deleteCurrentPreviewOrg(): Promise<void> {
    const sourceOrg = await this.sourceOrgResolver.getDefaultSourceOrg();
    if (!sourceOrg) {
      return;
    }
    const metadata = await this.findPreviewOrgForSource(sourceOrg.orgId);

    if (metadata) {
      await this.deletePreviewOrg(metadata);
    }
  }

  /**
   * Delete all preview orgs
   */
  async deleteAllPreviewOrgs(): Promise<void> {
    this.logger.info('Deleting all preview orgs');

    const allMetadata = await this.previewOrgStore.list();

    if (allMetadata.length === 0) {
      this.logger.info('No preview orgs to delete');
      return;
    }

    this.logger.info(`Found ${allMetadata.length} preview org(s) to delete`);

    for (const metadata of allMetadata) {
      try {
        await this.deletePreviewOrg(metadata);
      } catch (err) {
        const error = err as Error;
        this.logger.warn(`Failed to delete preview org ${metadata.orgId}: ${error.message}`);
      }
    }

    this.logger.info(`Deleted ${allMetadata.length} preview org(s)`);
  }

  /**
   * Mark the current preview org as dirty (needs redeployment)
   */
  async markPreviewOrgDirty(): Promise<void> {
    const sourceOrg = await this.sourceOrgResolver.getDefaultSourceOrg();
    if (!sourceOrg) {
      return;
    }
    const metadata = await this.findPreviewOrgForSource(sourceOrg.orgId);

    if (!metadata) {
      return;
    }

    try {
      await this.previewOrgStore.save(metadata.orgId, {
        isDeploymentDone: false,
        isDirty: true
      });
      this.logger.info('Marked preview org as dirty');
    } catch (err) {
      const error = err as Error;
      this.logger.warn(`Failed to mark preview org as dirty: ${error.message}`);
    }
  }

  private async findPreviewOrgForSource(sourceOrgId: string): Promise<PreviewOrgMetadata | undefined> {
    const allMetadata = await this.previewOrgStore.list();

    for (const metadata of allMetadata) {
      if (metadata.sourceOrgId === sourceOrgId) {
        return metadata;
      }
    }

    return undefined;
  }

  private async deletePreviewOrg(metadata: PreviewOrgMetadata): Promise<void> {
    this.logger.info('Deleting preview org', { orgId: metadata.orgId, username: metadata.username });

    try {
      if (await this.previewOrgStore.exists(metadata.orgId)) {
        await this.previewOrgStore.delete(metadata.orgId);
        this.logger.info(`Removed preview metadata for org: ${metadata.orgId}`);
      }
    } catch (err) {
      const error = err as Error;
      this.logger.warn(`Failed to remove preview metadata: ${error.message}`);
    }
  }
}
