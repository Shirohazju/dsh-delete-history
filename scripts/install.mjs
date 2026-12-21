#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, lstat, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE_NAME = 'dsh-delete-history'
const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const defaultProfile = path.join(os.homedir(), '.dsh', 'profiles', 'desktop')
const defaultPnpm = path.join(
  os.homedir(),
  'AppData',
  'Local',
  'Programs',
  'DeepSeek Harness',
  'resources',
  'runtime',
  'primary-runtime',
  'dependencies',
  'pnpm',
  'bin',
  'pnpm.mjs',
)

function usage() {
  console.log([
    'Usage: node scripts/install.mjs [options]',
    '',
    'Default mode is a dry run. No file, profile, or package is changed without --apply.',
    '',
    'Options:',
    `  --profile <dir>   DSH profile directory (default: ${defaultProfile})`,
    `  --pnpm <file>     Path to pnpm.mjs (default: ${defaultPnpm})`,
    '  --apply           Back up manifests, refresh the installed copy, run pnpm add, and append the bundle',
    '  --dry-run         Explicit dry run (default)',
    '  --help            Show this help',
    '',
    'The script never starts or restarts DSH and never removes existing dependencies or bundles.',
  ].join('\n'))
}

function fail(message, code = 1) {
  console.error(`install: ${message}`)
  process.exit(code)
}

function parseArgs(argv) {
  let profile = defaultProfile
  let pnpm = defaultPnpm
  let dryRun = false
  let apply = false
  let help = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') {
      help = true
    } else if (arg === '--dry-run') {
      dryRun = true
    } else if (arg === '--apply' || arg === '--yes') {
      apply = true
    } else if (arg === '--profile' || arg === '--pnpm') {
      const value = argv[index + 1]
      if (!value || value.startsWith('--')) fail(`${arg} requires a path`)
      index += 1
      if (arg === '--profile') profile = value
      else pnpm = value
    } else if (arg.startsWith('--profile=')) {
      profile = arg.slice('--profile='.length)
      if (!profile) fail('--profile requires a path')
    } else if (arg.startsWith('--pnpm=')) {
      pnpm = arg.slice('--pnpm='.length)
      if (!pnpm) fail('--pnpm requires a path')
    } else {
      fail(`unknown option: ${arg}`)
    }
  }
  if (dryRun && apply) fail('--dry-run and --apply cannot be used together')
  return {
    profile: path.resolve(profile),
    pnpm: path.resolve(pnpm),
    dryRun: !apply,
    help,
  }
}

async function parseJsonFile(filePath) {
  const text = (await readFile(filePath, 'utf8')).replace(/^\uFEFF/, '')
  return JSON.parse(text)
}

async function readJson(filePath) {
  try {
    return await parseJsonFile(filePath)
  } catch (error) {
    fail(`cannot parse ${filePath}: ${error.message}`)
  }
}

function backupPath(original, stamp) {
  let candidate = `${original}.bak-${stamp}`
  let suffix = 1
  while (existsSync(candidate)) {
    candidate = `${original}.bak-${stamp}-${suffix}`
    suffix += 1
  }
  return candidate
}

async function inspectInstalledCopy(profile) {
  const lexicalProfile = path.resolve(profile)
  const nodeModulesDir = path.join(lexicalProfile, 'node_modules')
  const target = path.join(nodeModulesDir, PACKAGE_NAME)
  if (path.dirname(target) !== nodeModulesDir || path.basename(target) !== PACKAGE_NAME) {
    throw new Error(`refusing to inspect unexpected package path: ${target}`)
  }

  let stat
  try {
    stat = await lstat(target)
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, valid: true, target }
    throw error
  }

  const invalid = reason => ({ exists: true, valid: false, target, reason })
  if (!stat.isSymbolicLink() && !stat.isDirectory()) {
    return invalid('entry is neither a directory nor a package link')
  }

  let metadata
  try {
    metadata = await parseJsonFile(path.join(target, 'package.json'))
  } catch (error) {
    return invalid(`cannot read package metadata: ${error.message}`)
  }
  if (!metadata || metadata.name !== PACKAGE_NAME) {
    return invalid(`package.json name is not "${PACKAGE_NAME}"`)
  }

  if (!stat.isSymbolicLink()) {
    let nodeModulesReal
    let targetReal
    try {
      nodeModulesReal = await realpath(nodeModulesDir)
      targetReal = await realpath(target)
    } catch (error) {
      return invalid(`cannot resolve installed package path: ${error.message}`)
    }
    if (path.relative(nodeModulesReal, targetReal) !== PACKAGE_NAME) {
      return invalid('entry does not resolve to the direct package slot under profile node_modules')
    }
  }

  return { exists: true, valid: true, target, symbolicLink: stat.isSymbolicLink() }
}

const options = parseArgs(process.argv.slice(2))
if (options.help) {
  usage()
  process.exit(0)
}

