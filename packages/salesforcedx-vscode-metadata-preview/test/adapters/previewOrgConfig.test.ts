import { Global } from '@salesforce/core';
import { PreviewOrgConfig } from '../../src/adapters/previewOrgConfig';

describe('PreviewOrgConfig', () => {
  it('builds correct config options', () => {
    const options = PreviewOrgConfig.getOptions('00Dxx0000000001AAA');

    expect(options).toEqual({
      isGlobal: true,
      isState: true,
      filename: '00Dxx0000000001AAA.preview.json',
      stateFolder: Global.SFDX_STATE_FOLDER
    });
  });

  it('defines encrypted key patterns', () => {
    const patterns = (PreviewOrgConfig as any).encryptedKeys as RegExp[];
    expect(patterns).toHaveLength(3);
    expect(patterns[0].test('accessToken')).toBe(true);
    expect(patterns[1].test('dbPassword')).toBe(true);
    expect(patterns[2].test('clientSecret')).toBe(true);
  });

  it('projectId is NOT encrypted (stays plaintext)', () => {
    const patterns = (PreviewOrgConfig as any).encryptedKeys as RegExp[];
    const matchesProjectId = patterns.some((p: RegExp) => p.test('projectId'));
    expect(matchesProjectId).toBe(false);
  });
});
