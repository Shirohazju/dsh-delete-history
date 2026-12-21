import assert from 'node:assert/strict'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'

import {
  CONFIRM_PHRASE,
  createHistoryDeleter,
  patchAgentHandles,
  resolveDshHome,
} from '../lib/core.js'
import {
  PROJECT,
  createFixture,
  fileEvent,
  fileExists,
  imageEvent,
  shaFor,
} from './helpers.mjs'

function request(sessionIds, currentSessionId = null) {
  return { sessionIds, currentSessionId, confirmText: CONFIRM_PHRASE }
}

test('resolveDshHome honors non-empty DSH_HOME and falls back to ~/.dsh', () => {
  assert.equal(resolveDshHome({}, '/home/tester'), path.resolve('/home/tester/.dsh'))
  assert.equal(resolveDshHome({ DSH_HOME: '   ' }, '/home/tester'), path.resolve('/home/tester/.dsh'))
  assert.equal(resolveDshHome({ DSH_HOME: '  /tmp/custom-dsh  ' }, '/home/tester'), path.resolve('/tmp/custom-dsh'))
})

test('cold session deletion removes logs, workspace refs, projection cache, exclusive attachments, and derived cache', async (t) => {
  const fixture = await createFixture(t)
  const exclusive = shaFor('cold-exclusive-image')
  const shared = shaFor('cold-shared-image')
  await fixture.writeImageObject(exclusive)
  await fixture.writeImageObject(shared)
  const derived = await fixture.writeRequestImageCache()

  await fixture.addSession('session-cold', {
    title: '要删除的会话',
    events: [imageEvent(exclusive), imageEvent(shared)],
    pinned: true,
  })
  await fixture.addSession('session-keep', {
    title: '保留的会话',
    events: [imageEvent(shared)],
    pinned: true,
  })

  const outcome = await fixture.deleter.run(request(['session-cold']))
  assert.equal(outcome.statusCode, 200)
  assert.equal(outcome.body.ok, true)
  assert.deepEqual(outcome.body.results, [{ id: 'session-cold', status: 'deleted', title: '要删除的会话' }])
  assert.deepEqual(outcome.body.removed, {
    sessions: 1,
    subagents: 0,
    attachments: 1,
    workspaceRefs: 2,
    cacheRecords: 1,
  })
  assert.deepEqual(outcome.body.warnings, [])

  assert.equal(await fileExists(fixture.paths.sessionDir('session-cold')), false)
  assert.equal(await fileExists(fixture.paths.sessionDir('session-keep')), true)
  assert.equal(await fileExists(fixture.paths.projCache('session-cold')), false)
  assert.equal(await fileExists(fixture.paths.projCache('session-keep')), true)
  assert.deepEqual(fixture.storageDomain.deleted, ['session-cold'])

  assert.equal(await fileExists(fixture.paths.imageObject(exclusive)), false)
  assert.equal(await fileExists(fixture.paths.imageObject(shared)), true)
  assert.equal(await fileExists(derived), false)
  assert.equal(await fileExists(fixture.requestCacheRoot), false)

  const entity = fixture.workspaces.entities.get('workspace-1')
  assert.deepEqual(entity.sessionIds, ['session-keep'])
  assert.equal(fixture.workspaces.archived.has('session-cold'), false)
  assert.equal(fixture.workspaces.pinned.has('session-cold'), false)
  assert.deepEqual(fixture.emitted, [{ event: 'api-session/removed', id: 'session-cold' }])

  const calls = fixture.workspaces.calls.map(call => call[0])
  assert.equal(calls[0], 'archive')
  assert.deepEqual(fixture.workspaces.calls[0], ['archive', 'session-cold', { stopActivity: true }])
  assert.equal(fixture.agents.calls.some(call => call[0] === 'dispose'), false)

  const retry = await fixture.deleter.run(request(['session-cold']))
  assert.equal(retry.statusCode, 200)
  assert.equal(retry.body.ok, true)
  assert.deepEqual(retry.body.results, [{ id: 'session-cold', status: 'skipped' }])
  assert.deepEqual(retry.body.removed, {
    sessions: 0,
    subagents: 0,
    attachments: 0,
    workspaceRefs: 0,
    cacheRecords: 0,
  })
  assert.equal(fixture.emitted.length, 1)
  assert.equal(await fileExists(fixture.paths.sessionDir('session-keep')), true)
})

test('shared attachments survive while only target-referenced file objects and aliases are removed', async (t) => {
  const fixture = await createFixture(t)
  const sharedImage = shaFor('shared-image')
  const sharedFile = shaFor('shared-file')
  const exclusiveFile = shaFor('exclusive-file')

  await fixture.writeImageObject(sharedImage)
  await fixture.writeFileObject(sharedFile, 'shared.txt')
  await fixture.writeFileObject(exclusiveFile, 'exclusive.txt')

  await fixture.addSession('session-target', {
    events: [
      imageEvent(sharedImage),
      fileEvent(sharedFile, 'shared.txt'),
      fileEvent(exclusiveFile, 'exclusive.txt'),
    ],
  })
  await fixture.addSession('session-survivor', {
    events: [imageEvent(sharedImage), fileEvent(sharedFile, 'shared.txt')],
  })

  const outcome = await fixture.deleter.run(request(['session-target']))
  assert.equal(outcome.statusCode, 200)
  assert.equal(outcome.body.ok, true)
  assert.equal(outcome.body.results[0].status, 'deleted')
  assert.equal(outcome.body.removed.attachments, 2)

  assert.equal(await fileExists(fixture.paths.imageObject(sharedImage)), true)
  assert.equal(await fileExists(fixture.paths.fileObject(sharedFile)), true)
  assert.equal(await fileExists(fixture.paths.fileAlias(sharedFile, 'shared.txt')), true)

  assert.equal(await fileExists(fixture.paths.fileObject(exclusiveFile)), false)
  assert.equal(await fileExists(fixture.paths.fileAlias(exclusiveFile, 'exclusive.txt')), false)
  assert.equal(await fileExists(fixture.paths.fileAliasDir(exclusiveFile)), false)
  assert.equal(await fileExists(fixture.paths.sessionDir('session-survivor')), true)
})

