import { Org } from '@salesforce/core';
import { UIService } from '@salesforce/salesforcedx-preview-core';
import { GetOrCreateOrgStep } from '../../../src/orchestrator/steps/getOrCreateOrg/getOrCreateOrgStep';
import { SetupContext } from '../../../src/orchestrator/contracts/setupContext';
import { OrgManager } from '../../../src/orgManager/orgManager';
import { disposeTestLogger, initializeTestLogger } from '../../helpers/loggerTestUtils';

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
    results: new Map()
  };
};

describe('GetOrCreateOrgStep', () => {
  beforeEach(() => initializeTestLogger());
  afterEach(() => {
    jest.restoreAllMocks();
    disposeTestLogger();
  });

  it('executes when context org is missing', () => {
    const step = new GetOrCreateOrgStep({} as OrgManager);
    expect(step.shouldExecute(createContext())).toBe(true);
  });

  it('skips when context org already exists', () => {
    const step = new GetOrCreateOrgStep({} as OrgManager);
    const context = createContext();
    context.org = {} as Org;
    expect(step.shouldExecute(context)).toBe(false);
  });

  it('sets context org and returns success', async () => {
    const org = { getUsername: jest.fn(() => 'preview@example.com') } as unknown as Org;
    const orgManager = {
      getOrCreatePreviewOrg: jest.fn(async () => org)
    } as unknown as OrgManager;
    const step = new GetOrCreateOrgStep(orgManager);
    const context = createContext();

    const result = await step.execute(context);

    expect(result.success).toBe(true);
    expect(context.org).toBe(org);
    expect(orgManager.getOrCreatePreviewOrg).toHaveBeenCalled();
  });

  it('returns failure and shows UI error when no org selected', async () => {
    const orgManager = {
      getOrCreatePreviewOrg: jest.fn(async () => undefined)
    } as unknown as OrgManager;
    const step = new GetOrCreateOrgStep(orgManager);
    const context = createContext();

    const result = await step.execute(context);

    expect(result.success).toBe(false);
    expect(result.message).toBe('No org selected for preview');
    expect(context.uiService.showError).toHaveBeenCalledWith('No org selected for preview');
  });
});
