import * as fs from 'node:fs';
import * as path from 'node:path';
import { IProjectFiles } from '../../src/sdk/projectFiles';

const isPathInside = (root: string, file: string): boolean => {
  const rel = path.relative(root, file);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

/** Test-only IProjectFiles backed by node:fs (stands in for a Node host). */
export const createNodeProjectFiles = (overrides: Partial<IProjectFiles> = {}): IProjectFiles => ({
  getSourcePaths: async () => ({ fsPaths: [] }),
  listPermissionSets: async () => [],
  seedPlanDir: '.seed-plan',
  readFile: p => fs.promises.readFile(p, 'utf8'),
  writeFile: async (p, c) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    // Atomic like the real hosts: temp file, then rename; never leave the temp behind.
    const temp = path.join(path.dirname(p), `.${path.basename(p)}.${process.pid}.${Date.now()}.tmp`);
    try {
      fs.writeFileSync(temp, c);
      fs.renameSync(temp, p);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  },
  statPath: async p => {
    try {
      const s = fs.lstatSync(p);
      return { isFile: s.isFile(), isDirectory: s.isDirectory(), isSymbolicLink: s.isSymbolicLink(), size: s.size };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  },
  realPath: async p => fs.realpathSync(p),
  isPathInside,
  // Mirrors the IProjectFiles.listFiles contract: files only, skips node_modules and .git, stays inside
  // each root (a symlink whose real target leaves the root is refused), survives loops, honors `limit`.
  listFiles: async (roots, limit = Infinity) => {
    const out: string[] = [];
    const visited = new Set<string>();
    const walk = (dir: string, realRoot: string): void => {
      let real: string;
      try {
        real = fs.realpathSync(dir);
      } catch {
        return;
      }
      if (!isPathInside(realRoot, real) || visited.has(real)) return;
      visited.add(real);
      const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
      for (const e of entries) {
        if (out.length >= limit) return;
        if (e.name === 'node_modules' || e.name === '.git') continue;
        const p = path.join(dir, e.name);
        const st = e.isSymbolicLink() ? fs.statSync(p, { throwIfNoEntry: false }) : e;
        if (st?.isDirectory()) walk(p, realRoot);
        else if (st?.isFile()) {
          if (e.isSymbolicLink() && !isPathInside(realRoot, fs.realpathSync(p))) continue;
          out.push(p);
        }
      }
    };
    for (const root of roots) {
      try {
        walk(root, fs.realpathSync(root));
      } catch {
        // unreadable root: contributes nothing
      }
    }
    return out;
  },
  ...overrides
});

/** Same host without `listFiles`, so scans take the default node-fs path in SDR. */
export const createNodeProjectFilesNoList = (overrides: Partial<IProjectFiles> = {}): IProjectFiles =>
  createNodeProjectFiles({ listFiles: undefined, ...overrides });
