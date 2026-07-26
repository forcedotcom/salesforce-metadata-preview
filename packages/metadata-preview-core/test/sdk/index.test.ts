/**
 * Smoke test for the package's public surface: forces a compile of the index
 * barrel against a host's TypeScript config and sanity-checks the few runtime
 * exports (the rest are type-only and verified at compile time).
 */
import {
  LogLevel,
  PreviewStage,
  type ILogger,
  type IPreviewStorage,
  type IProjectFiles,
  type IUIService,
  type PreviewContext,
  type PreviewOrgRecord,
  type PreviewResult
} from '../../src';

describe('@salesforce/metadata-preview-core public surface', () => {
  it('exports LogLevel as a runtime enum with the documented ordering', () => {
    expect(LogLevel.DEBUG).toBe(0);
    expect(LogLevel.INFO).toBe(1);
    expect(LogLevel.WARN).toBe(2);
    expect(LogLevel.ERROR).toBe(3);
  });

  it('lets a host construct a PreviewOrgRecord with only required fields', () => {
    const record: PreviewOrgRecord = {
      orgId: '00DXX0000000000',
      username: 'preview@example.com',
      recordId: 'a00XX0000000000',
      instanceUrl: 'https://example.my.salesforce.com'
    };
    expect(record.orgId).toBe('00DXX0000000000');
    expect(record.isDeploymentDone).toBeUndefined();
  });

  it('accepts an in-memory IPreviewStorage that satisfies the contract', async () => {
    const records = new Map<string, PreviewOrgRecord>();
    const storage: IPreviewStorage = {
      async list() {
        return Array.from(records.values());
      },
      async get(orgId) {
        return records.get(orgId);
      },
      async save(record) {
        records.set(record.orgId, record);
      },
      async delete(orgId) {
        records.delete(orgId);
      }
    };
    await storage.save({
      orgId: '00DXX0000000001',
      username: 'a@b.c',
      recordId: 'a00XX0000000001',
      instanceUrl: 'https://i'
    });
    expect((await storage.list()).length).toBe(1);
    expect(await storage.get('00DXX0000000001')).toBeDefined();
    await storage.delete('00DXX0000000001');
    expect(await storage.get('00DXX0000000001')).toBeUndefined();
  });

  it('accepts an IProjectFiles implementation returning the { fsPaths } shape', async () => {
    const singlePath: IProjectFiles = {
      async getSourcePaths() {
        return { fsPaths: ['force-app/main/default'] };
      },
      async listPermissionSets() {
        return [];
      }
    };
    const multiPath: IProjectFiles = {
      async getSourcePaths() {
        return { fsPaths: ['/abs/one', '/abs/two'] };
      },
      async listPermissionSets() {
        return ['Preview_User'];
      }
    };
    expect(await singlePath.getSourcePaths()).toEqual({ fsPaths: ['force-app/main/default'] });
    expect(await multiPath.getSourcePaths()).toEqual({ fsPaths: ['/abs/one', '/abs/two'] });
    expect(await multiPath.listPermissionSets()).toEqual(['Preview_User']);
  });

  it('accepts an IUIService implementation', () => {
    const calls: string[] = [];
    const ui: IUIService = {
      showError: msg => calls.push(`E:${msg}`),
      showWarning: msg => calls.push(`W:${msg}`),
      showInfo: msg => calls.push(`I:${msg}`),
      withProgress: async (_title, task) => task()
    };
    ui.showInfo('hello');
    expect(calls).toEqual(['I:hello']);
  });

  it('lets a host narrow a PreviewResult discriminated union', () => {
    const ok: PreviewResult = { status: 'ok', stage: PreviewStage.Launch, frontdoorUrl: 'https://x' };
    const noPlugin: PreviewResult = { status: 'no-plugin' };
    const failed: PreviewResult = { status: 'failed', reason: 'pipeline-step-x' };

    const route = (r: PreviewResult): string => {
      switch (r.status) {
        case 'ok':
          // `frontdoorUrl` is present only for a Launch run, so it's optional on
          // the ok shape; a host coalesces to the stage when it's absent.
          return r.frontdoorUrl ?? r.stage;
        case 'no-plugin':
          return '404';
        case 'failed':
          return r.reason;
      }
    };

    expect(route(ok)).toBe('https://x');
    expect(route(noPlugin)).toBe('404');
    expect(route(failed)).toBe('pipeline-step-x');
  });

  it('lets a host build a PreviewContext from the SDK types alone', () => {
    const logger: ILogger = {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
      child: () => logger
    };
    const ctx: PreviewContext = {
      storage: {
        list: async () => [],
        get: async () => undefined,
        save: async () => undefined,
        delete: async () => undefined
      },
      projectFiles: {
        getSourcePaths: async () => ({ fsPaths: ['force-app/main/default'] }),
        listPermissionSets: async () => []
      },
      // Returning `null as never` keeps the test free of a real @salesforce/core
      // Connection while still satisfying the type. This callsite is never
      // invoked at runtime in this smoke test.
      getSourceConnection: async () => null as never,
      logger
    };
    expect(typeof ctx.getSourceConnection).toBe('function');
  });
});
