const baseConfig = require('../../jest.config');

module.exports = {
  ...baseConfig,
  displayName: 'salesforcedx-vscode-metadata-preview',
  rootDir: '.',
  moduleNameMapper: {
    '^vscode$': '<rootDir>/test/mocks/vscode.ts'
  }
};
