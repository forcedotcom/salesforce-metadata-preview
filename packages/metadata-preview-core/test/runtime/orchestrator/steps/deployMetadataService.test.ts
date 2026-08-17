import { Connection } from '@salesforce/core';
import {
  ComponentSet,
  DestructiveChangesType,
  RegistryAccess,
  SourceComponent
} from '@salesforce/source-deploy-retrieve';
import {
  deployMetadata,
  computeDeletions
} from '../../../../src/runtime/orchestrator/steps/deployMetadata/deployMetadata';
import { DeployedComponent } from '../../../../src/sdk/previewStorage';
import { ILogger } from '../../../../src/sdk/logger';
import { createStubLogger } from '../../../helpers/loggerTestUtils';

jest.mock('@salesforce/source-deploy-retrieve', () => ({
  ComponentSet: {
    fromSource: jest.fn()
  },
  DestructiveChangesType: {
    POST: 'post',
    PRE: 'pre'
  },
  // A destructive member is added as a fileless SourceComponent whose `type` is
  // a registry-resolved MetadataType. The real classes need SDR's registry; the
  // stubs below capture just enough (name + resolved type) to assert on `add`.
  RegistryAccess: class {
    getTypeByName(name: string) {
      return { name };
    }
  },
  SourceComponent: class {
    name: string;
    type: { name: string };
    constructor(props: { name: string; type: { name: string } }) {
      this.name = props.name;
      this.type = props.type;
    }
  }
}));

