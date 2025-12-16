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
		instanceUrl: toLightningDomain(connection.instanceUrl),
		username: authFields.username ?? "",
		accessToken: connection.accessToken ?? "",
		orgAlias,
	};
}

async function createOrg(orgAlias?: string): Promise<Org | undefined> {
	try {
		if (!orgAlias) {
			return await Org.create({});
		}

		return await Org.create({ aliasOrUsername: orgAlias });
	} catch (error) {
		console.error("Failed to get SF org info:", error);
	}
}

function toLightningDomain(instanceUrl: string): string {
	if (!instanceUrl.includes(".my.")) {
		return instanceUrl;
	}

	let url = replaceLast(instanceUrl, ".my.", ".lightning.");
	url = replaceLast(url, ".salesforce", ".force");

	return url;
}

function replaceLast(
	originalString: string,
	searchString: string,
	replacementString: string,
): string {
	const lastIndex = originalString.lastIndexOf(searchString);
	if (lastIndex === -1) {
		return originalString;
	}

	const before = originalString.slice(0, lastIndex);
	const after = originalString.slice(lastIndex + searchString.length);

	return before + replacementString + after;
}

/**
 * Create a preview org from a snapshot of the current default org.
 * Returns the CLI result payload.
 */
// export const createOrg = async (): Promise<unknown> => {
//   const org = await getOrg();
//   if (!org) {
// 		return;
// 	}
//   const conn = org.getConnection();
//   const accessToken = conn.accessToken;
//   const instanceUrl = conn.instanceUrl;

//   if (!accessToken) {
//     // log error
//   }

//   try {
//     // Call the communities API to get the preview URL
//     const apiUrl = `${instanceUrl}/services/data/v63.0/connect/lightning-model/types`;
//     const response = await fetch(apiUrl, {
//       method: 'POST',
//       headers: {
//         Authorization: `Bearer ${accessToken}`,
//         'Content-Type': 'application/json'
//       },
//       body: JSON.stringify({
//         language: 'en_US',
//         typeConfigs: [
//           {
//             descriptor: 'propertyType/lightning__textType'
//           }
//         ]
//       })
//     });

//     const data = await response.json();
//     console.log(data);
//   } catch (error) {
//     console.log(error);
//   }
//   return null;
// };