test('a shared sha keeps retained aliases while removing the target-only file alias', async (t) => {
  const fixture = await createFixture(t)
  const sha = shaFor('shared-sha-different-aliases')
  await fixture.writeFileObject(sha, 'public.pdf')
  await fixture.writeFileObject(sha, 'secret-name.pdf')

  await fixture.addSession('session-alias-target', {
    events: [fileEvent(sha, 'secret-name.pdf')],
  })
  await fixture.addSession('session-alias-survivor', {
    events: [fileEvent(sha, 'public.pdf')],
  })

  const outcome = await fixture.deleter.run(request(['session-alias-target']))
  assert.equal(outcome.statusCode, 200)
  assert.equal(outcome.body.ok, true)
  assert.equal(outcome.body.results[0].status, 'deleted')
  assert.equal(outcome.body.removed.attachments, 1)
  assert.deepEqual(outcome.body.warnings, [])

  assert.equal(await fileExists(fixture.paths.fileObject(sha)), true)
  assert.equal(await fileExists(fixture.paths.fileAlias(sha, 'public.pdf')), true)
  assert.equal(await fileExists(fixture.paths.fileAlias(sha, 'secret-name.pdf')), false)
  assert.equal(await fileExists(fixture.paths.fileAliasDir(sha)), true)
  assert.equal(await fileExists(fixture.paths.sessionDir('session-alias-survivor')), true)
})

test('an image reference display name never touches a same-named files alias', async (t) => {
  const fixture = await createFixture(t)
  const sha = shaFor('image-display-name-not-alias')
  await fixture.writeImageObject(sha)
  await fixture.writeFileAlias(sha, 'image-name.pdf')

  await fixture.addSession('session-image-name', {
    events: [imageEvent(sha, { name: 'image-name.pdf' })],
  })

  const outcome = await fixture.deleter.run(request(['session-image-name']))
  assert.equal(outcome.statusCode, 200)
  assert.equal(outcome.body.ok, true)
  assert.equal(outcome.body.results[0].status, 'deleted')
  assert.equal(outcome.body.removed.attachments, 1)
  assert.deepEqual(outcome.body.warnings, [])

  assert.equal(await fileExists(fixture.paths.imageObject(sha)), false)
  assert.equal(await fileExists(fixture.paths.fileAlias(sha, 'image-name.pdf')), true)
  assert.equal(await fileExists(fixture.paths.fileAliasDir(sha)), true)
})

test('alias cleanup failures are reported as warnings and never counted as removed', async (t) => {
  const fixture = await createFixture(t)
  const sha = shaFor('alias-layout-failure')
  const prefixDir = path.join(fixture.attachmentsRoot, 'files', sha.slice(0, 2))
  await mkdir(prefixDir, { recursive: true })
  await writeFile(path.join(prefixDir, sha), 'unexpected file where alias directory should be')

  await fixture.addSession('session-alias-failure-target', {
    events: [fileEvent(sha, 'secret-name.pdf')],
  })
  await fixture.addSession('session-alias-failure-survivor', {
    events: [fileEvent(sha, 'public.pdf')],
  })

  const outcome = await fixture.deleter.run(request(['session-alias-failure-target']))
  assert.equal(outcome.statusCode, 200)
  assert.equal(outcome.body.ok, true)
  assert.equal(outcome.body.results[0].status, 'deleted')
  assert.equal(outcome.body.removed.attachments, 0)
  assert.equal(outcome.body.warnings.length, 1)
  assert.match(outcome.body.warnings[0], /附件别名目录布局异常/)
  assert.equal(await fileExists(fixture.paths.sessionDir('session-alias-failure-target')), false)
  assert.equal(await fileExists(fixture.paths.sessionDir('session-alias-failure-survivor')), true)
})

test('subagent descendants cascade while fork, side, and rewind conversations remain independent', async (t) => {
  const fixture = await createFixture(t)
  const rootSha = shaFor('root-image')
  const childSha = shaFor('child-image')
  const forkSha = shaFor('fork-image')
  await fixture.writeImageObject(rootSha)
  await fixture.writeImageObject(childSha)
  await fixture.writeImageObject(forkSha)

  await fixture.addSession('session-root', { title: '根会话', events: [imageEvent(rootSha)] })
  await fixture.addSession('session-sub-1', { origin: 'subagent', parentSession: 'session-root', events: [imageEvent(childSha)] })
  await fixture.addSession('session-sub-2', { origin: 'subagent', parentSession: 'session-sub-1' })
  await fixture.addSession('session-fork', { parentSession: 'session-root', isSeeded: true, events: [imageEvent(forkSha)] })
  await fixture.addSession('session-side', { origin: 'side', parentSession: 'session-root' })
  await fixture.addSession('session-rewind', { origin: 'rewind', parentSession: 'session-root' })

  const outcome = await fixture.deleter.run(request(['session-root']))
  assert.equal(outcome.statusCode, 200)
  assert.equal(outcome.body.ok, true)
  assert.deepEqual(outcome.body.results, [{ id: 'session-root', status: 'deleted', title: '根会话' }])
  assert.equal(outcome.body.removed.sessions, 1)
  assert.equal(outcome.body.removed.subagents, 2)
  assert.equal(outcome.body.removed.attachments, 2)

  for (const id of ['session-root', 'session-sub-1', 'session-sub-2']) {
    assert.equal(await fileExists(fixture.paths.sessionDir(id)), false, `${id} should be deleted`)
  }
  for (const id of ['session-fork', 'session-side', 'session-rewind']) {
    assert.equal(await fileExists(fixture.paths.sessionDir(id)), true, `${id} should remain`)
  }
  assert.equal(await fileExists(fixture.paths.imageObject(rootSha)), false)
  assert.equal(await fileExists(fixture.paths.imageObject(childSha)), false)
  assert.equal(await fileExists(fixture.paths.imageObject(forkSha)), true)
  assert.deepEqual(
    new Set(fixture.emitted.map(entry => entry.id)),
    new Set(['session-root', 'session-sub-1', 'session-sub-2']),
  )
})

