const fs = require('fs');
const { execSync } = require('child_process');

// Read package.json
const packagePath = './package.json';
const packageJson = JSON.parse(fs.readFileSync(packagePath, 'utf8'));

// Store original main value
const originalMain = packageJson.main;

try {
  // Update main to point to dist
  packageJson.main = './dist/extension.js';
  fs.writeFileSync(packagePath, JSON.stringify(packageJson, null, 2) + '\n', 'utf8');

  console.log('Updated main to ./dist/extension.js for packaging');

  // Run vsce package
  execSync('vsce package --no-dependencies', { stdio: 'inherit' });

  console.log('Package created successfully');
} finally {
  // Restore original main value
  packageJson.main = originalMain;
  fs.writeFileSync(packagePath, JSON.stringify(packageJson, null, 2) + '\n', 'utf8');

  console.log('Restored main to ' + originalMain);
}
