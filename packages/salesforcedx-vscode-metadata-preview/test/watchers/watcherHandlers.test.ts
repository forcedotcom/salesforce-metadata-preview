import { registerWatcherEvents } from '../../src/watchers/watcherHandlers';

jest.mock('../../src/platform/VSCodeLogger', () => ({
  VSCodeLogger: class {
    info = jest.fn();
    warn = jest.fn();
    error = jest.fn();
    debug = jest.fn();
  }
}));

describe('registerWatcherEvents', () => {
  const createLogger = () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn()
  });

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
      markPreviewOrgDirty: jest.fn().mockResolvedValue(undefined)
    };

    registerWatcherEvents(watcher as any, orgManager as any, createLogger() as any);
    await handlers.change({ fsPath: '/tmp/changed.cls' });
    await handlers.create({ fsPath: '/tmp/created.cls' });

    expect(orgManager.markPreviewOrgDirty).toHaveBeenCalledTimes(2);
  });

  it('deletes all preview orgs on delete events', async () => {
    const { watcher, handlers } = createWatcher();
    const orgManager = {
      deleteAllPreviewOrgs: jest.fn().mockResolvedValue(undefined)
    };

    registerWatcherEvents(watcher as any, orgManager as any, createLogger() as any);
    await handlers.delete({ fsPath: '/tmp/deleted.cls' });

    expect(orgManager.deleteAllPreviewOrgs).toHaveBeenCalledTimes(1);
  });

  it('swallows org manager errors to keep watcher handlers resilient', async () => {
    const { watcher, handlers } = createWatcher();
    const orgManager = {
      markPreviewOrgDirty: jest.fn().mockRejectedValue(new Error('mark failed')),
      deleteAllPreviewOrgs: jest.fn().mockRejectedValue(new Error('delete failed'))
    };

    registerWatcherEvents(watcher as any, orgManager as any, createLogger() as any);

    await expect(handlers.change({ fsPath: '/tmp/changed.cls' })).resolves.toBeUndefined();
    await expect(handlers.create({ fsPath: '/tmp/created.cls' })).resolves.toBeUndefined();
    await expect(handlers.delete({ fsPath: '/tmp/deleted.cls' })).resolves.toBeUndefined();
  });

  it('handles non-Error rejections from org manager', async () => {
    const { watcher, handlers } = createWatcher();
    const orgManager = {
      markPreviewOrgDirty: jest.fn().mockRejectedValue('plain string failure'),
      deleteAllPreviewOrgs: jest.fn().mockRejectedValue('plain string failure')
    };
    const logger = createLogger();

    registerWatcherEvents(watcher as any, orgManager as any, logger as any);

    await handlers.change({ fsPath: '/tmp/changed.cls' });
    await handlers.create({ fsPath: '/tmp/created.cls' });
    await handlers.delete({ fsPath: '/tmp/deleted.cls' });

    expect(logger.error).toHaveBeenCalledWith('Failed to mark preview org as dirty', undefined);
    expect(logger.error).toHaveBeenCalledWith('Failed to delete preview orgs', undefined);
  });
});
