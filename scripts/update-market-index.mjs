#!/usr/bin/env node
/**
 * Update index.json with the version just published, then commit and push.
 *
 * Run in CI after `pnpm publish` (needs GITHUB_TOKEN with contents:write),
 * or locally without GITHUB_TOKEN (then only the file is updated).
 *
 * The tag must be created from the `master` branch, which is where
 * index.json lives and where the raw index URL points.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const index = JSON.parse(readFileSync('index.json', 'utf8'));

const plugin = index.plugins.find((p) => p.name === pkg.name);
if (!plugin) {
  console.error(`plugin ${pkg.name} not found in index.json`);
  process.exit(1);
}

const now = Math.floor(Date.now() / 1000);
const existing = plugin.versions.find((v) => v.version === pkg.version);
if (existing) {
  existing.publishTimestamp = now;
} else {
  plugin.versions.unshift({
    version: pkg.version,
    publishTimestamp: now,
    source: { type: 'npm' },
  });
}

writeFileSync('index.json', JSON.stringify(index, null, 2) + '\n');
console.log(`index.json updated: ${pkg.name}@${pkg.version}`);

const token = process.env.GITHUB_TOKEN;
if (!token) {
  console.log('GITHUB_TOKEN not set; skipping commit/push');
  process.exit(0);
}

const remote = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
const httpsRemote = remote
  .replace(/^git\+https:\/\//, 'https://')
  .replace(/^git@github\.com:/, 'https://github.com/');
const authRemote = httpsRemote.replace('https://', `https://x-access-token:${token}@https://`);

execFileSync('git', ['config', 'user.name', 'github-actions[bot]'], { stdio: 'inherit' });
execFileSync('git', ['config', 'user.email', 'github-actions[bot]@users.noreply.github.com'], { stdio: 'inherit' });
execFileSync('git', ['add', 'index.json'], { stdio: 'inherit' });
try {
  execFileSync('git', ['commit', '-m', `chore: update market index for v${pkg.version}`], { stdio: 'inherit' });
} catch {
  console.log('nothing to commit');
}
execFileSync('git', ['push', authRemote, 'HEAD:master'], { stdio: 'inherit' });
console.log('index.json pushed to master');
