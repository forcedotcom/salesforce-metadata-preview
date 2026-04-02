import { build } from 'esbuild';
import { nodeConfig } from '../../scripts/bundling/node.mjs';

await build({
  ...nodeConfig,
  external: ['vscode'],
  entryPoints: ['./src/extension.ts'],
  outdir: 'dist'
});
