import { Org } from '@salesforce/core';
import { UIService } from '@salesforce/salesforcedx-preview-core';
import { DeployMetadataStep } from '../../../src/orchestrator/steps/deployMetadata/deployMetadataStep';
import { SetupContext } from '../../../src/orchestrator/contracts/setupContext';
import { PreviewOrgConfig } from '../../../src/config/previewOrgConfig';
import { deployMetadata } from '../../../src/orchestrator/steps/deployMetadata/deployMetadata';
import { disposeTestLogger, initializeTestLogger } from '../../helpers/loggerTestUtils';

jest.mock('../../../src/orchestrator/steps/deployMetadata/deployMetadata', () => ({
  deployMetadata: jest.fn()
}));

describe('DeployMetadataStep', () => {
  const mockDeployMetadata = deployMetadata as jest.MockedFunction<typeof deployMetadata>;

  const createContext = (): SetupContext => {
    const uiService: UIService = {
      showError: jest.fn(),
      showWarning: jest.fn(),
      showInfo: jest.fn(),
      withProgress: jest.fn(
        async <T>(_title: string, cb: () => Promise<T>): Promise<T> => cb()
      ) as unknown as UIService['withProgress']
    };

    return {
      projectSourcePath: '/tmp/project',
      assignPermsets: false,
      uiService,
      results: new Map(),
      org: {
        getOrgId: jest.fn(() => '00Dxx0000000001AAA')
      } as unknown as Org
    };
  };

  beforeEach(() => {
    initializeTestLogger();
    jest.restoreAllMocks();
  });

  afterEach(() => {
    disposeTestLogger();
  });

  it('shouldExecute returns false when org is missing', async () => {
    const step = new DeployMetadataStep();
    const context = createContext();
    context.org = undefined;

    await expect(step.shouldExecute(context)).resolves.toBe(false);
  });

  it('shouldExecute returns false when deployment already done', async () => {
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      get: jest.fn(() => true)
    } as any);

    const step = new DeployMetadataStep();
    await expect(step.shouldExecute(createContext())).resolves.toBe(false);
  });

  it('shouldExecute returns true when config read fails', async () => {
    jest.spyOn(PreviewOrgConfig, 'create').mockRejectedValue(new Error('missing'));
    const step = new DeployMetadataStep();
    await expect(step.shouldExecute(createContext())).resolves.toBe(true);
  });

  it('returns failure when org is required but missing', async () => {
    const step = new DeployMetadataStep();
    const context = createContext();
    context.org = undefined;

    const result = await step.execute(context);

    expect(result.success).toBe(false);
    expect(result.message).toContain('requires an org');
  });

  it('returns failure and shows UI error when deployment fails', async () => {
    mockDeployMetadata.mockResolvedValue({
      response: {
        success: false
      }
    } as any);
    const step = new DeployMetadataStep();
    const context = createContext();

    const result = await step.execute(context);

    expect(result.success).toBe(false);
    expect(context.uiService.showError).toHaveBeenCalledWith('Deployment failed. Preview will not be opened.');
  });

  it('returns success and updates config when deployment succeeds', async () => {
    mockDeployMetadata.mockResolvedValue({
      response: {
        success: true
      }
    } as any);
    const configWrite = jest.fn(async () => undefined);
    const configSet = jest.fn();
    jest.spyOn(PreviewOrgConfig, 'create').mockResolvedValue({
      set: configSet,
      write: configWrite
    } as any);

    const step = new DeployMetadataStep();
    const context = createContext();
    const result = await step.execute(context);

    expect(result.success).toBe(true);
    expect(mockDeployMetadata).toHaveBeenCalled();
    expect(configSet).toHaveBeenCalledWith('isDeploymentDone', true);
    expect(configWrite).toHaveBeenCalled();
  });
});
