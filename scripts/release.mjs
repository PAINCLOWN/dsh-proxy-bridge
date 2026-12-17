#!/usr/bin/env node
// Release helper for the tag-triggered CI workflow.
//
// After `pnpm build` has produced lib/, this script:
//   1. commits the built lib/ (skipped if unchanged),
//   2. points index.json's git source at that built commit,
//   3. commits the index.json update,
//   4. pushes the result to the default branch,
//   5. force-moves the release tag onto that commit,
// so the GitHub Release and the plugin-market git source both point at a
// commit that contains lib/ (required for clone-install plugins).
//
// Runs in CI with GITHUB_TOKEN / GITHUB_REPOSITORY / GITHUB_DEFAULT_BRANCH /
// GITHUB_REF_NAME set. Locally (no token) it only commits and prints the SHA.

import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'

const git = (args) => execFileSync('git', args, { encoding: 'utf8' }).trim()

const token = process.env.GITHUB_TOKEN
const repo = process.env.GITHUB_REPOSITORY ?? 'PAINCLOWN/dsh-proxy-bridge'
const branch = process.env.GITHUB_DEFAULT_BRANCH ?? 'master'
// Tag (e.g. v2.0.1); locally fall back to the package.json version.
const pkg = JSON.parse(await readFile('package.json', 'utf8'))
const tag = process.env.GITHUB_REF_NAME ?? `v${pkg.version}`

const remote = token
  ? `https://x-access-token:${token}@github.com/${repo}.git`
  : null

git(['config', 'user.name', 'github-actions[bot]'])
git(['config', 'user.email', 'github-actions[bot]@users.noreply.github.com'])

// 1. Commit the built lib/ (if there are changes).
git(['add', 'lib'])
try {
  git(['commit', '-m', `build: lib/ for ${tag}`])
  console.log(`committed lib/ for ${tag}`)
} catch {
  console.log('lib/ unchanged, no commit')
}

// 2. The built commit is HEAD (has lib/). Point index.json at it.
const builtCommit = git(['rev-parse', 'HEAD'])
const indexPath = 'index.json'
const index = JSON.parse(await readFile(indexPath, 'utf8'))
const version = tag.replace(/^v/, '')
for (const plugin of index.plugins) {
  let entry = plugin.versions.find((v) => v.version === version)
  if (!entry) {
    // New version: prepend a fresh entry instead of overwriting the newest
    // existing one (which would keep the old version string on new code).
    entry = { version, publishTimestamp: 0, source: { type: 'git', url: '', commit: '' } }
    plugin.versions.unshift(entry)
  }
  entry.source = {
    type: 'git',
    url: `https://github.com/${repo}.git`,
    commit: builtCommit,
  }
  entry.publishTimestamp = Math.floor(Date.now() / 1000)
}
await writeFile(indexPath, JSON.stringify(index, null, 2) + '\n')

// 3. Commit the index.json update (if changed).
git(['add', indexPath])
try {
  git(['commit', '-m', `index: point ${tag} at ${builtCommit.slice(0, 7)}`])
  console.log(`committed index.json -> ${builtCommit.slice(0, 7)}`)
} catch {
  console.log('index.json unchanged, no commit')
}

const finalCommit = git(['rev-parse', 'HEAD'])

// 4 + 5. Push to the default branch and move the tag (CI only).
if (remote) {
  git(['push', remote, `HEAD:${branch}`])
  console.log(`pushed ${finalCommit.slice(0, 7)} to ${branch}`)
  git(['tag', '-f', tag, finalCommit])
  git(['push', '-f', remote, tag])
  console.log(`moved tag ${tag} to ${finalCommit.slice(0, 7)}`)
}

console.log(`RELEASE_COMMIT=${finalCommit}`)
