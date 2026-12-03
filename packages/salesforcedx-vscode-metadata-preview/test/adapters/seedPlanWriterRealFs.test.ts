import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { VSCodeProjectFiles } from '../../src/adapters/vscodeProjectFiles';
// Relative import of the worktree's core build: node_modules/@salesforce/metadata-preview-core can point at another checkout, and the plan writer is not part of core's public index.
import { writeSeedPlanFile } from '../../../metadata-preview-core/out/src/runtime/orchestrator/steps/seedData/seedPlanWriter';

// Real filesystem, real VSCodeProjectFiles: the SDK plan writer must call its methods with the right receiver.
describe('core writeSeedPlanFile with the real VSCodeProjectFiles', () => {
  let root: string;
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-seedplan-')));
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: root } }];
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('saves <root>/.seed-plan/<object>.json and a catch-all .gitignore', async () => {
    const records = [
      { id: '001000000000001AAA', values: { Name: 'A' } },
      { id: '001000000000002AAA', values: { Name: 'B' } }
    ];
    const written = await writeSeedPlanFile(
      new VSCodeProjectFiles(logger as any),
      root,
      { orgId: '00Dxx0000000001', object: 'Car__c', fingerprint: 'fp', records },
      logger as any
    );

    expect(logger.warn).not.toHaveBeenCalled();
    expect(written).toBe(true);
    const plan = JSON.parse(fs.readFileSync(path.join(root, '.seed-plan', 'car__c.json'), 'utf8'));
    expect(plan.records.map((r: { id: string }) => r.id)).toEqual(['001000000000001AAA', '001000000000002AAA']);
    expect(fs.readFileSync(path.join(root, '.seed-plan', '.gitignore'), 'utf8')).toBe('*\n');
  });
});
