import { ISourceOrgResolver, SourceOrgInfo } from '@salesforce/metadata-preview-core';
import { ConfigAggregator, Org, OrgConfigProperties, StateAggregator } from '@salesforce/core';

/**
 * VS Code implementation of ISourceOrgResolver.
 *
 * Uses @salesforce/core to resolve authenticated orgs from the
 * Salesforce CLI configuration.
 */
export class VSCodeSourceOrgResolver implements ISourceOrgResolver {
  async getDefaultSourceOrg(): Promise<SourceOrgInfo | undefined> {
    try {
      const aggregator = await ConfigAggregator.create();
      const targetOrg = aggregator.getPropertyValue<string>(OrgConfigProperties.TARGET_ORG);

      if (!targetOrg) {
        return undefined;
      }

      const stateAggregator = await StateAggregator.getInstance();
      const username = stateAggregator.aliases.getUsername(targetOrg) ?? targetOrg;

      const org = await Org.create({ aliasOrUsername: username });
      const orgId = org.getOrgId();
      const resolvedUsername = org.getUsername();
      if (!orgId || !resolvedUsername) {
        return undefined;
      }
      return { username: resolvedUsername, orgId };
    } catch {
      return undefined;
    }
  }
}
