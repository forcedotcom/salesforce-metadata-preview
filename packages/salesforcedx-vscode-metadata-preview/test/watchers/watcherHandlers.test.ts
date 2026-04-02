import { registerWatcherEvents } from '../../src/watchers/watcherHandlers';

jest.mock('@salesforce/salesforcedx-preview-core', () => ({
  Logger: class {
    info = jest.fn();
    error = jest.fn();
  }
}));

describe('registerWatcherEvents', () => {
  const createWatcher = () => {
    const handlers: Record<string, (uri: { fsPath: string }) => Promise<void>> = {};

    return {
      watcher: {
        onDidChange: jest.fn((handler: (uri: { fsPath: string }) => Promise<void>) => {
          handlers.change = handler;
        }),
        onDidCreate: jest.fn((handler: (uri: { fsPath: string }) => Promise<void>) => {
          handlers.create = handler;
        }),
        onDidDelete: jest.fn((handler: (uri: { fsPath: string }) => Promise<void>) => {
          handlers.delete = handler;
        })
      },
      handlers
    };
  };

  it('marks preview org dirty on change and create events', async () => {
    const { watcher, handlers } = createWatcher();
    const orgManager = {
      markPreviewOrgDirty: jest.fn().mockResolvedValue(undefined),
      deleteAllPreviewOrgs: jest.fn().mockResolvedValue(undefined)
    };

    registerWatcherEvents(watcher as any, orgManager as any);
    await handlers.change({ fsPath: '/tmp/changed.cls' });
    await handlers.create({ fsPath: '/tmp/created.cls' });

    expect(orgManager.markPreviewOrgDirty).toHaveBeenCalledTimes(2);
    expect(orgManager.deleteAllPreviewOrgs).not.toHaveBeenCalled();
  });

  it('deletes preview orgs on delete events', async () => {
    const { watcher, handlers } = createWatcher();
    const orgManager = {
      markPreviewOrgDirty: jest.fn().mockResolvedValue(undefined),
      deleteAllPreviewOrgs: jest.fn().mockResolvedValue(undefined)
    };

    registerWatcherEvents(watcher as any, orgManager as any);
    await handlers.delete({ fsPath: '/tmp/deleted.cls' });

    expect(orgManager.deleteAllPreviewOrgs).toHaveBeenCalledTimes(1);
    expect(orgManager.markPreviewOrgDirty).not.toHaveBeenCalled();
  });

  it('swallows org manager errors to keep watcher handlers resilient', async () => {
    const { watcher, handlers } = createWatcher();
    const orgManager = {
      markPreviewOrgDirty: jest.fn().mockRejectedValue(new Error('mark failed')),
      deleteAllPreviewOrgs: jest.fn().mockRejectedValue(new Error('delete failed'))
    };

    registerWatcherEvents(watcher as any, orgManager as any);

    await expect(handlers.change({ fsPath: '/tmp/changed.cls' })).resolves.toBeUndefined();
    await expect(handlers.create({ fsPath: '/tmp/created.cls' })).resolves.toBeUndefined();
    await expect(handlers.delete({ fsPath: '/tmp/deleted.cls' })).resolves.toBeUndefined();
  });
});
