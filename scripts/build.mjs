// Bundles each Lambda handler into backend/dist/<name>/index.mjs with esbuild.
// One folder per handler so Terraform can zip each one independently.
// esbuild is installed in backend/node_modules; resolve it from there.
import { createRequire } from 'node:module';
import { readdirSync, rmSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const require = createRequire(join(root, 'backend', 'package.json'));
const { build } = require('esbuild');

const srcDir = join(root, 'backend', 'src', 'handlers');
const distDir = join(root, 'backend', 'dist');

const files = readdirSync(srcDir).filter((f) => f.endsWith('.mjs'));
const only = process.argv.slice(2);
if (only.length) {
  for (const name of only) rmSync(join(distDir, name), { recursive: true, force: true });
} else {
  rmSync(distDir, { recursive: true, force: true });
}
mkdirSync(distDir, { recursive: true });
let count = 0;
for (const file of files) {
  const name = file.replace(/\.mjs$/, '');
  if (only.length && !only.includes(name)) continue;
  const outdir = join(distDir, name);
  mkdirSync(outdir, { recursive: true });
  await build({
    entryPoints: [join(srcDir, file)],
    outfile: join(outdir, 'index.mjs'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    minify: false,
    sourcemap: false,
    legalComments: 'none',
    banner: {
      // AWS SDK v3 ships CommonJS internals that call require() on Node builtins; in an ESM
      // bundle those need a real require, which createRequire provides.
      js: `// NEH School Online — ${name} (bundled by scripts/build.mjs)\nimport { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);`,
    },
  });
  count += 1;
}
console.log(`built ${count} handler(s) into ${distDir}`);
