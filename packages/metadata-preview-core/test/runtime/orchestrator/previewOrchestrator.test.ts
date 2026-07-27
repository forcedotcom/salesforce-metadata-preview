import { Connection } from '@salesforce/core';
import { IUIService } from '../../../src/sdk/uiService';
import { IPreviewStorage, PreviewOrgRecord } from '../../../src/sdk/previewStorage';
import { IProjectFiles } from '../../../src/sdk/projectFiles';
import { PreviewOrchestrator } from '../../../src/runtime/orchestrator/previewOrchestrator';
import { OrgManager } from '../../../src/runtime/orgManager/orgManager';
import { SetupStepStrategy } from '../../../src/runtime/orchestrator/contracts/setupStep';
import { SetupContext, SetupStepResult } from '../../../src/runtime/orchestrator/contracts/setupContext';
import { ILogger } from '../../../src/sdk/logger';
import { PreviewHook } from '../../../src/sdk/previewHook';
import { createStubLogger } from '../../helpers/loggerTestUtils';

const createUiService = (): IUIService => ({
  showError: jest.fn(),
  showWarning: jest.fn(),
  showInfo: jest.fn(),
  withProgress: jest.fn(async <T>(_title: string, callback: () => Promise<T>): Promise<T> =>
    callback()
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
    expect(names).toEqual(['getOrCreateOrg', 'deployMetadata', 'assignPermissions']);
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
      deployMetadata: { timeout: 1234 }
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

    const first = createStep('getOrCreateOrg');
    first.executeMock.mockImplementation(async context => {
      context.connection = {} as Connection;
      context.record = { orgId: 'x', username: 'u', recordId: 'r', instanceUrl: 'i' } as PreviewOrgRecord;
      return { success: true };
    });
    const second = createStep('deployMetadata');
    registry.register(first);
    registry.register(second);

    const result = await orchestrator.setupPreviewOrg(false, undefined, 'getOrCreateOrg');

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
    const first = createStep('getOrCreateOrg');
    first.shouldExecuteMock.mockReturnValue(false);
    const second = createStep('deployMetadata');
    registry.register(first);
    registry.register(second);

    // Seed context so setupPreviewOrg can still return a handle after the skip.
    // (shouldExecute=false means the step won't populate it, so a real caller
    // would have context.connection already; here we assert the break instead.)
    const result = await orchestrator.setupPreviewOrg(false, undefined, 'getOrCreateOrg');

    expect(first.executeMock).not.toHaveBeenCalled();
    // The key assertion: deployMetadata NEVER runs past the skipped boundary.
    expect(second.shouldExecuteMock).not.toHaveBeenCalled();
    expect(second.executeMock).not.toHaveBeenCalled();
    // No connection/record was set (step skipped, none seeded) → ok:false, but
    // that's the "run only the prefix" contract, not a run-past.
    expect(result.ok).toBe(false);
  });

  describe('PreviewHook registration', () => {
    /**
     * Seed an anchor step that populates connection/record on execute so hook
     * `shouldExecute`-gate (connection+record required) is satisfied when the
     * anchor's after-hooks fire.
     */
    const createAnchorStep = (name: string) => {
      const step = createStep(name);
      step.executeMock.mockImplementation(async context => {
        context.connection = {} as Connection;
        context.record = { orgId: 'x', username: 'u', recordId: 'r', instanceUrl: 'i' } as PreviewOrgRecord;
        return { success: true };
      });
      return step;
    };

    /** Minimal hook factory — the run() spy is exposed so tests can assert on invocation and order. */
    const createHook = (
      name: string,
      position: 'pre' | 'post',
      step: string,
      overrides: Partial<PreviewHook> = {}
    ): PreviewHook & { runMock: jest.Mock } => {
      const runMock = jest.fn(async () => {});
      return {
        name,
        phase: { position, step },
        run: runMock,
        runMock,
        ...overrides
      } as PreviewHook & { runMock: jest.Mock };
    };

    it('splices a `pre` hook immediately before its anchor step in the registry', () => {
      const hook = createHook('preDeploy', 'pre', 'deployMetadata');
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        [hook]
      );

      const names = orchestrator
        .getStepRegistry()
        .getSteps()
        .map(s => s.name);
      expect(names).toEqual(['getOrCreateOrg', 'hook:preDeploy', 'deployMetadata', 'assignPermissions']);
    });

    it('splices a `post` hook immediately after its anchor step in the registry', () => {
      const hook = createHook('postDeploy', 'post', 'deployMetadata');
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        [hook]
      );

      const names = orchestrator
        .getStepRegistry()
        .getSteps()
        .map(s => s.name);
      expect(names).toEqual(['getOrCreateOrg', 'deployMetadata', 'hook:postDeploy', 'assignPermissions']);
    });

    it('preserves caller-supplied registration order for hooks anchored to the same phase', () => {
      const first = createHook('publishA', 'post', 'deployMetadata');
      const second = createHook('publishB', 'post', 'deployMetadata');
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        [first, second]
      );

      const names = orchestrator
        .getStepRegistry()
        .getSteps()
        .map(s => s.name);
      expect(names).toEqual([
        'getOrCreateOrg',
        'deployMetadata',
        'hook:publishA',
        'hook:publishB',
        'assignPermissions'
      ]);
    });

    it('throws at construction on duplicate hook names (fail-fast collision protection)', () => {
      const a = createHook('sameName', 'post', 'deployMetadata');
      const b = createHook('sameName', 'pre', 'assignPermissions');
      expect(
        () =>
          new PreviewOrchestrator(
            { storage: createStorage() } as unknown as OrgManager,
            createProjectFiles(),
            createUiService(),
            logger,
            [a, b]
          )
      ).toThrow(/Duplicate PreviewHook name: 'sameName'/);
    });

    it('logs at info and skips a hook whose anchor is not a registered step (no throw)', () => {
      const hook = createHook('orphan', 'post', 'nonExistentStep');
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        [hook]
      );

      // Registry is unchanged (defaults only) — orphan hook was dropped.
      const names = orchestrator
        .getStepRegistry()
        .getSteps()
        .map(s => s.name);
      expect(names).toEqual(['getOrCreateOrg', 'deployMetadata', 'assignPermissions']);

      // The `info` log lives on the child logger; the stub `child()` returns the
      // same stub so a single info spy covers both.
      const infoCalls = (logger.info as jest.Mock).mock.calls.map(c => String(c[0]));
      expect(infoCalls.some(msg => msg.includes("'nonExistentStep'") && msg.includes('not a registered step'))).toBe(
        true
      );
    });

    it('invokes a registered `post` hook during setup with a narrowed HookContext', async () => {
      // Target a DEFAULT anchor ('deployMetadata') so the constructor's splicing
      // path is what wires the hook into the pipeline — this exercises the full
      // splice → execute flow, not a manually-registered wrapper.
      const hook = createHook('postDeploy', 'post', 'deployMetadata');
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        [hook]
      );
      // Swap the default steps for stubs so we don't hit the real
      // GetOrCreateOrg/DeployMetadata; keep the spliced hook wrapper in place.
      const registry = orchestrator.getStepRegistry();
      const steps = registry.getSteps();
      registry.clear();
      const getOrCreate = createAnchorStep('getOrCreateOrg');
      const deploy = createStep('deployMetadata');
      // The wrapped hook step is the third entry (getOrCreateOrg, deploy, hook:postDeploy, assignPermissions).
      const hookStep = steps.find(s => s.name === 'hook:postDeploy')!;
      const assign = createStep('assignPermissions');
      registry.register(getOrCreate);
      registry.register(deploy);
      registry.register(hookStep);
      registry.register(assign);

      const result = await orchestrator.setupPreviewOrg();

      expect(result.ok).toBe(true);
      expect(hook.runMock).toHaveBeenCalledTimes(1);
      const hookContext = hook.runMock.mock.calls[0][0];
      // Narrowed HookContext — connection, record, projectFiles, logger only.
      expect(hookContext.connection).toBeDefined();
      expect(hookContext.record.orgId).toBe('x');
      expect(hookContext.projectFiles).toBeDefined();
      expect(hookContext.logger).toBeDefined();
      // Internal plumbing must NOT leak.
      expect((hookContext as unknown as { results?: unknown }).results).toBeUndefined();
      expect((hookContext as unknown as { stepConfigs?: unknown }).stepConfigs).toBeUndefined();
      expect((hookContext as unknown as { uiService?: unknown }).uiService).toBeUndefined();
    });

    it('halts the pipeline and surfaces the hook error when a hook throws', async () => {
      const boom = new Error('publish failed');
      (boom as Error & { componentErrors?: string[] }).componentErrors = ['ItemA: bad'];
      const failingHook: PreviewHook & { runMock: jest.Mock } = createHook('badPublish', 'post', 'deployMetadata');
      failingHook.runMock.mockRejectedValueOnce(boom);

      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        [failingHook]
      );
      const registry = orchestrator.getStepRegistry();
      const spliced = registry.getSteps();
      const hookStep = spliced.find(s => s.name === 'hook:badPublish')!;
      registry.clear();

      const getOrCreate = createAnchorStep('getOrCreateOrg');
      const deploy = createStep('deployMetadata');
      const trailing = createStep('assignPermissions');
      registry.register(getOrCreate);
      registry.register(deploy);
      registry.register(hookStep);
      registry.register(trailing);

      const result = await orchestrator.setupPreviewOrg();

      expect(result.ok).toBe(false);
      // Original error (with componentErrors[] intact) is threaded out — the
      // engine's toFailedResult() relies on this to surface component errors.
      expect(result.ok === false && result.error).toBe(boom);
      expect(result.ok === false && (result.error as Error & { componentErrors?: string[] }).componentErrors).toEqual([
        'ItemA: bad'
      ]);
      // The user-facing `reason` attributes the failure to the hook by name so a
      // host reading PreviewResult.reason can tell a hook broke, not a step.
      expect(result.ok === false && result.reason).toBe(`Hook 'badPublish' failed: publish failed`);
      // Steps after the failing hook must not run.
      expect(trailing.executeMock).not.toHaveBeenCalled();
    });

    it('treats a `shouldRun` predicate error as false (broken predicate never halts the pipeline)', async () => {
      const runMock = jest.fn(async () => {});
      const shouldRun = jest.fn(() => {
        throw new Error('predicate is broken');
      });
      const hook: PreviewHook & { runMock: jest.Mock } = {
        name: 'flaky',
        phase: { position: 'post', step: 'deployMetadata' },
        shouldRun,
        run: runMock,
        runMock
      } as PreviewHook & { runMock: jest.Mock };

      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        [hook]
      );
      const registry = orchestrator.getStepRegistry();
      const spliced = registry.getSteps();
      const hookStep = spliced.find(s => s.name === 'hook:flaky')!;
      registry.clear();

      registry.register(createAnchorStep('getOrCreateOrg'));
      registry.register(createStep('deployMetadata'));
      registry.register(hookStep);

      const result = await orchestrator.setupPreviewOrg();

      // Predicate threw → hook is skipped, pipeline still succeeds.
      expect(result.ok).toBe(true);
      expect(hook.runMock).not.toHaveBeenCalled();
    });

    it('drops a pre:getOrCreateOrg hook at registration and warns (unreachable — no live connection/record yet)', async () => {
      // A pre-hook on getOrCreateOrg can never fire: HookSetupStep requires a
      // live connection+record in its gate, and getOrCreateOrg is the step
      // that populates them. Rather than silently splicing an unreachable step
      // into the registry, PreviewOrchestrator drops it and warns.
      const hook = createHook('early', 'pre', 'getOrCreateOrg');
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        [hook]
      );

      // No `hook:early` step is spliced into the registry.
      const registry = orchestrator.getStepRegistry();
      const spliced = registry.getSteps();
      expect(spliced.find(s => s.name === 'hook:early')).toBeUndefined();
      expect(hook.runMock).not.toHaveBeenCalled();
    });

    it('respects stopAfter — a hook past the boundary does not execute', async () => {
      const hook = createHook('lateHook', 'post', 'deployMetadata');
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        [hook]
      );
      const registry = orchestrator.getStepRegistry();
      const spliced = registry.getSteps();
      const hookStep = spliced.find(s => s.name === 'hook:lateHook')!;
      registry.clear();

      const first = createAnchorStep('getOrCreateOrg');
      const second = createStep('deployMetadata');
      registry.register(first);
      registry.register(second);
      registry.register(hookStep);

      // stopAfter: 'getOrCreateOrg' — pipeline must stop before deployMetadata
      // and, transitively, before the post-hook attached to it.
      const result = await orchestrator.setupPreviewOrg(false, undefined, 'getOrCreateOrg');

      expect(result.ok).toBe(true);
      expect(first.executeMock).toHaveBeenCalledTimes(1);
      expect(second.executeMock).not.toHaveBeenCalled();
      expect(hook.runMock).not.toHaveBeenCalled();
    });

    it('does NOT run a `post` hook when its anchor is skipped by shouldExecute', async () => {
      // Contract: "post hooks fire only if the anchor succeeded." An anchor
      // whose `shouldExecute` returns false never runs — so its post-hook
      // must also skip, even though connection/record are populated.
      const hook = createHook('afterSkipped', 'post', 'skippable');
      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger
      );
      // The default constructor didn't see this anchor name; wire the hook by
      // hand so we control the anchor and its shouldExecute gate.
      const registry = orchestrator.getStepRegistry();
      registry.clear();

      // Seed connection/record via getOrCreateOrg so the hook's own
      // connection+record gate passes — this proves the skip is due to the
      // ANCHOR gate, not the record gate.
      const seed = createAnchorStep('getOrCreateOrg');
      const skippable = createStep('skippable');
      skippable.shouldExecuteMock.mockReturnValue(false);
      registry.register(seed);
      registry.register(skippable);
      // Splice the hook manually to skip the constructor path.
      const { HookSetupStep } = jest.requireActual('../../../src/runtime/orchestrator/hookSetupStep');
      registry.register(new HookSetupStep(hook, skippable, 'post'));

      const result = await orchestrator.setupPreviewOrg();

      expect(result.ok).toBe(true);
      expect(skippable.executeMock).not.toHaveBeenCalled();
      expect(hook.runMock).not.toHaveBeenCalled();
    });

    it('retries a failing hook when its stepConfig sets maxRetries', async () => {
      // Contract: "retries, timeouts, and stopAfter apply uniformly." A hook
      // whose stepConfig sets maxRetries must actually retry — this exercises
      // the throw-from-doExecute path in HookSetupStep (an earlier version
      // swallowed the error, disabling the retry loop).
      const runMock = jest.fn<Promise<void>, []>();
      runMock
        .mockRejectedValueOnce(new Error('flaky-1'))
        .mockRejectedValueOnce(new Error('flaky-2'))
        .mockResolvedValueOnce(undefined);
      const hook: PreviewHook & { runMock: jest.Mock } = {
        name: 'retriable',
        phase: { position: 'post', step: 'deployMetadata' },
        run: runMock,
        runMock
      } as PreviewHook & { runMock: jest.Mock };

      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        [hook]
      );

      // Force the hook step to declare its errors retryable — the base retry
      // loop only retries when isRetryable() returns true. Overriding on the
      // spliced instance is the least-invasive way to prove the retry loop
      // fires end-to-end.
      const registry = orchestrator.getStepRegistry();
      const spliced = registry.getSteps();
      const hookStep = spliced.find(s => s.name === 'hook:retriable')!;
      (hookStep as unknown as { isRetryable: (e: unknown) => boolean }).isRetryable = () => true;
      registry.clear();

      registry.register(createAnchorStep('getOrCreateOrg'));
      registry.register(createStep('deployMetadata'));
      registry.register(hookStep);

      // Configure retries on the hook, keyed by its RAW name (not the internal
      // `hook:` prefix) — this doubles as coverage of the config-key contract.
      const result = await orchestrator.setupPreviewOrg(false, {
        retriable: { maxRetries: 3, retryDelayMs: 1, maxRetryDelayMs: 1 } as never
      });

      expect(result.ok).toBe(true);
      // 2 failures + 1 success = 3 invocations. Proves the retry loop actually
      // saw the throw; a swallowed error would have called run() exactly once.
      expect(runMock).toHaveBeenCalledTimes(3);
    });

    it('reads per-step config keyed by the hook name (not the internal `hook:` prefix)', async () => {
      // A hook that runs too fast to trigger the 1ms timeout would pass either
      // way — instead we assert the config path directly: set a tiny timeout
      // under the RAW hook name and a slow hook body, and expect a timeout.
      // If the runtime keyed on the prefixed name, the timeout would not apply
      // and this test would hang past the 50ms guard.
      const runMock = jest.fn(async () => {
        await new Promise(resolve => setTimeout(resolve, 200));
      });
      const hook: PreviewHook & { runMock: jest.Mock } = {
        name: 'slowHook',
        phase: { position: 'post', step: 'deployMetadata' },
        run: runMock,
        runMock
      } as PreviewHook & { runMock: jest.Mock };

      const orchestrator = new PreviewOrchestrator(
        { storage: createStorage() } as unknown as OrgManager,
        createProjectFiles(),
        createUiService(),
        logger,
        [hook]
      );
      const registry = orchestrator.getStepRegistry();
      const spliced = registry.getSteps();
      const hookStep = spliced.find(s => s.name === 'hook:slowHook')!;
      registry.clear();

      registry.register(createAnchorStep('getOrCreateOrg'));
      registry.register(createStep('deployMetadata'));
      registry.register(hookStep);

      const result = await orchestrator.setupPreviewOrg(false, {
        slowHook: { timeout: 5 } as never
      });

      // A short timeout under the raw name fired → the hook step failed with a
      // timeout error, halting the pipeline. If config lookup used the
      // prefixed name, the default timeout would apply and the hook would
      // succeed.
      expect(result.ok).toBe(false);
      expect(result.ok === false && String((result.error as Error)?.message ?? result.reason)).toMatch(/Timed out/);
    });
  });
});
