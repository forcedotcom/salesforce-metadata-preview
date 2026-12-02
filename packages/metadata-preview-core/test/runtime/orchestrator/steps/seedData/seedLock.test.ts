import { IProjectFiles } from '../../../../../src/sdk/projectFiles';
import { acquireSeedLock, SEED_LOCK_FILE } from '../../../../../src/runtime/orchestrator/steps/seedData/seedLock';
import { createStubLogger } from '../../../../helpers/loggerTestUtils';

const ROOT = '/proj';
const LOCK = `${ROOT}/.seed-plan/${SEED_LOCK_FILE}`;
const STALE = 5 * 60 * 1000;

/** In-memory host with exclusive create and delete. */
const fakeFiles = (initial: Record<string, string> = {}, overrides: Partial<IProjectFiles> = {}) => {
  const files = new Map(Object.entries(initial));
  const host: IProjectFiles = {
    getSourcePaths: async () => ({ fsPaths: [] }),
    listPermissionSets: async () => [],
    writeFile: jest.fn(async (p: string, c: string, o?: { exclusive?: boolean }) => {
      if (o?.exclusive && files.has(p)) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
      files.set(p, c);
    }),
    readFile: jest.fn(async (p: string) => {
      if (!files.has(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return files.get(p)!;
    }),
    deleteFile: jest.fn(async (p: string) => {
      files.delete(p);
    }),
    statPath: async p =>
      files.has(p) ? { isFile: true, isDirectory: false, isSymbolicLink: false, size: 1 } : undefined,
    ...overrides
  };
  return { files, host };
};

describe('acquireSeedLock', () => {
  const NOW = 1_000_000_000_000;
  const acquire = (host: IProjectFiles) => acquireSeedLock(host, ROOT, createStubLogger(), STALE, () => NOW);

  it('takes a free lock with a start timestamp and releases it', async () => {
    const { files, host } = fakeFiles();
    const lock = await acquire(host);
    expect(lock.status).toBe('held');
    expect(JSON.parse(files.get(LOCK)!)).toEqual({ startedAt: NOW });
    expect(host.writeFile).toHaveBeenCalledWith(LOCK, expect.any(String), { exclusive: true });
    if (lock.status === 'held') await lock.release();
    expect(files.has(LOCK)).toBe(false);
  });

  it('writes the folder .gitignore first, so the lock is never committed', async () => {
    const { files, host } = fakeFiles();
    await acquire(host);
    expect(files.get(`${ROOT}/.seed-plan/.gitignore`)).toBe('*\n');
  });

  it('is busy when the lock is fresh, and leaves it alone', async () => {
    const { files, host } = fakeFiles({ [LOCK]: JSON.stringify({ startedAt: NOW - 1000 }) });
    expect((await acquire(host)).status).toBe('busy');
    expect(files.has(LOCK)).toBe(true);
    expect(host.deleteFile).not.toHaveBeenCalled();
  });

  it('takes a stale lock (older than the timeout) over', async () => {
    const { files, host } = fakeFiles({ [LOCK]: JSON.stringify({ startedAt: NOW - STALE - 1 }) });
    const lock = await acquire(host);
    expect(lock.status).toBe('held');
    expect(JSON.parse(files.get(LOCK)!)).toEqual({ startedAt: NOW });
  });

  it.each([
    ['not JSON', 'nope'],
    ['no timestamp', '{}'],
    ['empty', ''],
    ['a far future timestamp', `{"startedAt":${NOW + 10 * STALE}}`]
  ])('takes a lock over that is unreadable or implausible (%s)', async (_name, content) => {
    const { host } = fakeFiles({ [LOCK]: content });
    expect((await acquire(host)).status).toBe('held');
  });

  it('is busy when losing the race right after deleting a stale lock', async () => {
    const { host } = fakeFiles(
      { [LOCK]: JSON.stringify({ startedAt: 0 }) },
      {
        deleteFile: jest.fn(async () => undefined)
      }
    );
    expect((await acquire(host)).status).toBe('busy');
  });

  it('release never throws', async () => {
    const { host } = fakeFiles(
      {},
      {
        deleteFile: jest.fn(async () => {
          throw new Error('locked');
        })
      }
    );
    const lock = await acquire(host);
    expect(lock.status).toBe('held');
    if (lock.status === 'held') await expect(lock.release()).resolves.toBeUndefined();
  });

  it.each(['writeFile', 'readFile', 'deleteFile', 'statPath'] as const)(
    'no lock when the host has no %s',
    async key => {
      const { host } = fakeFiles({}, { [key]: undefined });
      expect((await acquire(host)).status).toBe('none');
    }
  );

  it('no lock without a project root', async () => {
    const { host } = fakeFiles();
    expect((await acquireSeedLock(host, undefined, createStubLogger(), STALE)).status).toBe('none');
    expect(host.writeFile).not.toHaveBeenCalled();
  });

  it('no lock (and no throw) when the host fails for another reason than EEXIST', async () => {
    const { host } = fakeFiles(
      {},
      {
        writeFile: jest.fn(async () => {
          throw new Error('EACCES');
        })
      }
    );
    expect((await acquire(host)).status).toBe('none');
  });
});