const profileManifest = path.join(options.profile, 'package.json')
const lockfile = path.join(options.profile, 'pnpm-lock.yaml')
if (!existsSync(options.profile)) fail(`profile directory not found: ${options.profile}`)
if (!existsSync(profileManifest)) fail(`profile package.json not found: ${profileManifest}`)

const manifest = await readJson(profileManifest)
const profileSection = manifest?.dsh?.profile
if (profileSection !== undefined && (profileSection === null || typeof profileSection !== 'object' || Array.isArray(profileSection))) {
  fail('profile package.json has a non-object dsh.profile field; refusing to modify it')
}
const bundles = profileSection?.bundles
if (bundles !== undefined && !Array.isArray(bundles)) {
  fail('profile package.json has a non-array dsh.profile.bundles field; refusing to modify it')
}
const existingBundles = bundles ?? []
const alreadyDependency = Boolean(manifest?.dependencies?.[PACKAGE_NAME])
const alreadyBundle = existingBundles.includes(PACKAGE_NAME)
const fileSpec = `file:${packageDir.replaceAll('\\', '/')}`
const pnpmArgs = [options.pnpm, 'add', fileSpec]
let installedCopy
try {
  installedCopy = await inspectInstalledCopy(options.profile)
} catch (error) {
  fail(`cannot inspect existing node_modules copy: ${error.message}`)
}

console.log(`package: ${PACKAGE_NAME}`)
console.log(`source:  ${packageDir}`)
console.log(`profile: ${options.profile}`)
console.log(`dependency already present: ${alreadyDependency}`)
console.log(`bundle already present:     ${alreadyBundle}`)

if (options.dryRun) {
  console.log('')
  console.log('dry run only; no files were changed')
  console.log(`would back up: ${profileManifest}${existsSync(lockfile) ? ` and ${lockfile}` : ''}`)
  console.log(`would run: ${JSON.stringify(process.execPath)} ${JSON.stringify(options.pnpm)} add ${JSON.stringify(fileSpec)}`)
  console.log('  (working directory: profile)')
  if (installedCopy.exists && installedCopy.valid) {
    console.log(`would refresh existing installed package copy: ${installedCopy.target}`)
  } else if (installedCopy.exists) {
    console.log(`existing node_modules entry would NOT be removed: ${installedCopy.target} (${installedCopy.reason})`)
  } else {
    console.log(`no existing installed package copy to refresh: ${installedCopy.target}`)
  }
  if (!alreadyBundle) console.log(`would append "${PACKAGE_NAME}" to dsh.profile.bundles without removing existing entries`)
  else console.log('dsh.profile.bundles already contains the package; no bundle append needed')
  process.exit(0)
}

if (!existsSync(options.pnpm)) fail(`pnpm entry not found: ${options.pnpm}`)
if (installedCopy.exists && !installedCopy.valid) {
  fail(`refusing to remove existing node_modules entry: ${installedCopy.target} (${installedCopy.reason})`)
}

const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')
const manifestBackup = backupPath(profileManifest, stamp)
await copyFile(profileManifest, manifestBackup)
console.log(`backup: ${manifestBackup}`)
if (existsSync(lockfile)) {
  const lockBackup = backupPath(lockfile, stamp)
  await copyFile(lockfile, lockBackup)
  console.log(`backup: ${lockBackup}`)
}

if (installedCopy.exists) {
  console.log(`refreshing existing installed package copy: ${installedCopy.target}`)
  try {
    await rm(installedCopy.target, { recursive: true, force: true })
  } catch (error) {
    fail(`failed to remove existing installed package copy: ${error.message}`)
  }
}

console.log(`running pnpm add ${fileSpec}`)
const result = spawnSync(process.execPath, pnpmArgs, {
  cwd: options.profile,
  stdio: 'inherit',
})
if (result.error) fail(`failed to start pnpm: ${result.error.message}`)
if (result.status !== 0) fail(`pnpm add failed with exit code ${String(result.status)}`, result.status || 1)

const updated = await readJson(profileManifest)
if (!updated.dsh || typeof updated.dsh !== 'object' || Array.isArray(updated.dsh)) updated.dsh = {}
if (!updated.dsh.profile || typeof updated.dsh.profile !== 'object' || Array.isArray(updated.dsh.profile)) {
  updated.dsh.profile = {}
}
if (!Array.isArray(updated.dsh.profile.bundles)) {
  if (updated.dsh.profile.bundles !== undefined) {
    fail('dsh.profile.bundles became a non-array; refusing to overwrite it')
  }
  updated.dsh.profile.bundles = []
}
if (!updated.dsh.profile.bundles.includes(PACKAGE_NAME)) {
  updated.dsh.profile.bundles.push(PACKAGE_NAME)
}
await writeFile(profileManifest, `${JSON.stringify(updated, null, 2)}\n`, 'utf8')

console.log('')
console.log(`installed ${PACKAGE_NAME} into ${options.profile}`)
console.log(`dsh.profile.bundles: ${updated.dsh.profile.bundles.join(', ')}`)
console.log('DSH was not started or restarted. Restart DSH manually when convenient.')
