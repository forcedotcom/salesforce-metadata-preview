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
    seedPlanDir: '.seed-plan',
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
  const sleep = jest.fn(async (_ms: number) => undefined);
  const acquire = (host: IProjectFiles, logger = createStubLogger()) =>
    acquireSeedLock(host, ROOT, logger, STALE, () => NOW, sleep);
  const failing = (code?: string) => Object.assign(new Error(`${code ?? 'boom'} lock failure`), { code });
  beforeEach(() => sleep.mockClear());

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

  describe('transient lock file errors (EPERM, EBUSY, EACCES)', () => {
    /** Exclusive write that fails `times` times with `code`, then works like the in-memory host. */
    const flakyWrite = (code: string, times: number) => {
      const { files, host } = fakeFiles();
      const real = host.writeFile!;
      let n = 0;
      host.writeFile = jest.fn(async (p, c, o) => {
        if (p === LOCK && n++ < times) throw failing(code);
        return real(p, c, o);
      });
      return { files, host };
    };

    it('retries EPERM and then holds the lock', async () => {
      const { files, host } = flakyWrite('EPERM', 1);
      expect((await acquire(host)).status).toBe('held');
      expect(JSON.parse(files.get(LOCK)!)).toEqual({ startedAt: NOW });
      expect(sleep).toHaveBeenCalledTimes(1);
    });

    it.each(['EPERM', 'EBUSY', 'EACCES'])('skips the run after 3 failed %s writes, with a warning', async code => {
      const { host } = flakyWrite(code, 99);
      const logger = createStubLogger();
      const lock = await acquire(host, logger);
      expect(lock).toEqual({ status: 'busy', reason: expect.stringContaining('seed lock file cannot be used') });
      expect(host.writeFile).toHaveBeenCalledTimes(1 + 3); // .gitignore, then 3 tries at the lock
      expect(sleep.mock.calls).toEqual([[50], [100]]);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('skipping data seeding for this preview'));
    });

    it('retries the stale lock delete too, and skips when it keeps failing', async () => {
      const stale = JSON.stringify({ startedAt: 0 });
      const ok = fakeFiles({ [LOCK]: stale });
      const realDelete = ok.host.deleteFile!;
      let n = 0;
      ok.host.deleteFile = jest.fn(async p => {
        if (n++ < 2) throw failing('EBUSY');
        return realDelete(p);
      });
      expect((await acquire(ok.host)).status).toBe('held');

      const bad = fakeFiles({ [LOCK]: stale }, { deleteFile: jest.fn(async () => Promise.reject(failing('EPERM'))) });
      const lock = await acquire(bad.host);
      expect(lock.status).toBe('busy');
      expect(lock).toHaveProperty('reason');
      expect(bad.host.deleteFile).toHaveBeenCalledTimes(3);
    });

    it('scrubs secrets from every lock error it logs or reports', async () => {
      const leaky = (code?: string) =>
        Object.assign(new Error('failed for https://x/?sid=SECRET123 end'), code ? { code } : {});
      const logged = (logger: ReturnType<typeof createStubLogger>): string =>
        (logger.warn as jest.Mock).mock.calls.map(c => String(c[0])).join('\n');
      // Only the lock write fails; the .gitignore write goes through.
      const failLockWrite = (code: string) => {
        const { host } = fakeFiles();
        const real = host.writeFile!;
        host.writeFile = jest.fn(async (p, c, o) => (p === LOCK ? Promise.reject(leaky(code)) : real(p, c, o)));
        return host;
      };

      const skipped = createStubLogger();
      const busy = await acquire(failLockWrite('EPERM'), skipped);
      expect(busy).toEqual({ status: 'busy', reason: expect.stringContaining('seed lock file cannot be used') });
      expect(busy).toEqual({ status: 'busy', reason: expect.not.stringContaining('SECRET123') });
      expect(logged(skipped)).not.toContain('SECRET123');

      const unlocked = createStubLogger();
      await acquire(failLockWrite('EIO'), unlocked);
      expect(logged(unlocked)).toContain('seeding without it');
      expect(logged(unlocked)).not.toContain('SECRET123');

      const released = createStubLogger();
      const { host } = fakeFiles({}, { deleteFile: jest.fn(async () => Promise.reject(leaky())) });
      const lock = await acquire(host, released);
      if (lock.status === 'held') await lock.release();
      expect(logged(released)).toContain('Could not remove the seed lock');
      expect(logged(released)).not.toContain('SECRET123');
    });

    it('does not retry EEXIST (busy as before) or an error with another code (no lock)', async () => {
      const fresh = fakeFiles({ [LOCK]: JSON.stringify({ startedAt: NOW - 1000 }) });
      expect(await acquire(fresh.host)).toEqual({ status: 'busy' });
      expect(sleep).not.toHaveBeenCalled();

      const other = fakeFiles({}, { writeFile: jest.fn(async () => Promise.reject(failing('EIO'))) });
      expect((await acquire(other.host)).status).toBe('none');
      expect(sleep).not.toHaveBeenCalled();
    });
  });

  describe('taking over a stale lock', () => {
    it('is busy when the lock turns fresh between the first read and the delete', async () => {
      const { files, host } = fakeFiles({ [LOCK]: JSON.stringify({ startedAt: 0 }) });
      const realRead = host.readFile!;
      let reads = 0;
      host.readFile = jest.fn(async (p, o) => {
        const text = await realRead(p, o);
        // After the first (stale) read another run replaces the lock with a fresh one.
        if (p === LOCK && reads++ === 0) files.set(LOCK, JSON.stringify({ startedAt: NOW }));
        return text;
      });
      expect(await acquire(host)).toEqual({ status: 'busy' });
      expect(host.deleteFile).not.toHaveBeenCalled();
      expect(files.get(LOCK)).toBe(JSON.stringify({ startedAt: NOW }));
    });

    it('lets only one of two runs that find the same stale lock hold it', async () => {
      const { files, host } = fakeFiles({ [LOCK]: JSON.stringify({ startedAt: 0 }) });
      const [a, b] = await Promise.all([acquire(host), acquire(host)]);
      expect([a.status, b.status].sort()).toEqual(['busy', 'held']);
      expect(files.has(LOCK)).toBe(true);
    });
  });
});