test('current main-view session is protected, including when it is a subagent descendant', async (t) => {
  const fixture = await createFixture(t)
  const sha = shaFor('protected-image')
  await fixture.writeImageObject(sha)
  await fixture.addSession('session-current', { live: true, events: [imageEvent(sha)], pinned: true })
  await fixture.addSession('session-child', { origin: 'subagent', parentSession: 'session-current' })

  const direct = await fixture.deleter.run(request(['session-current'], 'session-current'))
  assert.equal(direct.statusCode, 409)
  assert.equal(direct.body.ok, false)
  assert.equal(direct.body.error.code, 'current-session-protected')
  assert.match(direct.body.error.message, /先切换到其他对话/)
  assert.deepEqual(direct.body.error.ids, ['session-current'])

  const viaClosure = await fixture.deleter.run(request(['session-current'], 'session-child'))
  assert.equal(viaClosure.statusCode, 409)
  assert.equal(viaClosure.body.error.code, 'current-session-protected')
  assert.deepEqual(viaClosure.body.error.ids, ['session-child'])

  assert.equal(await fileExists(fixture.paths.sessionDir('session-current')), true)
  assert.equal(await fileExists(fixture.paths.sessionDir('session-child')), true)
  assert.equal(await fileExists(fixture.paths.projCache('session-current')), true)
  assert.equal(await fileExists(fixture.paths.imageObject(sha)), true)
  assert.equal(fixture.workspaces.calls.length, 0)
  assert.equal(fixture.agents.calls.some(call => call[0] === 'dispose'), false)
  assert.equal(fixture.storageDomain.deleted.length, 0)
  assert.equal(fixture.emitted.length, 0)
})

test('live sessions are archived before children-first disposal and then fully removed', async (t) => {
  const fixture = await createFixture(t)
  const order = []
  const originalArchive = fixture.workspaces.archiveSession.bind(fixture.workspaces)
  fixture.workspaces.archiveSession = async (id, options) => {
    order.push(['archive', id])
    return originalArchive(id, options)
  }
  for (const method of ['unpinSession', 'unarchiveSession']) {
    const original = fixture.workspaces[method].bind(fixture.workspaces)
    fixture.workspaces[method] = async (id) => {
      order.push([method, id])
      return original(id)
    }
  }

  await fixture.addSession('session-root', { live: true, pinned: true })
  await fixture.addSession('session-child', { origin: 'subagent', parentSession: 'session-root', live: true })
  await fixture.addSession('session-grandchild', { origin: 'subagent', parentSession: 'session-child', live: true })
  for (const id of ['session-root', 'session-child', 'session-grandchild']) {
    const captured = fixture.handles.get(id)
    const originalDispose = captured.handle.dispose
    captured.handle.dispose = async () => {
      order.push(['dispose', id])
      return originalDispose()
    }
  }

  const outcome = await fixture.deleter.run(request(['session-root']))
  assert.equal(outcome.statusCode, 200)
  assert.equal(outcome.body.ok, true)
  assert.equal(outcome.body.removed.sessions, 1)
  assert.equal(outcome.body.removed.subagents, 2)
  assert.equal(outcome.body.removed.workspaceRefs, 4)

  assert.deepEqual(order[0], ['archive', 'session-root'])
  assert.deepEqual(
    order.filter(entry => entry[0] === 'dispose').map(entry => entry[1]),
    ['session-grandchild', 'session-child', 'session-root'],
  )
  assert.equal(order.findIndex(entry => entry[0] === 'dispose') > 0, true)
  assert.equal(order.findIndex(entry => entry[0] === 'unarchiveSession') > order.findLastIndex(entry => entry[0] === 'dispose'), true)

  assert.equal(fixture.handles.size, 0)
  for (const id of ['session-root', 'session-child', 'session-grandchild']) {
    assert.equal(fixture.agents.get(id), undefined)
    assert.equal(await fileExists(fixture.paths.sessionDir(id)), false)
  }
  assert.equal(fixture.emitted.length, 3)
})

