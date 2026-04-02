import * as exportsModule from '../src/index';

describe('package exports', () => {
  it('exports public API symbols', () => {
    expect(exportsModule.PreviewOrchestrator).toBeDefined();
    expect(exportsModule.SetupStepRegistry).toBeDefined();
    expect(exportsModule.OrgManager).toBeDefined();
    expect(exportsModule.createOrg).toBeDefined();
    expect(exportsModule.deleteOrg).toBeDefined();
    expect(exportsModule.PreviewOrgConfig).toBeDefined();
    expect(exportsModule.OrgUtilsImpl).toBeDefined();
    expect(exportsModule.BaseSetupStep).toBeDefined();
    expect(exportsModule.GetOrCreateOrgStep).toBeDefined();
    expect(exportsModule.DeployMetadataStep).toBeDefined();
    expect(exportsModule.AssignPermissionsStep).toBeDefined();
    expect(exportsModule.deployMetadata).toBeDefined();
    expect(exportsModule.assignPermset).toBeDefined();
    expect(exportsModule.scanPermissionSets).toBeDefined();
  });
});
