import { IUIService } from '../../../src/sdk/uiService';
import { PreviewOrgRecord } from '../../../src/sdk/previewStorage';
import { StagePlanner, STAGE_LABELS } from '../../../src/runtime/orchestrator/stagePlanner';

describe('StagePlanner', () => {
  const createUI = (withReportStage = true): IUIService & { reportStage?: jest.Mock } => ({
    showError: jest.fn(),
    showWarning: jest.fn(),
    showInfo: jest.fn(),
    withProgress: jest.fn(async <T>(_t: string, fn: () => Promise<T>) => fn()),
    ...(withReportStage ? { reportStage: jest.fn() } : {})
  });

  const record = (overrides: Partial<PreviewOrgRecord> = {}): PreviewOrgRecord => ({
    orgId: '00Dorg',
    username: 'u',
    recordId: 'rec',
    instanceUrl: 'i',
    ...overrides
  });

  it('cold create org with permsets → M=4, all four stages in order', () => {
    const ui = createUI();
    const planner = new StagePlanner(ui, true);

    planner.onOrgResolved({ isReuse: false, record: undefined });
    planner.reportDeploy();
    planner.reportPerms();
    planner.reportFinal();

    expect(ui.reportStage).toHaveBeenNthCalledWith(1, { index: 1, total: 4, label: STAGE_LABELS.orgCreate });
    expect(ui.reportStage).toHaveBeenNthCalledWith(2, { index: 2, total: 4, label: STAGE_LABELS.deploy });
    expect(ui.reportStage).toHaveBeenNthCalledWith(3, { index: 3, total: 4, label: STAGE_LABELS.perms });
    expect(ui.reportStage).toHaveBeenNthCalledWith(4, { index: 4, total: 4, label: STAGE_LABELS.final });
  });

  it('warm reuse with deploy+perms already done → M=2 (reuse + final only)', () => {
    const ui = createUI();
    const planner = new StagePlanner(ui, true);

    planner.onOrgResolved({
      isReuse: true,
      record: record({ isDeploymentDone: true, isPermsetAssignmentDone: true })
    });
    // Deploy/perms steps never execute on a warm idempotent org, so they're not
    // reported; even if called, they must be no-ops (not in the plan).
    planner.reportDeploy();
    planner.reportPerms();
    planner.reportFinal();

    expect(ui.reportStage).toHaveBeenCalledTimes(2);
    expect(ui.reportStage).toHaveBeenNthCalledWith(1, { index: 1, total: 2, label: STAGE_LABELS.orgReuse });
    expect(ui.reportStage).toHaveBeenNthCalledWith(2, { index: 2, total: 2, label: STAGE_LABELS.final });
  });

  it('reuse needing redeploy but permsets disabled → M=3 (reuse + deploy + final)', () => {
    const ui = createUI();
    const planner = new StagePlanner(ui, false);

    planner.onOrgResolved({ isReuse: true, record: record({ isDeploymentDone: false }) });
    planner.reportDeploy();
    planner.reportPerms();
    planner.reportFinal();

    expect(ui.reportStage).toHaveBeenCalledTimes(3);
    expect(ui.reportStage).toHaveBeenNthCalledWith(1, { index: 1, total: 3, label: STAGE_LABELS.orgReuse });
    expect(ui.reportStage).toHaveBeenNthCalledWith(2, { index: 2, total: 3, label: STAGE_LABELS.deploy });
    expect(ui.reportStage).toHaveBeenNthCalledWith(3, { index: 3, total: 3, label: STAGE_LABELS.final });
  });

  it('permsets enabled but already assigned → perms dropped from the plan', () => {
    const ui = createUI();
    const planner = new StagePlanner(ui, true);

    planner.onOrgResolved({
      isReuse: true,
      record: record({ isDeploymentDone: false, isPermsetAssignmentDone: true })
    });
    planner.reportDeploy();
    planner.reportPerms();
    planner.reportFinal();

    expect(ui.reportStage).toHaveBeenCalledTimes(3);
    expect(ui.reportStage).toHaveBeenNthCalledWith(2, { index: 2, total: 3, label: STAGE_LABELS.deploy });
    expect(ui.reportStage).toHaveBeenNthCalledWith(3, { index: 3, total: 3, label: STAGE_LABELS.final });
  });

  it('is a no-op when the host omits reportStage (back-compat)', () => {
    const ui = createUI(false);
    const planner = new StagePlanner(ui, true);

    expect(() => {
      planner.onOrgResolved({ isReuse: false, record: undefined });
      planner.reportDeploy();
      planner.reportPerms();
      planner.reportFinal();
    }).not.toThrow();
  });

  it('onOrgResolved is idempotent — only the first resolution builds the plan', () => {
    const ui = createUI();
    const planner = new StagePlanner(ui, false);

    planner.onOrgResolved({ isReuse: false, record: undefined });
    // A second resolution (shouldn't happen) must not re-emit or rebuild.
    planner.onOrgResolved({ isReuse: true, record: record({ isDeploymentDone: true }) });

    expect(ui.reportStage).toHaveBeenCalledTimes(1);
    expect(ui.reportStage).toHaveBeenNthCalledWith(1, { index: 1, total: 3, label: STAGE_LABELS.orgCreate });
  });

  it('reportFinal before any plan is built is a no-op (no crash)', () => {
    const ui = createUI();
    const planner = new StagePlanner(ui, true);

    expect(() => planner.reportFinal()).not.toThrow();
    expect(ui.reportStage).not.toHaveBeenCalled();
  });
});
