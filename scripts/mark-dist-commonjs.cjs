// The root package.json has "type": "module", but tsconfig.build.json compiles
// src/ to CommonJS. A dist/package.json with "type": "commonjs" tells Node to
// load dist/*.js as CommonJS.
//
// Runs after `nest build`, and is preloaded (node --require, via "exec" in
// nest-cli.json) by `nest start`, so the marker survives deleteOutDir.
const fs = require('node:fs');
const path = require('node:path');

const distDir = path.resolve(__dirname, '..', 'dist');
fs.mkdirSync(distDir, { recursive: true });
fs.writeFileSync(
  path.join(distDir, 'package.json'),
  JSON.stringify({ type: 'commonjs' }) + '\n',
);
