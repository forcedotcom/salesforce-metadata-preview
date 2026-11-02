import * as fs from 'node:fs';
import * as path from 'node:path';
import { IProjectFiles } from '../../src/sdk/projectFiles';

/** Test-only IProjectFiles backed by node:fs (stands in for a Node host). */
export const createNodeProjectFiles = (overrides: Partial<IProjectFiles> = {}): IProjectFiles => ({
  getSourcePaths: async () => ({ fsPaths: [] }),
  listPermissionSets: async () => [],
  readFile: p => fs.promises.readFile(p, 'utf8'),
  writeFile: async (p, c) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, c);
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
  ...overrides
});
