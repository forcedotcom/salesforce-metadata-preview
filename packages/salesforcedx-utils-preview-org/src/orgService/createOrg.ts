import { Org } from "@salesforce/core";


export interface OrgInfo {
	orgId: string;
	apiVersion: string;
	instanceUrl: string;
	username: string;
	accessToken: string;
	orgAlias?: string;
}

export async function getOrCreatePreviewOrg() {
  // TODO: Code to create preview orgs
  // Returning current org for now
  return getOrgInfo();
}

/**
 * Get Salesforce org info and authentication details
 *
 * @param orgAlias - Optional org alias or username, uses default org if not provided
 * @returns Promise resolving to org info or null if authentication fails
 */
export async function getOrgInfo(orgAlias?: string): Promise<OrgInfo | undefined> {
	const org = await createOrg(orgAlias);
	if (!org) {
		return;
	}

	const connection = org.getConnection();
	const authInfo = connection.getAuthInfo();
	const authFields = authInfo.getFields();

	return {
		apiVersion: connection.getApiVersion(),
		orgId: authFields.orgId ?? "",
		instanceUrl: connection.instanceUrl,
		username: authFields.username ?? "",
		accessToken: connection.accessToken ?? "",
		orgAlias,
	};
}

export async function createOrg(orgAlias?: string): Promise<Org | undefined> {
	try {
		if (!orgAlias) {
			return await Org.create({});
		}
		return await Org.create({ aliasOrUsername: orgAlias });
	} catch (error) {
		console.error("Failed to get SF org info:", error);
	}
}
