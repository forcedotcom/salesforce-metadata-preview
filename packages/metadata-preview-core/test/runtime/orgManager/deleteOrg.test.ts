import { Org } from '@salesforce/core';
import { deleteOrg } from '../../../src/runtime/orgManager/deleteOrg';

describe('deleteOrg', () => {
  it('is a no-op and resolves', async () => {
    const org = {} as Org;
    await expect(deleteOrg(org)).resolves.toBeUndefined();
  });
});
