import { Connection } from '@salesforce/core';
import { IUIService } from '../../../src/sdk/uiService';
import { IPreviewStorage, PreviewOrgRecord } from '../../../src/sdk/previewStorage';
import { IProjectFiles } from '../../../src/sdk/projectFiles';
import { PreviewOrchestrator } from '../../../src/runtime/orchestrator/previewOrchestrator';
import { StepName } from '../../../src/runtime/orchestrator/steps/stepNameEnum';
import { OrgManager } from '../../../src/runtime/orgManager/orgManager';
import { SetupStepStrategy } from '../../../src/runtime/orchestrator/contracts/setupStep';
import { SetupContext, SetupStepResult } from '../../../src/runtime/orchestrator/contracts/setupContext';
import { ILogger } from '../../../src/sdk/logger';
import { ITelemetry } from '../../../src/sdk/telemetry';
import { CoreTelemetryEvent } from '../../../src/sdk/telemetryEvents';
import { createStubLogger } from '../../helpers/loggerTestUtils';

const createUiService = (): IUIService => ({
  showError: jest.fn(),
  showWarning: jest.fn(),
  showInfo: jest.fn(),
  withProgress: jest.fn(
    async <T>(_title: string, callback: () => Promise<T>): Promise<T> => callback()
  ) as unknown as IUIService['withProgress']
});

const createStorage = (): IPreviewStorage => ({
  list: jest.fn(async () => []),
  get: jest.fn(async () => undefined),
  save: jest.fn(async () => undefined),
  delete: jest.fn(async () => undefined)
});

const createProjectFiles = (): IProjectFiles => ({
  getSourcePaths: jest.fn(async () => ({ fsPaths: ['/tmp/project'] })),
  listPermissionSets: jest.fn(async () => [])
});

const createStep = (
  name: string
): SetupStepStrategy & {
  executeMock: jest.Mock<Promise<SetupStepResult>, [SetupContext]>;
  shouldExecuteMock: jest.Mock<boolean | Promise<boolean>, [SetupContext]>;
} => {
  const shouldExecuteMock = jest.fn<boolean | Promise<boolean>, [SetupContext]>(() => true);
  const executeMock = jest.fn<Promise<SetupStepResult>, [SetupContext]>(async () => ({
    success: true,
    message: `${name}-ok`
  }));

  return {
    name,
    shouldExecute: shouldExecuteMock,
    execute: executeMock,
    shouldExecuteMock,
    executeMock
  };
};

/** A telemetry sink that records every `sendEvent` call for assertions. */
interface RecordedEvent {
  name: string;
  properties?: Record<string, string>;
  measurements?: Record<string, number>;
}

const createRecordingTelemetry = (): { telemetry: ITelemetry; events: RecordedEvent[] } => {
  const events: RecordedEvent[] = [];
  const telemetry: ITelemetry = {
    sendEvent: jest.fn((name: string, properties?: Record<string, string>, measurements?: Record<string, number>) => {
      events.push({ name, properties, measurements });
    }),
    sendException: jest.fn(),
    startSpan: jest.fn(),
    withSpan: jest.fn(),
    createChild: jest.fn(),
    isTelemetryEnabled: jest.fn(() => true),
    dispose: jest.fn(async () => undefined)
  } as unknown as ITelemetry;
  return { telemetry, events };
};