test('a live agent without a captured handle blocks the whole request before any mutation', async (t) => {
  const fixture = await createFixture(t)
  const sha = shaFor('blocked-image')
  await fixture.writeImageObject(sha)
  await fixture.addSession('session-blocked', { live: true, handle: false, pinned: true, events: [imageEvent(sha)] })

  const outcome = await fixture.deleter.run(request(['session-blocked']))
  assert.equal(outcome.statusCode, 409)
  assert.equal(outcome.body.ok, false)
  assert.equal(outcome.body.error.code, 'restart-required')
  assert.match(outcome.body.error.message, /重启 DSH/)
  assert.deepEqual(outcome.body.error.ids, ['session-blocked'])

  assert.equal(await fileExists(fixture.paths.sessionDir('session-blocked')), true)
  assert.equal(await fileExists(fixture.paths.projCache('session-blocked')), true)
  assert.equal(await fileExists(fixture.paths.imageObject(sha)), true)
  assert.equal(fixture.workspaces.calls.length, 0)
  assert.equal(fixture.agents.calls.some(call => call[0] === 'dispose'), false)
  assert.equal(fixture.storageDomain.deleted.length, 0)
  assert.equal(fixture.emitted.length, 0)

  const fixtureTwo = await createFixture(t)
  await fixtureTwo.addSession('session-mismatch', { live: true, handle: false })
  const liveAgent = fixtureTwo.agents.get('session-mismatch')
  fixtureTwo.handles.set('session-mismatch', {
    agent: { id: 'a-different-agent', session: { id: 'session-mismatch' } },
    handle: { dispose: async () => { throw new Error('must not be called') } },
  })
  assert.ok(liveAgent)
  const mismatch = await fixtureTwo.deleter.run(request(['session-mismatch']))
  assert.equal(mismatch.statusCode, 409)
  assert.equal(mismatch.body.error.code, 'restart-required')
  assert.equal(fixtureTwo.workspaces.calls.length, 0)
  assert.equal(await fileExists(fixtureTwo.paths.sessionDir('session-mismatch')), true)
  assert.equal(fixtureTwo.emitted.length, 0)

  const fixtureThree = await createFixture(t)
  await fixtureThree.addSession('session-parent-cold')
  await fixtureThree.addSession('session-sub-live', {
    origin: 'subagent',
    parentSession: 'session-parent-cold',
    live: true,
    handle: false,
  })
  const childBlocked = await fixtureThree.deleter.run(request(['session-parent-cold']))
  assert.equal(childBlocked.statusCode, 409)
  assert.equal(childBlocked.body.error.code, 'restart-required')
  assert.deepEqual(childBlocked.body.error.ids, ['session-sub-live'])
  assert.equal(fixtureThree.workspaces.calls.length, 0)
  assert.equal(await fileExists(fixtureThree.paths.sessionDir('session-parent-cold')), true)
  assert.equal(await fileExists(fixtureThree.paths.sessionDir('session-sub-live')), true)
  assert.equal(fixtureThree.emitted.length, 0)
})

test('one failed target does not block another independent target and failures are reported truthfully', async (t) => {
  const fixture = await createFixture(t)
  const archiveFailureSha = shaFor('archive-failure-image')
  const successSha = shaFor('archive-success-image')
  await fixture.writeImageObject(archiveFailureSha)
  await fixture.writeImageObject(successSha)
  await fixture.addSession('session-fails-archive', {
    title: '归档失败', events: [imageEvent(archiveFailureSha)], pinned: true,
  })
  await fixture.addSession('session-succeeds', {
    title: '删除成功', events: [imageEvent(successSha)],
  })

  const originalArchive = fixture.workspaces.archiveSession.bind(fixture.workspaces)
  fixture.workspaces.archiveSession = async (id, options) => {
    if (id === 'session-fails-archive') {
      fixture.workspaces.calls.push(['archive', id, { ...options }])
      throw new Error('archive provider failed')
    }
    return originalArchive(id, options)
  }

  const outcome = await fixture.deleter.run(request(['session-fails-archive', 'session-succeeds']))
  assert.equal(outcome.statusCode, 200)
  assert.equal(outcome.body.ok, false)
  assert.equal(outcome.body.results.length, 2)
  assert.equal(outcome.body.results[0].id, 'session-fails-archive')
  assert.equal(outcome.body.results[0].status, 'failed')
  assert.match(outcome.body.results[0].error, /archive-failed/)
  assert.deepEqual(outcome.body.results[1], { id: 'session-succeeds', status: 'deleted', title: '删除成功' })
  assert.equal(outcome.body.removed.sessions, 1)
  assert.equal(outcome.body.removed.attachments, 1)

  assert.equal(await fileExists(fixture.paths.sessionDir('session-fails-archive')), true)
  assert.equal(await fileExists(fixture.paths.projCache('session-fails-archive')), true)
  assert.equal(await fileExists(fixture.paths.imageObject(archiveFailureSha)), true)
  assert.equal(await fileExists(fixture.paths.sessionDir('session-succeeds')), false)
  assert.equal(await fileExists(fixture.paths.imageObject(successSha)), false)
  assert.deepEqual(fixture.emitted, [{ event: 'api-session/removed', id: 'session-succeeds' }])
})

