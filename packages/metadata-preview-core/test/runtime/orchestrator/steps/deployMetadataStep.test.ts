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
    mockDeployMetadata.mockResolvedValue(deployResponse as any);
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
    mockDeployMetadata.mockResolvedValue({ response: { success: true } } as any);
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
              problem: "Entity 'Foo__c' not found",
              lineNumber: 14,
              columnNumber: 5
            },
            { fileName: 'MyClass.cls', problem: 'Unexpected token', lineNumber: 42, columnNumber: 0 }
          ]
        }
      }
    };
    mockDeployMetadata.mockResolvedValue(deployResponse as any);
    const step = new DeployMetadataStep();

    const result = await step.execute(createContext());

    expect(result.success).toBe(false);
    expect(result.fixable).toBe(true);
    expect(result.detail).toBe(
      "CustomObject.object-meta.xml: Entity 'Foo__c' not found (14:5)\nMyClass.cls: Unexpected token (42:0)"
    );
    // The summary is human-readable — never the raw object stringified.
    expect(result.detail).not.toContain('[object Object]');
  });

  it('omits the (line:col) suffix for a component failure with no lineNumber', async () => {
    const deployResponse = {
      response: {
        success: false,
        details: {
          componentFailures: [{ fileName: 'MyLabels.labels', problem: 'Duplicate label' }]
        }
      }
    };
    mockDeployMetadata.mockResolvedValue(deployResponse as any);
    const step = new DeployMetadataStep();

    const result = await step.execute(createContext());

    expect(result.fixable).toBe(true);
    expect(result.detail).toBe('MyLabels.labels: Duplicate label');
  });

  it('normalizes a SINGLE (non-array) componentFailures object into a fixable summary', async () => {
    // The Metadata API returns componentFailures as a single object (not an
    // array) when exactly one component fails — the common single-file preview
    // case. It must still yield detail + fixable, not be missed by an array guard.
    const deployResponse = {
      response: {
        success: false,
        details: {
          componentFailures: { fileName: 'MyClass.cls', problem: 'Unexpected token', lineNumber: 42, columnNumber: 3 }
        }
      }
    };
    mockDeployMetadata.mockResolvedValue(deployResponse as any);
    const step = new DeployMetadataStep();

    const result = await step.execute(createContext());

    expect(result.success).toBe(false);
    expect(result.fixable).toBe(true);
    expect(result.detail).toBe('MyClass.cls: Unexpected token (42:3)');
  });

  it('defaults columnNumber to 0 when a failure carries a lineNumber but no columnNumber', async () => {
    const deployResponse = {
      response: {
        success: false,
        details: {
          componentFailures: { fileName: 'MyClass.cls', problem: 'Unexpected token', lineNumber: 7 }
        }
      }
    };
    mockDeployMetadata.mockResolvedValue(deployResponse as any);
    const step = new DeployMetadataStep();

    const result = await step.execute(createContext());

    expect(result.detail).toBe('MyClass.cls: Unexpected token (7:0)');
  });

  it('substitutes a placeholder fileName and skips problem-less entries', async () => {
    const deployResponse = {
      response: {
        success: false,
        details: {
          componentFailures: [
            // Missing fileName → placeholder, not "undefined:".
            { problem: 'Something broke' },
            // Missing problem → no actionable text → skipped entirely.
            { fileName: 'Orphan.cls' }
          ]
        }
      }
    };
    mockDeployMetadata.mockResolvedValue(deployResponse as any);
    const step = new DeployMetadataStep();

    const result = await step.execute(createContext());

    expect(result.fixable).toBe(true);
    expect(result.detail).toBe('(unknown component): Something broke');
    expect(result.detail).not.toContain('undefined');
  });

  it('leaves detail unset and fixable false when a deploy fails with no component failures', async () => {
    const deployResponse = { response: { success: false, details: { componentFailures: [] } } };
    mockDeployMetadata.mockResolvedValue(deployResponse as any);
    const step = new DeployMetadataStep();

    const result = await step.execute(createContext());

    expect(result.success).toBe(false);
    expect(result.detail).toBeUndefined();
    expect(result.fixable).toBe(false);
  });

  it('leaves detail unset and fixable false when the only failure carries no problem text', async () => {
    // A single failure with no `problem` is filtered out, leaving no lines — so
    // the failure degrades to a generic (non-fixable) deploy failure.
    const deployResponse = {
      response: { success: false, details: { componentFailures: { fileName: 'Orphan.cls' } } }
    };
    mockDeployMetadata.mockResolvedValue(deployResponse as any);
    const step = new DeployMetadataStep();

    const result = await step.execute(createContext());

    expect(result.success).toBe(false);
    expect(result.detail).toBeUndefined();
    expect(result.fixable).toBe(false);
  });

  it('extracts readable component errors from getFileResponses() and attaches them to the failure error (W-22246922)', async () => {
    mockDeployMetadata.mockResolvedValue({
      response: { success: false, errorMessage: 'Deploy failed' },
      getFileResponses: () => [
        { fullName: 'MyClass', type: 'ApexClass', state: 'Failed', error: 'line 3: unexpected token' },
        { fullName: 'OkThing', type: 'CustomObject', state: 'Changed' }
      ]
    } as any);
    const step = new DeployMetadataStep();
    const context = createContext();

    const result = await step.execute(context);

    expect(result.success).toBe(false);
    // reason is the joined component message(s), NOT "[object Object]".
    expect(result.message).toBe('MyClass (ApexClass): line 3: unexpected token');
    const err = result.error as Error & { componentErrors?: string[] };
    expect(err).toBeInstanceOf(Error);
    expect(err.componentErrors).toEqual(['MyClass (ApexClass): line 3: unexpected token']);
  });

  it('falls back to response.details.componentFailures when getFileResponses is unavailable', async () => {
    mockDeployMetadata.mockResolvedValue({
      response: {
        success: false,
        details: {
          componentFailures: {
            fullName: 'MyFlow',
            componentType: 'Flow',
            problem: 'Invalid element'
          }
        }
      }
    } as any);
    const step = new DeployMetadataStep();
    const context = createContext();

    const result = await step.execute(context);

    const err = result.error as Error & { componentErrors?: string[] };
    expect(err.componentErrors).toEqual(['MyFlow (Flow): Invalid element']);
    expect(result.message).toBe('MyFlow (Flow): Invalid element');
  });

  it('returns success and persists isDeploymentDone=true via storage when deployment succeeds', async () => {
    mockDeployMetadata.mockResolvedValue({
      response: {
        success: true
      }
    } as any);
    const step = new DeployMetadataStep();
    const context = createContext();
    const result = await step.execute(context);

    expect(result.success).toBe(true);
    expect(mockDeployMetadata).toHaveBeenCalled();
    expect(context.storage.saveMock).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: '00Dxx0000000001AAA', isDeploymentDone: true })
    );
    expect(context.record?.isDeploymentDone).toBe(true);
  });

  it('reports the deploy stage when the step executes', async () => {
    mockDeployMetadata.mockResolvedValue({ response: { success: true } } as any);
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
    mockDeployMetadata.mockResolvedValue({ response: { success: true } } as any);
    const step = new DeployMetadataStep();
    const context = createContext();
    (context.projectFiles.getSourcePaths as jest.Mock).mockResolvedValue({ fsPaths: ['/custom/path'] });

    await step.execute(context);
    expect(mockDeployMetadata).toHaveBeenCalledWith(
      context.connection,
      { fsPaths: ['/custom/path'] },
      context.logger,
      expect.anything(),
      'preview@example.com'
    );
  });
});
