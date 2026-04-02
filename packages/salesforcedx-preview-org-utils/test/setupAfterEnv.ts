import { Logger as SfLogger } from '@salesforce/core';

afterAll(() => {
  SfLogger.destroyRoot();
});
