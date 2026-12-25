// Bundles the app into dist/: main process, preload, solver process and the UI.
import { build } from 'esbuild';
import { copyFile, mkdir, rm } from 'node:fs/promises';

const production = process.argv.includes('--production');

await rm('dist', { recursive: true, force: true });
await mkdir('dist/renderer', { recursive: true });

const common = {
  bundle: true,
  minify: production,
  sourcemap: !production,
  legalComments: 'none',
  logLevel: 'warning',
  define: { 'process.env.NODE_ENV': JSON.stringify(production ? 'production' : 'development') },
};

const node = {
  ...common,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  // The CommonJS build of the solver finds nothing through import.meta once bundled.
  alias: { highs: './node_modules/highs/build/highs.js' },
};

await Promise.all([
  build({ ...node, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.cjs' }),
  build({ ...node, entryPoints: ['src/main/preload.ts'], outfile: 'dist/preload.cjs' }),
  build({ ...node, entryPoints: ['src/solver/worker.ts'], outfile: 'dist/solver.cjs' }),
  build({
    ...common,
    entryPoints: ['src/renderer/main.tsx'],
    outfile: 'dist/renderer/app.js',
    platform: 'browser',
    format: 'iife',
    target: 'chrome130',
    jsx: 'automatic',
    jsxImportSource: 'preact',
  }),
]);

await Promise.all([
  copyFile('src/renderer/index.html', 'dist/renderer/index.html'),
  copyFile('src/renderer/styles.css', 'dist/renderer/styles.css'),
  copyFile('node_modules/highs/build/highs.wasm', 'dist/highs.wasm'),
]);

console.log(`Built dist/ (${production ? 'production' : 'development'})`);
