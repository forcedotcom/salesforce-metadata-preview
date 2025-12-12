import { OrgDisplay } from '@salesforce/salesforcedx-utils';

/**
 * Create a preview org from a snapshot of the current default org.
 * Returns the CLI result payload.
 */
export const createOrg = async (): Promise<unknown> => {
  const orgDisplay = new OrgDisplay();
  const org = await orgDisplay.getOrg();
  const conn = org.getConnection();
  const accessToken = conn.accessToken;
  const instanceUrl = conn.instanceUrl;

  if (!accessToken) {
    // log error
  }

  try {
    // Call the communities API to get the preview URL
    const apiUrl = `${instanceUrl}/services/data/v63.0/connect/lightning-model/types`;
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        language: 'en_US',
        typeConfigs: [
          {
            descriptor: 'propertyType/lightning__textType'
          }
        ]
      })
    });

    const data = await response.json();
    console.log(data);
  } catch (error) {
    console.log(error);
  }
  return null;
};
