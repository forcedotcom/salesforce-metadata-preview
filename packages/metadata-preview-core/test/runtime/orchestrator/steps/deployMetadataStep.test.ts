import { Connection } from '@salesforce/core';
import { IUIService } from '../../../../src/sdk/uiService';
import { IPreviewStorage, PreviewOrgRecord } from '../../../../src/sdk/previewStorage';
import { IProjectFiles } from '../../../../src/sdk/projectFiles';
import { DeployMetadataStep } from '../../../../src/runtime/orchestrator/steps/deployMetadata/deployMetadataStep';
import { SetupContext } from '../../../../src/runtime/orchestrator/contracts/setupContext';
import { deployMetadata } from '../../../../src/runtime/orchestrator/steps/deployMetadata/deployMetadata';
import { createStubLogger } from '../../../helpers/loggerTestUtils';

jest.mock('../../../../src/runtime/orchestrator/steps/deployMetadata/deployMetadata', () => ({
  deployMetadata: jest.fn()
}));

describe('DeployMetadataStep', () => {
  const mockDeployMetadata = deployMetadata as jest.MockedFunction<typeof deployMetadata>;

  // deployMetadata now returns { deployResult, deployedComponents }. These tests
  // exercise the step's handling of the DeployResult, so wrap a raw
  // DeployResult-like response in that new shape (empty baseline by default).
  const mockDeploy = (deployResult: any, deployedComponents: any[] = []): void => {
    mockDeployMetadata.mockResolvedValue({ deployResult, deployedComponents } as any);
  };

  const createUiService = (): IUIService => ({
    showError: jest.fn(),
    showWarning: jest.fn(),
    showInfo: jest.fn(),
    withProgress: jest.fn(
      async <T>(_title: string, cb: () => Promise<T>): Promise<T> => cb()
    ) as unknown as IUIService['withProgress']
  });

  const createStorage = (): IPreviewStorage & { saveMock: jest.Mock } => {
    const saveMock = jest.fn(async () => undefined);
    return {
      list: jest.fn(async () => []),
      get: jest.fn(async () => undefined),
      save: saveMock,
      delete: jest.fn(async () => undefined),
      saveMock
    };
  };

  const createProjectFiles = (): IProjectFiles => ({
    getSourcePaths: jest.fn(async () => ({ fsPaths: ['/tmp/project'] })),
    listPermissionSets: jest.fn(async () => [])
  });

  const baseRecord = (overrides: Partial<PreviewOrgRecord> = {}): PreviewOrgRecord => ({
    orgId: '00Dxx0000000001AAA',
    username: 'preview@example.com',
    recordId: 'a00xx0000000001AAA',
    instanceUrl: 'https://example.my.salesforce.com',
    ...overrides
  });

  const createContext = (
    recordOverrides: Partial<PreviewOrgRecord> = {}
  ): SetupContext & { storage: ReturnType<typeof createStorage> } => {
    const storage = createStorage();
    return {
      assignPermsets: false,
      uiService: createUiService(),
      logger: createStubLogger(),
      storage,
      projectFiles: createProjectFiles(),
      results: new Map(),
      connection: {} as Connection,
      record: baseRecord(recordOverrides)
    };
  };

  beforeEach(() => {
    jest.restoreAllMocks();
    // restoreAllMocks does NOT clear the jest.mock module factory's jest.fn(),
    // so call history would accumulate across tests; clear it explicitly to
    // keep toHaveBeenCalledWith assertions per-test.
    mockDeployMetadata.mockClear();
  });

  it('shouldExecute returns false when connection is missing', async () => {
    const step = new DeployMetadataStep();
    const context = createContext();
    context.connection = undefined;

    await expect(step.shouldExecute(context)).resolves.toBe(false);
  });

  it('shouldExecute returns false when record is missing', async () => {
    const step = new DeployMetadataStep();
    const context = createContext();
    context.record = undefined;

    await expect(step.shouldExecute(context)).resolves.toBe(false);
  });

  it('shouldExecute returns false when deployment already done', async () => {
    const step = new DeployMetadataStep();
    const context = createContext({ isDeploymentDone: true });
    await expect(step.shouldExecute(context)).resolves.toBe(false);
  });

  it('shouldExecute returns true when isDeploymentDone is false/undefined', async () => {
    const step = new DeployMetadataStep();
    await expect(step.shouldExecute(createContext())).resolves.toBe(true);
  });

  it('returns failure when connection or record missing', async () => {
    const step = new DeployMetadataStep();
    const context = createContext();
    context.connection = undefined;

    const result = await step.execute(context);

    expect(result.success).toBe(false);
    expect(result.message).toContain('requires a connection');
  });

  it('returns a failure result with a human-usable message WITHOUT toasting when deployment fails', async () => {
    const deployResponse = { response: { success: false } };
    mockDeploy(deployResponse);
    const step = new DeployMetadataStep();
    const context = createContext();

    const result = await step.execute(context);

    expect(result.success).toBe(false);
    // The failure result carries the human message (which becomes the engine's
    // `reason`) and the raw deploy-response object for diagnostics — but the step
    // no longer toasts; the engine surfaces the failure once (gated).

    expect(result.message).toBe('Deployment failed. Preview will not be opened.');
    expect(result.error).toBe(deployResponse);
    expect(context.uiService.showError).not.toHaveBeenCalled();
  });

  it('leaves detail/fixable unset when deployment succeeds', async () => {
    mockDeploy({ response: { success: true } });
    const step = new DeployMetadataStep();
    const result = await step.execute(createContext());

    expect(result.success).toBe(true);
    expect(result.detail).toBeUndefined();
    expect(result.fixable).toBeUndefined();
  });

  it('threads a formatted component-failure summary as detail and marks the failure fixable', async () => {
    const deployResponse = {
      response: {
        success: false,
        details: {
          componentFailures: [
            {
              fileName: 'CustomObject.object-meta.xml',
              fullName: 'Foo__c',
              componentType: 'CustomObject',
              problem: "Entity 'Foo__c' not found",
              lineNumber: 14,
              columnNumber: 5
            },
            {
              fileName: 'MyClass.cls',
              fullName: 'MyClass',
              componentType: 'ApexClass',
              problem: 'Unexpected token',
              lineNumber: 42,
              columnNumber: 0
            }
          ]
        }
      }
    };
    mockDeploy(deployResponse);
    const step = new DeployMetadataStep();

    const result = await step.execute(createContext());

    expect(result.success).toBe(false);
    expect(result.fixable).toBe(true);
    expect(result.detail).toEqual([
      "Foo__c (CustomObject) - Entity 'Foo__c' not found (14:5)",
      'MyClass (ApexClass) - Unexpected token (42:0)'
    ]);
    // The summary is human-readable — never the raw object stringified.
    expect(result.detail?.join('\n')).not.toContain('[object Object]');
  });

  it('omits the (line:col) suffix for a component failure with no lineNumber', async () => {
    const deployResponse = {
      response: {
        success: false,
        details: {
          componentFailures: [
            {
              fileName: 'MyLabels.labels',
              fullName: 'MyLabels',
              componentType: 'CustomLabels',
              problem: 'Duplicate label'
            }
          ]
        }
      }
    };
    mockDeploy(deployResponse);
    const step = new DeployMetadataStep();

    const result = await step.execute(createContext());

    expect(result.fixable).toBe(true);
    expect(result.detail).toEqual(['MyLabels (CustomLabels) - Duplicate label']);
  });

  it('normalizes a SINGLE (non-array) componentFailures object into a fixable summary', async () => {
    // The Metadata API returns componentFailures as a single object (not an
    // array) when exactly one component fails — the common single-file preview
    // case. It must still yield detail + fixable, not be missed by an array guard.
    const deployResponse = {
      response: {
        success: false,
        details: {
          componentFailures: {
            fileName: 'MyClass.cls',
            fullName: 'MyClass',
            componentType: 'ApexClass',
            problem: 'Unexpected token',
            lineNumber: 42,
            columnNumber: 3
          }
        }
      }
    };
    mockDeploy(deployResponse);
    const step = new DeployMetadataStep();

    const result = await step.execute(createContext());

    expect(result.success).toBe(false);
    expect(result.fixable).toBe(true);
    expect(result.detail).toEqual(['MyClass (ApexClass) - Unexpected token (42:3)']);
  });

  it('defaults columnNumber to 0 when a failure carries a lineNumber but no columnNumber', async () => {
    const deployResponse = {
      response: {
        success: false,
        details: {
          componentFailures: {
            fileName: 'MyClass.cls',
            fullName: 'MyClass',
            componentType: 'ApexClass',
            problem: 'Unexpected token',
            lineNumber: 7
          }
        }
      }
    };
    mockDeploy(deployResponse);
    const step = new DeployMetadataStep();

    const result = await step.execute(createContext());

    expect(result.detail).toEqual(['MyClass (ApexClass) - Unexpected token (7:0)']);
  });

  it('substitutes ? placeholders for missing name/type and "unknown error" for a missing problem, but keeps identifiable entries', async () => {
    const deployResponse = {
      response: {
        success: false,
        details: {
          componentFailures: [
            // No name/type but HAS a problem → kept with '?' name/type.
            { problem: 'Something broke' },
            // Missing problem but identifiable by componentType → kept as "unknown error".
            { componentType: 'ApexClass' }
          ]
        }
      }
    };
    mockDeploy(deployResponse);
    const step = new DeployMetadataStep();

    const result = await step.execute(createContext());

    expect(result.fixable).toBe(true);
    expect(result.detail).toEqual(['? (?) - Something broke', 'ApexClass (ApexClass) - unknown error']);
    expect(result.detail?.join('\n')).not.toContain('undefined');
  });

  it('skips a fully-anonymous failure with no file/name/type/problem (pure noise)', async () => {
    const deployResponse = {
      response: { success: false, details: { componentFailures: [{}, { columnNumber: 3 }] } }
    };
    mockDeploy(deployResponse);
    const step = new DeployMetadataStep();

    const result = await step.execute(createContext());

    expect(result.success).toBe(false);
    // Both entries carry nothing actionable → skipped → degrades to generic.
    expect(result.detail).toBeUndefined();
    expect(result.fixable).toBe(false);
  });

  it('leaves detail unset and fixable false when a deploy fails with no component failures', async () => {
    const deployResponse = { response: { success: false, details: { componentFailures: [] } } };
    mockDeploy(deployResponse);
    const step = new DeployMetadataStep();

    const result = await step.execute(createContext());

    expect(result.success).toBe(false);
    expect(result.detail).toBeUndefined();
    expect(result.fixable).toBe(false);
  });

  it('emits an "unknown error" line for a single failure with no problem text but an identifying fullName (still fixable)', async () => {
    // A single failure with no `problem` is no longer dropped — the fullName is
    // still actionable, so it degrades to an "unknown error" line, not silence.
    const deployResponse = {
      response: { success: false, details: { componentFailures: { fullName: 'Orphan', componentType: 'ApexClass' } } }
    };
    mockDeploy(deployResponse);
    const step = new DeployMetadataStep();

    const result = await step.execute(createContext());

    expect(result.success).toBe(false);
    expect(result.detail).toEqual(['Orphan (ApexClass) - unknown error']);
    expect(result.fixable).toBe(true);
  });

  it('extracts readable component errors from componentFailures and surfaces them as detail (W-22246922)', async () => {
    const deployResponse = {
      response: {
        success: false,
        errorMessage: 'Deploy failed',
        details: {
          componentFailures: {
            fileName: 'classes/MyClass.cls',
            fullName: 'MyClass',
            componentType: 'ApexClass',
            problem: 'unexpected token',
            lineNumber: 3,
            columnNumber: 0
          }
        }
      }
    };
    mockDeploy(deployResponse);
    const step = new DeployMetadataStep();
    const context = createContext();

    const result = await step.execute(context);

    expect(result.success).toBe(false);
    // The step message stays the generic (gated) sentence; the readable component
    // message(s) ride along on `detail`, NOT "[object Object]".
    expect(result.message).toBe('Deployment failed. Preview will not be opened.');
    // The raw DeployResult rides along as `error` (full response preserved); the
    // readable summary is surfaced as `detail` for the engine to thread into
    // PreviewResult.
    expect(result.error).toBe(deployResponse);
    expect(result.detail).toEqual(['MyClass (ApexClass) - unexpected token (3:0)']);
  });

  it('preserves the Metadata API failure order so the root cause is surfaced before its cascading errors', async () => {
    // The API lists the root cause first (the CustomField that failed to
    // resolve), followed by the components that reference it. extractComponentErrors
    // must NOT reorder, so the root stays at the top of the surfaced message.
    const deployResponse = {
      response: {
        success: false,
        details: {
          componentFailures: [
            {
              fileName: 'objects/Tenant__c.object',
              fullName: 'Tenant__c.Lease_End_Date__c',
              componentType: 'CustomField',
              problem: "Could not resolve standard field's name.",
              lineNumber: 78,
              columnNumber: 13
            },
            {
              fileName: 'layouts/Tenant__c-Tenant Layout.layout',
              fullName: 'Tenant__c-Tenant Layout',
              componentType: 'Layout',
              problem: 'In field: field - no CustomField named Tenant__c.Lease_End_Date__c found',
              lineNumber: 71,
              columnNumber: 26
            }
          ]
        }
      }
    };
    mockDeploy(deployResponse);
    const step = new DeployMetadataStep();

    const result = await step.execute(createContext());

    expect(result.detail).toEqual([
      "Tenant__c.Lease_End_Date__c (CustomField) - Could not resolve standard field's name. (78:13)",
      'Tenant__c-Tenant Layout (Layout) - In field: field - no CustomField named Tenant__c.Lease_End_Date__c found (71:26)'
    ]);
  });

  it('reads component failures from response.details.componentFailures', async () => {
    const deployResponse = {
      response: {
        success: false,
        details: {
          componentFailures: {
            fileName: 'flows/MyFlow.flow-meta.xml',
            fullName: 'MyFlow',
            componentType: 'Flow',
            problem: 'Invalid element'
          }
        }
      }
    };
    mockDeploy(deployResponse);
    const step = new DeployMetadataStep();
    const context = createContext();

    const result = await step.execute(context);

    expect(result.detail).toEqual(['MyFlow (Flow) - Invalid element']);
    expect(result.message).toBe('Deployment failed. Preview will not be opened.');
  });

  it('returns success and persists isDeploymentDone=true via storage when deployment succeeds', async () => {
    mockDeploy({ response: { success: true } }, [{ fullName: 'MyClass', type: 'ApexClass' }]);
    const step = new DeployMetadataStep();
    const context = createContext();
    const result = await step.execute(context);

    expect(result.success).toBe(true);
    expect(mockDeployMetadata).toHaveBeenCalled();
    expect(context.storage.saveMock).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: '00Dxx0000000001AAA', isDeploymentDone: true })
    );
    expect(context.record?.isDeploymentDone).toBe(true);
    // The deployed baseline is persisted for the next deploy's destructive diff.
    expect(context.storage.saveMock).toHaveBeenCalledWith(
      expect.objectContaining({ deployedComponents: [{ fullName: 'MyClass', type: 'ApexClass' }] })
    );
    expect(context.record?.deployedComponents).toEqual([{ fullName: 'MyClass', type: 'ApexClass' }]);
  });

  it('reports the deploy stage when the step executes', async () => {
    mockDeploy({ response: { success: true } });
    const step = new DeployMetadataStep();
    const context = createContext();
    const reportDeploy = jest.fn();
    context.stagePlanner = { reportDeploy } as any;

    await step.execute(context);

    expect(reportDeploy).toHaveBeenCalledTimes(1);
  });

  it('does NOT report the deploy stage when shouldExecute is false (already deployed)', async () => {
    const step = new DeployMetadataStep();
    const context = createContext({ isDeploymentDone: true });
    const reportDeploy = jest.fn();
    context.stagePlanner = { reportDeploy } as any;

    // The orchestrator gates doExecute on shouldExecute; an already-deployed org
    // returns false so the deploy stage is never emitted (absent from the plan).
    expect(await step.shouldExecute(context)).toBe(false);
    expect(reportDeploy).not.toHaveBeenCalled();
  });

  it('passes the source paths from projectFiles to deployMetadata', async () => {
    mockDeploy({ response: { success: true } });
    const step = new DeployMetadataStep();
    const context = createContext();
    (context.projectFiles.getSourcePaths as jest.Mock).mockResolvedValue({ fsPaths: ['/custom/path'] });

    await step.execute(context);
    expect(mockDeployMetadata).toHaveBeenCalledWith(
      context.connection,
      { fsPaths: ['/custom/path'] },
      context.logger,
      expect.anything(),
      'preview@example.com',
      // Destructive diff is always on: with no prior baseline on the record, an
      // empty baseline is forwarded (nothing to delete on the first deploy).
      []
    );
  });

  describe('destructive diff wiring', () => {
    it('forwards the persisted baseline so a removed component is deleted from the org', async () => {
      mockDeploy({ response: { success: true } });
      const step = new DeployMetadataStep();
      const context = createContext({
        deployedComponents: [{ fullName: 'Old', type: 'ApexClass' }]
      });

      await step.execute(context);

      // The last-deploy baseline is always forwarded so `deployMetadata` can diff
      // it against the on-disk source and mark whatever was removed for delete.
      expect(mockDeployMetadata).toHaveBeenCalledWith(
        context.connection,
        expect.anything(),
        context.logger,
        expect.anything(),
        'preview@example.com',
        [{ fullName: 'Old', type: 'ApexClass' }]
      );
    });

    it('forwards an empty baseline (never undefined) on the first deploy with no prior baseline', async () => {
      mockDeploy({ response: { success: true } });
      const step = new DeployMetadataStep();
      // No deployedComponents on the record yet (first deploy).
      const context = createContext();

      await step.execute(context);

      // No baseline yet → pass [] (a valid "nothing deployed before" baseline),
      // distinct from undefined which would disable the diff. The first deploy is
      // therefore purely constructive while still recording a baseline for next time.
      expect(mockDeployMetadata).toHaveBeenCalledWith(
        context.connection,
        expect.anything(),
        context.logger,
        expect.anything(),
        'preview@example.com',
        []
      );
    });

    it('leaves the previous baseline intact when the deploy fails (never persists on failure)', async () => {
      // Safety invariant: a failed deploy must NOT clobber the last-good
      // baseline. afterExecute is gated on result.success, so nothing is saved
      // and the record's baseline is untouched — the next deploy still diffs
      // against the last SUCCESSFUL deploy, so a removal is still detected.
      const previousBaseline = [{ fullName: 'Old', type: 'ApexClass' }];
      mockDeploy({ response: { success: false } });
      const step = new DeployMetadataStep();
      const context = createContext({ deployedComponents: previousBaseline });

      const result = await step.execute(context);

      expect(result.success).toBe(false);
      expect(context.storage.saveMock).not.toHaveBeenCalled();
      expect(context.record?.deployedComponents).toEqual(previousBaseline);
      expect(context.record?.isDeploymentDone).toBeUndefined();
    });
  });
});