test('a disposal failure preserves that target files and continues with other independent targets', async (t) => {
  const fixture = await createFixture(t)
  const failedSha = shaFor('dispose-failure-image')
  const successSha = shaFor('dispose-success-image')
  await fixture.writeImageObject(failedSha)
  await fixture.writeImageObject(successSha)
  await fixture.addSession('session-dispose-fails', {
    title: '停止失败', live: true, events: [imageEvent(failedSha)], pinned: true,
  })
  await fixture.addSession('session-dispose-succeeds', {
    title: '正常删除', events: [imageEvent(successSha)],
  })
  const failedHandle = fixture.handles.get('session-dispose-fails')
  const originalDispose = failedHandle.handle.dispose
  failedHandle.handle.dispose = async () => {
    fixture.agents.calls.push(['dispose-failed-attempt', 'session-dispose-fails'])
    await originalDispose()
    throw new Error('dispose provider failed')
  }

  const outcome = await fixture.deleter.run(request(['session-dispose-fails', 'session-dispose-succeeds']))
  assert.equal(outcome.statusCode, 200)
  assert.equal(outcome.body.ok, false)
  assert.equal(outcome.body.results[0].status, 'failed')
  assert.match(outcome.body.results[0].error, /dispose-failed/)
  assert.deepEqual(outcome.body.results[1], { id: 'session-dispose-succeeds', status: 'deleted', title: '正常删除' })
  assert.equal(outcome.body.removed.sessions, 1)
  assert.equal(await fileExists(fixture.paths.sessionDir('session-dispose-fails')), true)
  assert.equal(await fileExists(fixture.paths.projCache('session-dispose-fails')), true)
  assert.equal(await fileExists(fixture.paths.imageObject(failedSha)), true)
  assert.equal(fixture.workspaces.archived.has('session-dispose-fails'), false)
  assert.equal(await fileExists(fixture.paths.sessionDir('session-dispose-succeeds')), false)
  assert.equal(await fileExists(fixture.paths.imageObject(successSha)), false)
  assert.deepEqual(fixture.emitted, [{ event: 'api-session/removed', id: 'session-dispose-succeeds' }])
})

test('a disposal failure rolls back an archive created by this deletion and leaves all target data untouched', async (t) => {
  const fixture = await createFixture(t)
  const sha = shaFor('dispose-rollback-image')
  await fixture.writeImageObject(sha)
  const id = 'session-dispose-rollback'
  await fixture.addSession(id, {
    title: '新归档后停止失败',
    live: true,
    events: [imageEvent(sha)],
  })
  const captured = fixture.handles.get(id)
  const originalDispose = captured.handle.dispose
  captured.handle.dispose = async () => {
    await originalDispose()
    throw new Error('dispose provider failed')
  }

  const outcome = await fixture.deleter.run(request([id]))
  assert.equal(outcome.statusCode, 200)
  assert.equal(outcome.body.ok, false)
  assert.equal(outcome.body.results[0].status, 'failed')
  assert.match(outcome.body.results[0].error, /dispose-failed/)
  assert.equal(outcome.body.results[0].error.includes('归档状态恢复失败'), false)
  assert.deepEqual(outcome.body.warnings, [])
  assert.deepEqual(outcome.body.removed, {
    sessions: 0,
    subagents: 0,
    attachments: 0,
    workspaceRefs: 0,
    cacheRecords: 0,
  })

  assert.equal(fixture.workspaces.archived.has(id), false)
  const callNames = fixture.workspaces.calls.map(call => call[0])
  assert.equal(callNames.includes('archive'), true)
  assert.equal(callNames.includes('unarchive'), true)
  assert.equal(callNames.includes('unpin'), false)
  assert.equal(callNames.includes('detach'), false)
  assert.equal(await fileExists(fixture.paths.sessionDir(id)), true)
  assert.equal(await fileExists(fixture.paths.projCache(id)), true)
  assert.equal(await fileExists(fixture.paths.imageObject(sha)), true)
  assert.equal(fixture.workspaces.entities.get('workspace-1').sessionIds.includes(id), true)
  assert.equal(fixture.storageDomain.deleted.length, 0)
  assert.equal(fixture.emitted.length, 0)
})

test('a disposal failure leaves an already archived root archived', async (t) => {
  const fixture = await createFixture(t)
  const sha = shaFor('dispose-prearchived-image')
  await fixture.writeImageObject(sha)
  const id = 'session-prearchived-dispose-fails'
  await fixture.addSession(id, {
    title: '原本已归档',
    live: true,
    archived: true,
    events: [imageEvent(sha)],
  })
  const captured = fixture.handles.get(id)
  const originalDispose = captured.handle.dispose
  captured.handle.dispose = async () => {
    await originalDispose()
    throw new Error('dispose provider failed')
  }

  const outcome = await fixture.deleter.run(request([id]))
  assert.equal(outcome.statusCode, 200)
  assert.equal(outcome.body.ok, false)
  assert.equal(outcome.body.results[0].status, 'failed')
  assert.match(outcome.body.results[0].error, /dispose-failed/)
  assert.deepEqual(outcome.body.warnings, [])

  assert.equal(fixture.workspaces.archived.has(id), true)
  assert.equal(fixture.workspaces.calls.some(call => call[0] === 'archive'), false)
  assert.equal(fixture.workspaces.calls.some(call => call[0] === 'unarchive'), false)
  assert.equal(await fileExists(fixture.paths.sessionDir(id)), true)
  assert.equal(await fileExists(fixture.paths.projCache(id)), true)
  assert.equal(await fileExists(fixture.paths.imageObject(sha)), true)
  assert.equal(fixture.workspaces.entities.get('workspace-1').sessionIds.includes(id), true)
  assert.equal(fixture.storageDomain.deleted.length, 0)
  assert.equal(fixture.emitted.length, 0)
})

