import { DEFAULT_PROJECT_SOURCE } from '../../src/constants/constants';

describe('constants', () => {
  it('defines the default Salesforce project source path', () => {
    expect(DEFAULT_PROJECT_SOURCE).toBe('force-app/main/default');
  });
});
