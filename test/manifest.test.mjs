import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('package manifest declares complete public metadata and DSH host/client structure', async () => {
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
  assert.equal(pkg.name, 'dsh-delete-history')
  assert.equal(pkg.version, '1.0.0')
  assert.equal(pkg.private, undefined)
  assert.equal(pkg.license, 'MIT')
  assert.equal(pkg.author, 'Shirohazju')
  assert.equal(pkg.homepage, 'https://github.com/Shirohazju/dsh-delete-history#readme')
  assert.deepEqual(pkg.bugs, {
    url: 'https://github.com/Shirohazju/dsh-delete-history/issues',
  })
  assert.deepEqual(pkg.repository, {
    type: 'git',
    url: 'git+https://github.com/Shirohazju/dsh-delete-history.git',
  })
  assert.deepEqual(pkg.keywords, [
    'deepseek-harness',
    'dsh',
    'dsh-plugin',
    'session',
    'history',
    'privacy',
  ])
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.main, 'lib/index.js')
  assert.equal(pkg.exports['.'], './lib/index.js')
  assert.equal(pkg.exports['./client'], './lib/client.js')
  assert.equal(pkg.exports['./package.json'], './package.json')
  assert.ok(Array.isArray(pkg.files))
  for (const required of ['lib', 'scripts', 'cordis.patch.yml', 'README.md']) {
    assert.equal(pkg.files.includes(required), true, `files must include ${required}`)
  }
  assert.equal(pkg.files.includes('test'), false)
  assert.deepEqual(pkg.dsh, {
    bundle: { patch: './cordis.patch.yml' },
    client: { platform: 'web' },
  })
  assert.equal(pkg.engines.node, '>=22.12.0')
  assert.equal(pkg.engines.dsh, '>=0.3.0-rc.4 <0.4.0-0')
  assert.equal(pkg.scripts.test, 'node --test test/*.test.mjs')
  assert.equal(pkg.dependencies, undefined)
  assert.equal(pkg.peerDependencies, undefined)
  assert.equal(pkg.devDependencies, undefined)
})

test('public license and ignore rules are present without hiding source or test files', async () => {
  const license = await readFile(path.join(root, 'LICENSE'), 'utf8')
  assert.match(license, /^MIT License\s*$/m)
  assert.match(license, /^Copyright \(c\) 2026 Shirohazju\s*$/m)
  assert.match(license, /Permission is hereby granted, free of charge/)

  const ignoreLines = new Set(
    (await readFile(path.join(root, '.gitignore'), 'utf8'))
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean),
  )
  for (const pattern of ['node_modules/', '*.tgz', '*.log', 'coverage/', '.DS_Store', 'Thumbs.db']) {
    assert.equal(ignoreLines.has(pattern), true, `.gitignore must include ${pattern}`)
  }
  for (const important of ['lib', 'test', 'scripts', 'README.md', 'package.json', 'cordis.patch.yml']) {
    assert.equal(ignoreLines.has(important), false)
    assert.equal(ignoreLines.has(`${important}/`), false)
  }
})

test('public README documents registry install, third-party status, and real limitations', async () => {
  const readme = await readFile(path.join(root, 'README.md'), 'utf8')
  assert.match(readme, /dsh plugin add dsh-delete-history/)
  assert.match(readme, /dsh plugin add dsh-delete-history@1\.0\.0/)
  assert.equal(readme.includes('https://github.com/Shirohazju/dsh-delete-history'), true)
  assert.equal(readme.includes('https://github.com/Shirohazju/dsh-delete-history/issues'), true)
  assert.equal(readme.includes('非 DeepSeek 官方'), true)
  assert.equal(readme.includes('待安装后验证'), false)
  assert.equal(readme.includes('scripts/install.mjs'), true)
  assert.equal(readme.includes('--dry-run'), true)
})

test('cordis.patch.yml inserts one uniquely named bundle row and all referenced files exist', async () => {
  const patch = await readFile(path.join(root, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /^- insert:\s*$/m)
  assert.match(patch, /^\s+- id: dsh-delete-history\s*$/m)
  assert.match(patch, /^\s+name: dsh-delete-history\s*$/m)
  assert.equal((patch.match(/- id: dsh-delete-history/g) ?? []).length, 1)

  const requiredFiles = [
    'lib/index.js',
    'lib/core.js',
    'lib/client.js',
    'cordis.patch.yml',
    'README.md',
    'LICENSE',
    '.gitignore',
    'scripts/install.mjs',
  ]
  for (const relative of requiredFiles) {
    await access(path.join(root, relative))
  }
})