test('a failed archive rollback is reported without masking the primary dispose error', async (t) => {
  const fixture = await createFixture(t)
  const id = 'session-rollback-unavailable'
  await fixture.addSession(id, { title: '恢复失败', live: true })
  const captured = fixture.handles.get(id)
  const originalDispose = captured.handle.dispose
  captured.handle.dispose = async () => {
    await originalDispose()
    throw new Error('dispose provider failed')
  }
  const originalUnarchive = fixture.workspaces.unarchiveSession.bind(fixture.workspaces)
  fixture.workspaces.unarchiveSession = async (sessionId) => {
    if (sessionId === id) {
      fixture.workspaces.calls.push(['unarchive-attempt-failed', id])
      throw new Error('unarchive provider failed')
    }
    return originalUnarchive(sessionId)
  }

  const outcome = await fixture.deleter.run(request([id]))
  assert.equal(outcome.statusCode, 200)
  assert.equal(outcome.body.ok, false)
  assert.equal(outcome.body.results[0].status, 'failed')
  assert.match(outcome.body.results[0].error, /dispose-failed/)
  assert.match(outcome.body.results[0].error, /归档状态恢复失败/)
  assert.equal(outcome.body.warnings.length, 1)
  assert.match(outcome.body.warnings[0], /归档状态恢复失败/)
  assert.equal(outcome.body.warnings[0].includes(id), true)

  assert.equal(fixture.workspaces.archived.has(id), true)
  assert.equal(await fileExists(fixture.paths.sessionDir(id)), true)
  assert.equal(await fileExists(fixture.paths.projCache(id)), true)
  assert.equal(fixture.workspaces.entities.get('workspace-1').sessionIds.includes(id), true)
  assert.equal(fixture.storageDomain.deleted.length, 0)
  assert.equal(fixture.emitted.length, 0)
})

test('a cleanup failure after archive and disposal still restores the newly archived root', async (t) => {
  const fixture = await createFixture(t)
  const id = 'session-cleanup-failure-rollback'
  const sha = shaFor('cleanup-failure-image')
  await fixture.writeImageObject(sha)
  await fixture.addSession(id, { title: '清理失败', events: [imageEvent(sha)] })
  const originalUnarchive = fixture.workspaces.unarchiveSession.bind(fixture.workspaces)
  let attempts = 0
  fixture.workspaces.unarchiveSession = async (sessionId) => {
    if (sessionId === id) {
      attempts += 1
      if (attempts === 1) {
        fixture.workspaces.calls.push(['unarchive-cleanup-failed', id])
        throw new Error('cleanup unarchive failed')
      }
    }
    return originalUnarchive(sessionId)
  }

  const outcome = await fixture.deleter.run(request([id]))
  assert.equal(outcome.statusCode, 200)
  assert.equal(outcome.body.ok, false)
  assert.equal(outcome.body.results[0].status, 'failed')
  assert.match(outcome.body.results[0].error, /cleanup-failed/)
  assert.deepEqual(outcome.body.warnings, [])
  assert.equal(attempts, 2)
  assert.equal(fixture.workspaces.archived.has(id), false)
  assert.equal(await fileExists(fixture.paths.sessionDir(id)), true)
  assert.equal(await fileExists(fixture.paths.projCache(id)), true)
  assert.equal(await fileExists(fixture.paths.imageObject(sha)), true)
  assert.equal(fixture.workspaces.entities.get('workspace-1').sessionIds.includes(id), true)
  assert.equal(fixture.emitted.length, 0)
})

test('unsafe snapshot locations are rejected with 409 before any deletion', async (t) => {
  const fixture = await createFixture(t)
  const outsideDir = path.join(fixture.home, 'outside')
  await mkdir(outsideDir, { recursive: true })
  const outsideLog = path.join(outsideDir, 'session.v4.jsonl.zstd')
  await writeFile(outsideLog, 'outside')

  await fixture.addSession('session-outside-location', {
    location: { kind: 'jsonl', path: outsideLog },
    pinned: true,
  })

  const outcome = await fixture.deleter.run(request(['session-outside-location']))
  assert.equal(outcome.statusCode, 409)
  assert.equal(outcome.body.ok, false)
  assert.equal(outcome.body.error.code, 'unsupported-layout')
  assert.deepEqual(outcome.body.error.ids, ['session-outside-location'])
  assert.equal(await fileExists(outsideLog), true)
  assert.equal(await fileExists(fixture.paths.sessionDir('session-outside-location')), true)
  assert.equal(fixture.workspaces.calls.length, 0)
  assert.equal(fixture.storageDomain.deleted.length, 0)
  assert.equal(fixture.emitted.length, 0)
})

test('a symlinked session directory is never followed or deleted outside the sessions root', async (t) => {
  const fixture = await createFixture(t)
  const outside = path.join(fixture.home, 'outside-session-target')
  await mkdir(outside, { recursive: true })
  const outsideLog = path.join(outside, 'session.v4.jsonl.zstd')
  await writeFile(outsideLog, 'outside')
  const link = fixture.paths.sessionDir('session-link')
  await mkdir(path.dirname(link), { recursive: true })
  try {
    await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    return
  }

  try {
    await fixture.addSession('session-link', {
      createDir: false,
      location: { kind: 'jsonl', path: path.join(link, 'session.v4.jsonl.zstd') },
    })

    const outcome = await fixture.deleter.run(request(['session-link']))
    assert.equal(outcome.statusCode, 409)
    assert.equal(outcome.body.error.code, 'unsupported-layout')
    assert.equal(await fileExists(path.join(outside, 'session.v4.jsonl.zstd')), true)
    assert.equal(await fileExists(link), true)
    assert.equal(fixture.workspaces.calls.length, 0)
    assert.equal(fixture.emitted.length, 0)
  } finally {
    const { rmdir } = await import('node:fs/promises')
    try {
      await rmdir(link)
    } catch {
      // The temporary directory cleanup below still removes the fixture root.
    }
  }
})