describe('deployMetadata service', () => {
  let logger: ILogger;

  beforeEach(() => {
    logger = createStubLogger();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const createConnection = () =>
    ({
      getUsername: jest.fn(() => 'preview@example.com')
    }) as unknown as Connection;

  // Build a fake ComponentSet whose getSourceComponents() reports the given
  // on-disk components (as SourceComponent-like { fullName, type: { name } }),
  // and whose deploy() resolves to a stub with the supplied pollStatus.
  const mockComponentSet = (
    onDisk: DeployedComponent[],
    deployImpl?: () => Promise<any>
  ): { add: jest.Mock; deploy: jest.Mock } => {
    const add = jest.fn();
    const deploy =
      deployImpl ??
      jest.fn(async () => ({
        onUpdate: jest.fn(),
        onFinish: jest.fn(),
        pollStatus: jest.fn(async () => ({ response: { success: true } }))
      }));
    const set = {
      add,
      deploy,
      getSourceComponents: () => ({
        toArray: () => onDisk.map(c => ({ fullName: c.fullName, type: { name: c.type } }))
      })
    };
    (ComponentSet.fromSource as jest.Mock).mockReturnValue(set as any);
    return { add, deploy: deploy as jest.Mock };
  };

  it('deploys and returns poll result + baseline without timeout', async () => {
    const pollStatus = jest.fn(async () => ({ response: { success: true } }));
    let updateHandler: ((response: any) => void) | undefined;
    const onUpdate = jest.fn((handler: (response: any) => void) => {
      updateHandler = handler;
    });
    const onFinish = jest.fn();

    mockComponentSet(
      [{ fullName: 'MyClass', type: 'ApexClass' }],
      jest.fn(async () => ({ onUpdate, onFinish, pollStatus }))
    );

    const result = await deployMetadata(createConnection(), { fsPaths: ['/tmp/src'] }, logger);
    expect(result.deployResult.response.success).toBe(true);
    expect(result.deployedComponents).toEqual([{ fullName: 'MyClass', type: 'ApexClass' }]);
    expect(pollStatus).toHaveBeenCalled();
    expect(onUpdate).toHaveBeenCalled();
    // No onFinish handler is registered; the timeout timer is cleared in a
    // finally block on every path instead.
    expect(onFinish).not.toHaveBeenCalled();
    updateHandler?.({
      status: 'InProgress',
      numberComponentsDeployed: 1,
      numberComponentsTotal: 3
    });
  });

  it('returns deploy result when response is unsuccessful', async () => {
    mockComponentSet(
      [],
      jest.fn(async () => ({
        onUpdate: jest.fn(),
        onFinish: jest.fn(),
        pollStatus: jest.fn(async () => ({
          response: {
            success: false,
            details: {
              componentFailures: [{ fullName: 'ApexClass1' }]
            }
          }
        }))
      }))
    );

    const result = await deployMetadata(createConnection(), { fsPaths: ['/tmp/src'] }, logger);
    expect(result.deployResult.response.success).toBe(false);
  });

  it('rejects when timeout is exceeded', async () => {
    const pollStatus = jest.fn(
      () =>
        new Promise(resolve => {
          setTimeout(() => resolve({ response: { success: true } }), 5000);
        })
    );

    mockComponentSet(
      [],
      jest.fn(async () => ({ onUpdate: jest.fn(), onFinish: jest.fn(), pollStatus }))
    );

    const pending = deployMetadata(createConnection(), { fsPaths: ['/tmp/src'] }, logger, 1000).catch(
      error => error as Error
    );
    await jest.advanceTimersByTimeAsync(1001);
    const error = (await pending) as Error;
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('Deployment timed out after 1000ms');
  });

  it('accepts an array of source paths via fsPaths', async () => {
    mockComponentSet([]);
    await deployMetadata(createConnection(), { fsPaths: ['/a', '/b'] }, logger);
    expect(ComponentSet.fromSource as jest.Mock).toHaveBeenCalledWith(['/a', '/b']);
  });

  it('passes the connection through to ComponentSet.deploy', async () => {
    const { deploy } = mockComponentSet([]);
    const conn = createConnection();
    await deployMetadata(conn, { fsPaths: ['/tmp/src'] }, logger);
    expect(deploy).toHaveBeenCalledWith(
      expect.objectContaining({
        usernameOrConnection: conn
      })
    );
  });

  describe('destructive diff', () => {
    it('does NOT mark anything destructive when no baseline is passed (feature off / first deploy)', async () => {
      const { add } = mockComponentSet([{ fullName: 'Keep', type: 'ApexClass' }]);
      await deployMetadata(createConnection(), { fsPaths: ['/tmp/src'] }, logger, undefined, 'u');
      expect(add).not.toHaveBeenCalled();
    });

    it('does NOT mark anything destructive when the baseline matches disk exactly', async () => {
      const onDisk = [{ fullName: 'A', type: 'ApexClass' }];
      const { add } = mockComponentSet(onDisk);
      await deployMetadata(createConnection(), { fsPaths: ['/tmp/src'] }, logger, undefined, 'u', onDisk);
      expect(add).not.toHaveBeenCalled();
    });

    it('marks a component removed from disk as a destructive POST member', async () => {
      // Baseline had A and B; disk now has only A → B was deleted.
      const { add } = mockComponentSet([{ fullName: 'A', type: 'ApexClass' }]);
      await deployMetadata(createConnection(), { fsPaths: ['/tmp/src'] }, logger, undefined, 'u', [
        { fullName: 'A', type: 'ApexClass' },
        { fullName: 'B', type: 'ApexClass' }
      ]);
      expect(add).toHaveBeenCalledTimes(1);
      // Added as a fileless SourceComponent (name = fullName, type resolved via
      // the registry), NOT a plain object; a plain object silently misroutes to
      // package.xml and fails the deploy.
      const [component, deletionType] = add.mock.calls[0];
      expect(component).toBeInstanceOf(SourceComponent);
      expect(component.name).toBe('B');
      expect(component.type).toEqual({ name: 'ApexClass' });
      expect(deletionType).toBe(DestructiveChangesType.POST);
    });

    it('treats an empty-array baseline as valid (nothing was deployed before), no deletions', async () => {
      const { add } = mockComponentSet([{ fullName: 'A', type: 'ApexClass' }]);
      await deployMetadata(createConnection(), { fsPaths: ['/tmp/src'] }, logger, undefined, 'u', []);
      expect(add).not.toHaveBeenCalled();
    });

    it('does NOT confuse same fullName across different types', async () => {
      // Baseline: Foo as ApexClass and Foo as CustomObject. Disk keeps only the
      // ApexClass → the CustomObject Foo is the sole deletion.
      const { add } = mockComponentSet([{ fullName: 'Foo', type: 'ApexClass' }]);
      await deployMetadata(createConnection(), { fsPaths: ['/tmp/src'] }, logger, undefined, 'u', [
        { fullName: 'Foo', type: 'ApexClass' },
        { fullName: 'Foo', type: 'CustomObject' }
      ]);
      expect(add).toHaveBeenCalledTimes(1);
      const [component, deletionType] = add.mock.calls[0];
      expect(component).toBeInstanceOf(SourceComponent);
      expect(component.name).toBe('Foo');
      expect(component.type).toEqual({ name: 'CustomObject' });
      expect(deletionType).toBe(DestructiveChangesType.POST);
    });

    it('skips a deletion whose type the registry cannot resolve, still marking the resolvable ones', async () => {
      // A stale baseline entry whose metadata type no longer resolves (e.g. a
      // type renamed/removed across an SDR upgrade) must NOT throw and block the
      // whole deploy. It is skipped (fail-safe: the component lingers), while
      // every resolvable deletion is still marked destructive.
      jest.spyOn(RegistryAccess.prototype, 'getTypeByName').mockImplementation((name: string) => {
        if (name === 'GoneType') throw new Error(`Missing metadata type definition for ${name}`);
        return { name } as any;
      });
      // Baseline had A (ApexClass) and X (GoneType); disk has neither → both
      // removed, but only A can be resolved and marked.
      const { add } = mockComponentSet([]);
      await deployMetadata(createConnection(), { fsPaths: ['/tmp/src'] }, logger, undefined, 'u', [
        { fullName: 'A', type: 'ApexClass' },
        { fullName: 'X', type: 'GoneType' }
      ]);

      expect(add).toHaveBeenCalledTimes(1);
      const [component, deletionType] = add.mock.calls[0];
      expect(component).toBeInstanceOf(SourceComponent);
      expect(component.name).toBe('A');
      expect(deletionType).toBe(DestructiveChangesType.POST);
    });

    it('the returned baseline is the constructive on-disk set, NOT including destructive members', async () => {
      mockComponentSet([{ fullName: 'A', type: 'ApexClass' }]);
      const result = await deployMetadata(createConnection(), { fsPaths: ['/tmp/src'] }, logger, undefined, 'u', [
        { fullName: 'A', type: 'ApexClass' },
        { fullName: 'B', type: 'ApexClass' }
      ]);
      // B was deleted (marked destructive); the baseline persisted for next time
      // is the current disk (A only), so a later re-add of B is a fresh add.
      expect(result.deployedComponents).toEqual([{ fullName: 'A', type: 'ApexClass' }]);
    });
  });

  describe('computeDeletions', () => {
    it('returns baseline components absent from disk', () => {
      expect(
        computeDeletions(
          [
            { fullName: 'A', type: 'ApexClass' },
            { fullName: 'B', type: 'ApexClass' }
          ],
          [{ fullName: 'A', type: 'ApexClass' }]
        )
      ).toEqual([{ fullName: 'B', type: 'ApexClass' }]);
    });

    it('returns [] when nothing was removed', () => {
      const set = [{ fullName: 'A', type: 'ApexClass' }];
      expect(computeDeletions(set, set)).toEqual([]);
    });

    it('returns [] for an empty baseline', () => {
      expect(computeDeletions([], [{ fullName: 'A', type: 'ApexClass' }])).toEqual([]);
    });

    it('keys on both type and fullName (same name, different type is not a match)', () => {
      expect(
        computeDeletions([{ fullName: 'Foo', type: 'CustomObject' }], [{ fullName: 'Foo', type: 'ApexClass' }])
      ).toEqual([{ fullName: 'Foo', type: 'CustomObject' }]);
    });
  });
});
