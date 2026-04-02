const baseConfig = require('../../jest.config');

module.exports = {
  ...baseConfig,
  displayName: 'salesforcedx-preview-org-utils',
  rootDir: '.',
  setupFiles: ['<rootDir>/test/setupEnv.ts'],
  setupFilesAfterEnv: ['<rootDir>/test/setupAfterEnv.ts']
};