test('session ids are validated and traversal or separators never reach the filesystem', async (t) => {
  const fixture = await createFixture(t)
  await fixture.addSession('session-safe')
  const invalidIds = ['../session-safe', 'session/safe', 'session\\safe', '..', '.', '', 'a'.repeat(129), 'has space', '中文-id']
  for (const id of invalidIds) {
    const outcome = await fixture.deleter.run(request([id]))
    assert.equal(outcome.statusCode, 400, JSON.stringify(id))
    assert.equal(outcome.body.ok, false)
    assert.equal(outcome.body.error.code, 'bad-request')
  }
  const duplicate = await fixture.deleter.run(request(['session-safe', 'session-safe', 'session-safe']))
  assert.equal(duplicate.statusCode, 200)
  assert.deepEqual(duplicate.body.results, [{ id: 'session-safe', status: 'deleted' }])

  const tooMany = Array.from({ length: 201 }, (_, index) => `session-limit-${index}`)
  const tooManyOutcome = await fixture.deleter.run(request(tooMany))
  assert.equal(tooManyOutcome.statusCode, 400)
  assert.equal(tooManyOutcome.body.error.code, 'too-many')

  const badConfirm = await fixture.deleter.run({ sessionIds: ['session-safe'], currentSessionId: null, confirmText: '删除' })
  assert.equal(badConfirm.statusCode, 400)
  assert.equal(badConfirm.body.error.code, 'confirmation-required')

  const noTargets = await fixture.deleter.run(request([]))
  assert.equal(noTargets.statusCode, 400)
  assert.equal(noTargets.body.error.code, 'bad-request')
})