describe('PreviewOrchestrator', () => {
  let logger: ILogger;

  beforeEach(() => {
    logger = createStubLogger();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('registers default setup steps', () => {
    const orchestrator = new PreviewOrchestrator(
      { storage: createStorage() } as unknown as OrgManager,
      createProjectFiles(),
      createUiService(),
      logger
    );
    const names = orchestrator
      .getStepRegistry()
      .getSteps()
      .map(step => step.name);
    expect(names).toEqual([
      StepName.GetOrCreateOrg,
      StepName.DeployMetadata,
      StepName.AssignPermissions,
      StepName.SeedData
    ]);
  });

  it('executes registered steps in order and returns handle from context', async () => {
    const connection = {} as unknown as Connection;
    const record = { orgId: 'orgX', username: 'u', recordId: 'rec', instanceUrl: 'i' } as PreviewOrgRecord;
    const orchestrator = new PreviewOrchestrator(
      { storage: createStorage() } as unknown as OrgManager,
      createProjectFiles(),
      createUiService(),
      logger
    );
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    const s1 = createStep('one');
    s1.executeMock.mockImplementation(async context => {
      context.connection = connection;
      context.record = record;
      return { success: true };
    });
    const s2 = createStep('two');
    registry.register(s1);
    registry.register(s2);

    const result = await orchestrator.setupPreviewOrg(true, {
      [StepName.DeployMetadata]: { timeout: 1234 }
    });

    expect(result.ok).toBe(true);
    expect(result.ok && result.handle.connection).toBe(connection);
    expect(result.ok && result.handle.record).toBe(record);
    expect(s1.shouldExecuteMock).toHaveBeenCalled();
    expect(s2.shouldExecuteMock).toHaveBeenCalled();
    expect(s1.executeMock).toHaveBeenCalledTimes(1);
    expect(s2.executeMock).toHaveBeenCalledTimes(1);
  });

  it('skips steps when shouldExecute is false', async () => {
    const orchestrator = new PreviewOrchestrator(
      { storage: createStorage() } as unknown as OrgManager,
      createProjectFiles(),
      createUiService(),
      logger
    );
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    const skipped = createStep('skip');
    skipped.shouldExecuteMock.mockResolvedValue(false);
    const executed = createStep('run');
    executed.executeMock.mockImplementation(async context => {
      context.connection = {} as Connection;
      context.record = { orgId: 'x' } as PreviewOrgRecord;
      return { success: true };
    });

    registry.register(skipped);
    registry.register(executed);

    await orchestrator.setupPreviewOrg();

    expect(skipped.executeMock).not.toHaveBeenCalled();
    expect(executed.executeMock).toHaveBeenCalledTimes(1);
  });

  it('stops executing when a step fails', async () => {
    const orchestrator = new PreviewOrchestrator(
      { storage: createStorage() } as unknown as OrgManager,
      createProjectFiles(),
      createUiService(),
      logger
    );
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    const s1 = createStep('one');
    // The failing step captured the originating error (BaseSetupStep stores it
    // on result.error); the orchestrator must thread it out for the engine.
    const captured = new Error('eligibility rejected');
    s1.executeMock.mockResolvedValue({ success: false, message: 'eligibility rejected', error: captured });
    const s2 = createStep('two');
    registry.register(s1);
    registry.register(s2);

    const result = await orchestrator.setupPreviewOrg();

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toBe(captured);
    // The failing step's message is threaded out as `reason` so the engine has a
    // human-usable fallback even when `error` is not an Error instance.
    expect(result.ok === false && result.reason).toBe('eligibility rejected');
    // This step carried no detail/fixable, so the outcome leaves both undefined.
    expect(result.ok === false && result.detail).toBeUndefined();
    expect(result.ok === false && result.fixable).toBeUndefined();
    expect(s1.executeMock).toHaveBeenCalledTimes(1);
    expect(s2.executeMock).not.toHaveBeenCalled();
  });

  it('carries sourceOrgId out to a PRE-org failure outcome (from context.sourceOrgId, no record yet)', async () => {
    const orchestrator = new PreviewOrchestrator(
      { storage: createStorage() } as unknown as OrgManager,
      createProjectFiles(),
      createUiService(),
      logger
    );
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    // The org step resolved the source org (captured onto context.sourceOrgId)
    // but then failed BEFORE a preview org was provisioned — so there is no
    // record, hence no orgId, but sourceOrgId must still reach the outcome so the
    // engine can lift it onto the failed run's telemetry.
    const orgStep = createStep(StepName.GetOrCreateOrg);
    orgStep.executeMock.mockImplementation(async context => {
      context.sourceOrgId = 'sandbox18';
      return { success: false, message: 'creation rejected' };
    });
    registry.register(orgStep);

    const result = await orchestrator.setupPreviewOrg();

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.sourceOrgId).toBe('sandbox18');
    expect(result.ok === false && result.orgId).toBeUndefined();
  });

  it('threads a failing step detail and fixable flag out to the outcome', async () => {
    const orchestrator = new PreviewOrchestrator(
      { storage: createStorage() } as unknown as OrgManager,
      createProjectFiles(),
      createUiService(),
      logger
    );
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    const s1 = createStep('deploy');
    // A deploy failure populates both `detail` (the component-failure summary)
    // and `fixable`; the orchestrator must thread both through unchanged.
    s1.executeMock.mockResolvedValue({
      success: false,
      message: 'Deployment failed. Preview will not be opened.',
      error: { response: { success: false } },
      detail: ['MyClass.cls: Unexpected token (42:0)'],
      fixable: true
    });
    registry.register(s1);

    const result = await orchestrator.setupPreviewOrg();

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.detail).toEqual(['MyClass.cls: Unexpected token (42:0)']);
    expect(result.ok === false && result.fixable).toBe(true);
  });

  it('fails with a human-usable reason when steps complete without setting connection or record', async () => {
    const orchestrator = new PreviewOrchestrator(
      { storage: createStorage() } as unknown as OrgManager,
      createProjectFiles(),
      createUiService(),
      logger
    );
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    const noOp = createStep('noop');
    registry.register(noOp);

    const result = await orchestrator.setupPreviewOrg();
    expect(result.ok).toBe(false);
    // This safety-net branch must still carry a reason so the engine never falls
    // back to the 'org-setup-failed' sentinel (the "reason is always usable"
    // contract holds on every failure branch, not just step-originated ones).
    expect(result.ok === false && result.reason).toBe('Preview setup did not produce a usable org connection');
  });

  it('stopAfter runs only the prefix through the named step and skips the rest (W-23459810)', async () => {
    const orchestrator = new PreviewOrchestrator(
      { storage: createStorage() } as unknown as OrgManager,
      createProjectFiles(),
      createUiService(),
      logger
    );
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    const first = createStep(StepName.GetOrCreateOrg);
    first.executeMock.mockImplementation(async context => {
      context.connection = {} as Connection;
      context.record = { orgId: 'x', username: 'u', recordId: 'r', instanceUrl: 'i' } as PreviewOrgRecord;
      return { success: true };
    });
    const second = createStep(StepName.DeployMetadata);
    registry.register(first);
    registry.register(second);

    const result = await orchestrator.setupPreviewOrg(false, undefined, StepName.GetOrCreateOrg);

    // Stops after the named step: first ran, second never executed, and the
    // handle from the prefix is still returned.
    expect(result.ok).toBe(true);
    expect(first.executeMock).toHaveBeenCalledTimes(1);
    expect(second.executeMock).not.toHaveBeenCalled();
  });

  it('stopAfter honors the boundary even when the named step is SKIPPED (no run-past footgun)', async () => {
    const orchestrator = new PreviewOrchestrator(
      { storage: createStorage() } as unknown as OrgManager,
      createProjectFiles(),
      createUiService(),
      logger
    );
    const registry = orchestrator.getStepRegistry();
    registry.clear();

    // getOrCreateOrg is SKIPPED (e.g. its precondition already holds — a reused
    // org means context.connection is set). The context already carries a usable
    // connection/record. The boundary must still fire so downstream steps
    // (deploy/assign) do NOT run past a `stopAfter: 'getOrCreateOrg'`.
    const first = createStep(StepName.GetOrCreateOrg);
    first.shouldExecuteMock.mockReturnValue(false);
    const second = createStep(StepName.DeployMetadata);
    registry.register(first);
    registry.register(second);

    // Seed context so setupPreviewOrg can still return a handle after the skip.
    // (shouldExecute=false means the step won't populate it, so a real caller
    // would have context.connection already; here we assert the break instead.)
    const result = await orchestrator.setupPreviewOrg(false, undefined, StepName.GetOrCreateOrg);

    expect(first.executeMock).not.toHaveBeenCalled();
    // The key assertion: deployMetadata NEVER runs past the skipped boundary.
    expect(second.shouldExecuteMock).not.toHaveBeenCalled();
    expect(second.executeMock).not.toHaveBeenCalled();
    // No connection/record was set (step skipped, none seeded) → ok:false, but
    // that's the "run only the prefix" contract, not a run-past.
    expect(result.ok).toBe(false);
  });

  describe('telemetry emission', () => {
    it('emits one setupStep event per EXECUTED step with step name, status, and durationMs', async () => {
      const { telemetry, events } = createRecordingTelemetry();
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        telemetry
      );
      const registry = orchestrator.getStepRegistry();
      registry.clear();

      const s1 = createStep(StepName.GetOrCreateOrg);
      s1.executeMock.mockImplementation(async context => {
        context.connection = {} as Connection;
        context.record = { orgId: 'x' } as PreviewOrgRecord;
        return { success: true };
      });
      const s2 = createStep(StepName.AssignPermissions);
      registry.register(s1);
      registry.register(s2);

      await orchestrator.setupPreviewOrg();

      const stepEvents = events.filter(e => e.name === CoreTelemetryEvent.SetupStep);
      expect(stepEvents).toHaveLength(2);
      // `orgId: 'x'` rides on both events: the org step populates `context.record`
      // (which persists across the shared context), so every step after it stamps it.
      expect(stepEvents[0].properties).toEqual({ step: StepName.GetOrCreateOrg, status: 'success', orgId: 'x' });
      expect(stepEvents[1].properties).toEqual({ step: StepName.AssignPermissions, status: 'success', orgId: 'x' });
      for (const event of stepEvents) {
        expect(typeof event.measurements?.durationMs).toBe('number');
        expect(event.measurements?.durationMs).toBeGreaterThanOrEqual(0);
      }
    });

    it('stamps BOTH sourceOrgId and orgId from context.record onto setupStep and deployScale', async () => {
      const { telemetry, events } = createRecordingTelemetry();
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        telemetry
      );
      const registry = orchestrator.getStepRegistry();
      registry.clear();

      // The org step populates BOTH identifiers; both are non-personal org IDs
      // and must ride on every event emitted from here on (triage correlation).
      const orgStep = createStep(StepName.GetOrCreateOrg);
      orgStep.executeMock.mockImplementation(async context => {
        context.connection = {} as Connection;
        context.record = { orgId: 'previewOrg18', sourceOrgId: 'sandbox18' } as PreviewOrgRecord;
        return { success: true };
      });
      const deploy = createStep(StepName.DeployMetadata);
      deploy.executeMock.mockResolvedValue({
        success: true,
        data: { deployResult: { response: { numberComponentsTotal: 3 } } }
      } as unknown as SetupStepResult);
      registry.register(orgStep);
      registry.register(deploy);

      await orchestrator.setupPreviewOrg();

      const stepEvents = events.filter(e => e.name === CoreTelemetryEvent.SetupStep);
      expect(stepEvents.length).toBeGreaterThan(0);
      for (const event of stepEvents) {
        expect(event.properties).toMatchObject({ sourceOrgId: 'sandbox18', orgId: 'previewOrg18' });
      }
      const scaleEvents = events.filter(e => e.name === CoreTelemetryEvent.DeployScale);
      expect(scaleEvents[0].properties).toEqual({
        scaleBucket: '1-10',
        sourceOrgId: 'sandbox18',
        orgId: 'previewOrg18'
      });
    });

    it.each([
      [true, 'true'],
      [false, 'false']
    ])('stamps reused:"%s" on the getOrCreateOrg step from result.data.isReuse=%s', async (isReuse, expected) => {
      const { telemetry, events } = createRecordingTelemetry();
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        telemetry
      );
      const registry = orchestrator.getStepRegistry();
      registry.clear();

      const orgStep = createStep(StepName.GetOrCreateOrg);
      orgStep.executeMock.mockImplementation(async context => {
        context.connection = {} as Connection;
        context.record = { orgId: 'x' } as PreviewOrgRecord;
        return { success: true, data: { isReuse } };
      });
      // A non-org step carrying isReuse must NOT be stamped — the flag is org-only.
      const other = createStep(StepName.DeployMetadata);
      other.executeMock.mockResolvedValue({ success: true, data: { isReuse } });
      registry.register(orgStep);
      registry.register(other);

      await orchestrator.setupPreviewOrg();

      const stepEvents = events.filter(e => e.name === CoreTelemetryEvent.SetupStep);
      expect(stepEvents[0].properties).toEqual({
        step: StepName.GetOrCreateOrg,
        status: 'success',
        reused: expected,
        orgId: 'x'
      });
      expect(stepEvents[1].properties).toEqual({ step: StepName.DeployMetadata, status: 'success', orgId: 'x' });
    });

    it('stamps attempt on the getOrCreateOrg step so retried runs can be excluded from latency', async () => {
      const { telemetry, events } = createRecordingTelemetry();
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        telemetry
      );
      const registry = orchestrator.getStepRegistry();
      registry.clear();

      const orgStep = createStep(StepName.GetOrCreateOrg);
      orgStep.executeMock.mockImplementation(async context => {
        context.connection = {} as Connection;
        context.record = { orgId: 'x' } as PreviewOrgRecord;
        return { success: true, data: { isReuse: true, attempt: 2 } };
      });
      registry.register(orgStep);

      await orchestrator.setupPreviewOrg();

      const stepEvents = events.filter(e => e.name === CoreTelemetryEvent.SetupStep);
      expect(stepEvents[0].properties).toEqual({
        step: StepName.GetOrCreateOrg,
        status: 'success',
        reused: 'true',
        attempt: '2',
        orgId: 'x'
      });
    });

    it('omits reused when the getOrCreateOrg step reports no isReuse', async () => {
      const { telemetry, events } = createRecordingTelemetry();
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        telemetry
      );
      const registry = orchestrator.getStepRegistry();
      registry.clear();

      const orgStep = createStep(StepName.GetOrCreateOrg);
      orgStep.executeMock.mockImplementation(async context => {
        context.connection = {} as Connection;
        context.record = { orgId: 'x' } as PreviewOrgRecord;
        return { success: true };
      });
      registry.register(orgStep);

      await orchestrator.setupPreviewOrg();

      const stepEvents = events.filter(e => e.name === CoreTelemetryEvent.SetupStep);
      expect(stepEvents[0].properties).toEqual({ step: StepName.GetOrCreateOrg, status: 'success', orgId: 'x' });
    });

    it('marks a failed step status:"failed" (derived from result.success, not a throw) and emits none past it', async () => {
      const { telemetry, events } = createRecordingTelemetry();
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        telemetry
      );
      const registry = orchestrator.getStepRegistry();
      registry.clear();

      // The step catches-and-returns its failure (success:false) rather than
      // throwing — status must still read 'failed'.
      const failing = createStep(StepName.GetOrCreateOrg);
      failing.executeMock.mockResolvedValue({ success: false, message: 'boom' });
      const never = createStep(StepName.DeployMetadata);
      registry.register(failing);
      registry.register(never);

      await orchestrator.setupPreviewOrg();

      const stepEvents = events.filter(e => e.name === CoreTelemetryEvent.SetupStep);
      expect(stepEvents).toHaveLength(1);
      expect(stepEvents[0].properties).toEqual({ step: StepName.GetOrCreateOrg, status: 'failed' });
      expect(never.executeMock).not.toHaveBeenCalled();
    });

    it('stamps sourceOrgId (but no orgId) on a PRE-org failed setupStep event from context.sourceOrgId', async () => {
      const { telemetry, events } = createRecordingTelemetry();
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        telemetry
      );
      const registry = orchestrator.getStepRegistry();
      registry.clear();

      // Source org resolved (captured onto context) but the org step then failed
      // before a preview org existed: the failed step event must carry sourceOrgId
      // for triage, and no orgId (no record yet).
      const failing = createStep(StepName.GetOrCreateOrg);
      failing.executeMock.mockImplementation(async context => {
        context.sourceOrgId = 'sandbox18';
        return { success: false, message: 'creation rejected' };
      });
      registry.register(failing);

      await orchestrator.setupPreviewOrg();

      const stepEvents = events.filter(e => e.name === CoreTelemetryEvent.SetupStep);
      expect(stepEvents).toHaveLength(1);
      expect(stepEvents[0].properties).toEqual({
        step: StepName.GetOrCreateOrg,
        status: 'failed',
        sourceOrgId: 'sandbox18'
      });
    });

    it.each(['seeded', 'partial', 'failed', 'skipped'])(
      'reports the seedData step outcome %s as the setupStep status; other steps stay success/failed',
      async seedStatus => {
        const { telemetry, events } = createRecordingTelemetry();
        const orchestrator = new PreviewOrchestrator(
          { storage: createStorage() } as unknown as OrgManager,
          createProjectFiles(),
          createUiService(),
          logger,
          telemetry
        );
        const registry = orchestrator.getStepRegistry();
        registry.clear();

        const org = createStep(StepName.GetOrCreateOrg);
        org.executeMock.mockImplementation(async context => {
          context.connection = {} as Connection;
          context.record = { orgId: 'x' } as PreviewOrgRecord;
          return { success: true, data: { status: 'partial' } };
        });
        const seed = createStep(StepName.SeedData);
        seed.executeMock.mockResolvedValue({ success: true, data: { status: seedStatus } });
        registry.register(org);
        registry.register(seed);

        await orchestrator.setupPreviewOrg();

        const stepEvents = events.filter(e => e.name === CoreTelemetryEvent.SetupStep);
        expect(stepEvents[0].properties).toEqual({ step: StepName.GetOrCreateOrg, status: 'success', orgId: 'x' });
        expect(stepEvents[1].properties).toEqual({ step: StepName.SeedData, status: seedStatus, orgId: 'x' });
      }
    );

    it('falls back to success/failed for seedData when it reports no valid status', async () => {
      const { telemetry, events } = createRecordingTelemetry();
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        telemetry
      );
      const registry = orchestrator.getStepRegistry();
      registry.clear();

      const seed = createStep(StepName.SeedData);
      seed.executeMock.mockResolvedValue({ success: true, data: { status: 'bogus' } });
      registry.register(seed);

      await orchestrator.setupPreviewOrg();

      const stepEvents = events.filter(e => e.name === CoreTelemetryEvent.SetupStep);
      expect(stepEvents[0].properties).toMatchObject({ step: StepName.SeedData, status: 'success' });
    });

    it('does NOT emit a setupStep event for a SKIPPED step', async () => {
      const { telemetry, events } = createRecordingTelemetry();
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        telemetry
      );
      const registry = orchestrator.getStepRegistry();
      registry.clear();

      const skipped = createStep(StepName.GetOrCreateOrg);
      skipped.shouldExecuteMock.mockResolvedValue(false);
      const executed = createStep(StepName.DeployMetadata);
      executed.executeMock.mockImplementation(async context => {
        context.connection = {} as Connection;
        context.record = { orgId: 'x' } as PreviewOrgRecord;
        return { success: true };
      });
      registry.register(skipped);
      registry.register(executed);

      await orchestrator.setupPreviewOrg();

      const stepStatuses = events.filter(e => e.name === CoreTelemetryEvent.SetupStep).map(e => e.properties?.step);
      expect(stepStatuses).toEqual([StepName.DeployMetadata]);
    });

    it('emits deployScale with a bucketed component count when the deploy SUCCEEDS', async () => {
      const { telemetry, events } = createRecordingTelemetry();
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        telemetry
      );
      const registry = orchestrator.getStepRegistry();
      registry.clear();

      // On success the DeployResult rides on data.deployResult.
      const deploy = createStep(StepName.DeployMetadata);
      deploy.executeMock.mockImplementation(async context => {
        context.connection = {} as Connection;
        context.record = { orgId: 'x' } as PreviewOrgRecord;
        return {
          success: true,
          data: { deployResult: { response: { numberComponentsTotal: 470 } } }
        } as unknown as SetupStepResult;
      });
      registry.register(deploy);

      await orchestrator.setupPreviewOrg();

      const scaleEvents = events.filter(e => e.name === CoreTelemetryEvent.DeployScale);
      expect(scaleEvents).toHaveLength(1);
      // The deploy step set `context.record`, so the org id rides on deployScale too.
      expect(scaleEvents[0].properties).toEqual({ scaleBucket: '201-500', orgId: 'x' });
    });

    it('emits deployScale even when the deploy FAILS (count rides on result.error)', async () => {
      const { telemetry, events } = createRecordingTelemetry();
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        telemetry
      );
      const registry = orchestrator.getStepRegistry();
      registry.clear();

      // On failure the raw DeployResult rides on result.error.
      const deploy = createStep(StepName.DeployMetadata);
      deploy.executeMock.mockResolvedValue({
        success: false,
        message: 'deploy failed',
        error: { response: { numberComponentsTotal: 5 } }
      } as unknown as SetupStepResult);
      registry.register(deploy);

      await orchestrator.setupPreviewOrg();

      const scaleEvents = events.filter(e => e.name === CoreTelemetryEvent.DeployScale);
      expect(scaleEvents).toHaveLength(1);
      expect(scaleEvents[0].properties).toEqual({ scaleBucket: '1-10' });
    });

    it('emits deployScale from the count captured on context when the deploy fails with NO DeployResult', async () => {
      const { telemetry, events } = createRecordingTelemetry();
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        telemetry
      );
      const registry = orchestrator.getStepRegistry();
      registry.clear();

      // A no-response failure (timeout / transport / auth): the deploy step
      // captured the attempted count on the context before the round-trip, then
      // failed with a plain Error that carries no DeployResult (no numberComponentsTotal).
      const deploy = createStep(StepName.DeployMetadata);
      deploy.executeMock.mockImplementation(async context => {
        context.deployComponentCount = 30;
        return {
          success: false,
          message: 'Deployment timed out after 180000ms',
          error: new Error('Deployment timed out after 180000ms')
        };
      });
      registry.register(deploy);

      await orchestrator.setupPreviewOrg();

      const scaleEvents = events.filter(e => e.name === CoreTelemetryEvent.DeployScale);
      expect(scaleEvents).toHaveLength(1);
      expect(scaleEvents[0].properties).toEqual({ scaleBucket: '11-50' });
    });

    it('never lets a throwing telemetry sink abort a preview (best-effort emission)', async () => {
      const throwingTelemetry = {
        sendEvent: jest.fn(() => {
          throw new Error('telemetry provider blew up');
        }),
        sendException: jest.fn(),
        startSpan: jest.fn(),
        withSpan: jest.fn(),
        createChild: jest.fn(),
        isTelemetryEnabled: jest.fn(() => true),
        dispose: jest.fn(async () => undefined)
      } as unknown as ITelemetry;

      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        throwingTelemetry
      );
      const registry = orchestrator.getStepRegistry();
      registry.clear();

      const step = createStep(StepName.GetOrCreateOrg);
      step.executeMock.mockImplementation(async context => {
        context.connection = {} as Connection;
        context.record = { orgId: 'x' } as PreviewOrgRecord;
        return { success: true };
      });
      registry.register(step);

      const result = await orchestrator.setupPreviewOrg();

      // The sink threw on every emit, but the preview still completed.
      expect(result.ok).toBe(true);
      expect(throwingTelemetry.sendEvent).toHaveBeenCalled();
    });

    it('does NOT emit deployScale when the deploy result carries no component total', async () => {
      const { telemetry, events } = createRecordingTelemetry();
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        telemetry
      );
      const registry = orchestrator.getStepRegistry();
      registry.clear();

      const deploy = createStep(StepName.DeployMetadata);
      deploy.executeMock.mockImplementation(async context => {
        context.connection = {} as Connection;
        context.record = { orgId: 'x' } as PreviewOrgRecord;
        return { success: true };
      });
      registry.register(deploy);

      await orchestrator.setupPreviewOrg();

      expect(events.filter(e => e.name === CoreTelemetryEvent.DeployScale)).toHaveLength(0);
    });
  });
});