test('patchAgentHandles captures handles from create, resume, and createFromData, then restores safely', async () => {
  class ConcreteService {
    constructor() {
      this.tag = 'concrete-service'
      this.lastPromise = null
    }

    create(options) {
      this.lastPromise = Promise.resolve({
        agent: { id: options.sessionId, session: { id: options.sessionId }, tag: this.tag },
        dispose: async () => {},
      })
      return this.lastPromise
    }

    resume(options) {
      return Promise.resolve({
        agent: { id: options.sessionId, session: { id: options.sessionId }, tag: this.tag },
        dispose: async () => {},
      })
    }

    createFromData(_data, options) {
      return Promise.resolve({
        agent: { id: options.sessionId, session: { id: options.sessionId }, tag: this.tag },
        dispose: async () => {},
      })
    }
  }
  const concrete = new ConcreteService()
  const originalResume = concrete.resume
  const originalCreateFromData = concrete.createFromData
  const service = {
    [Symbol.for('cordis.original')]: concrete,
    create: (...args) => concrete.create(...args),
    resume: (...args) => concrete.resume(...args),
    createFromData: (...args) => concrete.createFromData(...args),
  }
  const store = new Map()
  const restore = patchAgentHandles({ agents: service }, store)

  const created = service.create({ sessionId: 'session-created' })
  assert.equal(created, concrete.lastPromise)
  const createdHandle = await created
  await Promise.resolve()
  const resumedHandle = await service.resume({ sessionId: 'session-resumed' })
  const fromDataHandle = await service.createFromData({}, { sessionId: 'session-data' })
  await Promise.resolve()

  assert.equal(store.get('session-created').agent, createdHandle.agent)
  assert.equal(store.get('session-created').handle, createdHandle)
  assert.equal(store.get('session-resumed').handle, resumedHandle)
  assert.equal(store.get('session-data').handle, fromDataHandle)
  assert.equal(store.get('session-created').agent.tag, 'concrete-service')

  const externalCreate = async () => 'external'
  concrete.create = externalCreate
  restore()
  assert.equal(concrete.create, externalCreate)
  assert.equal(Object.prototype.hasOwnProperty.call(concrete, 'resume'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(concrete, 'createFromData'), false)
  assert.equal(concrete.resume, originalResume)
  assert.equal(concrete.createFromData, originalCreateFromData)
  restore()
  assert.equal(concrete.create, externalCreate)
})

test('preflight failure from persistence.list blocks every mutation with precondition-failed', async (t) => {
  const fixture = await createFixture(t)
  await fixture.addSession('session-list-fails')
  fixture.persistence.list = async () => {
    throw new Error('storage unavailable')
  }
  const outcome = await fixture.deleter.run(request(['session-list-fails']))
  assert.equal(outcome.statusCode, 409)
  assert.equal(outcome.body.error.code, 'precondition-failed')
  assert.equal(await fileExists(fixture.paths.sessionDir('session-list-fails')), true)
  assert.equal(fixture.workspaces.calls.length, 0)
  assert.equal(fixture.storageDomain.deleted.length, 0)
  assert.equal(fixture.emitted.length, 0)
})

test('pending unmaterialized sessions can be skipped or deleted without touching unrelated files', async (t) => {
  const fixture = await createFixture(t)
  await fixture.addSession('session-pending', {
    createDir: false,
    location: null,
    withCache: true,
  })
  const outcome = await fixture.deleter.run(request(['session-pending']))
  assert.equal(outcome.statusCode, 200)
  assert.equal(outcome.body.ok, true)
  assert.equal(outcome.body.results[0].status, 'deleted')
  assert.equal(outcome.body.removed.sessions, 1)
  assert.equal(outcome.body.removed.cacheRecords, 1)
  assert.deepEqual(fixture.emitted, [{ event: 'api-session/removed', id: 'session-pending' }])
})

test('a nonexistent id stays idempotently skipped even when unrelated session logs cannot be read', async (t) => {
  const fixture = await createFixture(t)
  await fixture.addSession('session-unreadable-unrelated')
  fixture.persistence.open = async () => {
    throw new Error('unrelated session log is unavailable')
  }
  const outcome = await fixture.deleter.run(request(['session-does-not-exist']))
  assert.equal(outcome.statusCode, 200)
  assert.equal(outcome.body.ok, true)
  assert.deepEqual(outcome.body.results, [{ id: 'session-does-not-exist', status: 'skipped' }])
  assert.equal(outcome.body.removed.sessions, 0)
  assert.equal(fixture.workspaces.calls.length, 0)
  assert.equal(fixture.emitted.length, 0)
  assert.equal(await fileExists(fixture.paths.sessionDir('session-unreadable-unrelated')), true)
})

test('createHistoryDeleter can be constructed with a context directly', async (t) => {
  const fixture = await createFixture(t)
  await fixture.addSession('session-direct-ctx')
  const deleter = createHistoryDeleter({
    ...fixture.ctx,
    dshHome: fixture.home,
    agentHandles: fixture.handles,
  })
  const outcome = await deleter.run(request(['session-direct-ctx']))
  assert.equal(outcome.statusCode, 200)
  assert.equal(outcome.body.results[0].status, 'deleted')
})

test('project workspace grouping directory is retained after deleting its last session', async (t) => {
  const fixture = await createFixture(t)
  await fixture.addSession('session-last-in-project')
  const projectDir = path.join(fixture.sessionsRoot, PROJECT)
  const outcome = await fixture.deleter.run(request(['session-last-in-project']))
  assert.equal(outcome.statusCode, 200)
  assert.equal(await fileExists(fixture.paths.sessionDir('session-last-in-project')), false)
  assert.equal(await fileExists(projectDir), true)
  assert.equal(await fileExists(fixture.sessionsRoot), true)
})

test('overlapping parent and subagent requests are deduplicated without double counting', async (t) => {
  const fixture = await createFixture(t)
  await fixture.addSession('session-overlap-root', { title: '父会话' })
  await fixture.addSession('session-overlap-child', { origin: 'subagent', parentSession: 'session-overlap-root' })

  const outcome = await fixture.deleter.run(request(['session-overlap-child', 'session-overlap-root']))
  assert.equal(outcome.statusCode, 200)
  assert.equal(outcome.body.ok, true)
  assert.deepEqual(outcome.body.results, [
    { id: 'session-overlap-child', status: 'deleted' },
    { id: 'session-overlap-root', status: 'deleted', title: '父会话' },
  ])
  assert.equal(outcome.body.removed.sessions, 1)
  assert.equal(outcome.body.removed.subagents, 1)
  assert.deepEqual(
    new Set(fixture.emitted.map(entry => entry.id)),
    new Set(['session-overlap-root', 'session-overlap-child']),
  )
  assert.equal(fixture.emitted.length, 2)
  for (const id of ['session-overlap-root', 'session-overlap-child']) {
    assert.equal(await fileExists(fixture.paths.sessionDir(id)), false)
  }
})

test('concurrent delete requests for the same session are serialized and the second is skipped', async (t) => {
  const fixture = await createFixture(t)
  await fixture.addSession('session-race', { title: '并发会话' })
  const [first, second] = await Promise.all([
    fixture.deleter.run(request(['session-race'])),
    fixture.deleter.run(request(['session-race'])),
  ])
  assert.equal(first.statusCode, 200)
  assert.equal(second.statusCode, 200)
  assert.deepEqual(first.body.results, [{ id: 'session-race', status: 'deleted', title: '并发会话' }])
  assert.deepEqual(second.body.results, [{ id: 'session-race', status: 'skipped' }])
  assert.equal(first.body.removed.sessions, 1)
  assert.equal(second.body.removed.sessions, 0)
  assert.equal(fixture.emitted.length, 1)
})

test('Host plugin entry exports name, inject, apply and registers exact authenticated routes without shadowing client assets', async () => {
  const plugin = await import('../lib/index.js')
  assert.equal(plugin.name, 'dsh-delete-history')
  assert.deepEqual(plugin.inject, ['webServer', 'agents', 'sessionPersistence', 'workspaceRegistry', 'storageDomain'])
  assert.equal(typeof plugin.apply, 'function')

  const originalCreate = async () => ({})
  const originalResume = async () => ({})
  const originalCreateFromData = async () => ({})
  const agents = {
    create: originalCreate,
    resume: originalResume,
    createFromData: originalCreateFromData,
  }
  const effects = []
  const registeredRoutes = []
  let routeDisposed = 0
  const ctx = {
    agents,
    webServer: {
      register(route) {
        registeredRoutes.push(route)
        return () => {
          routeDisposed += 1
        }
      },
    },
    logger: { info() {} },
    effect(callback, label) {
      const dispose = callback()
      effects.push({ label, dispose })
      return dispose
    },
  }

  plugin.apply(ctx)
  assert.equal(effects.length, 2)
  assert.notEqual(agents.create, originalCreate)
  assert.equal(registeredRoutes.length, 2)
  assert.deepEqual(registeredRoutes.map(route => route.path).sort(), [
    '/plugins/dsh-delete-history/delete',
    '/plugins/dsh-delete-history/health',
  ])
  for (const route of registeredRoutes) {
    assert.equal(route.kind, 'exact')
    assert.equal(route.auth, 'required')
    assert.equal(typeof route.handler, 'function')
  }

  await effects[1].dispose()
  assert.equal(routeDisposed, 2)
  await effects[0].dispose()
  assert.equal(agents.create, originalCreate)
  assert.equal(agents.resume, originalResume)
  assert.equal(agents.createFromData, originalCreateFromData)
})
