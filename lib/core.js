import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const PLUGIN_NAME = 'dsh-delete-history'
export const PLUGIN_VERSION = '1.0.0'
export const CONFIRM_PHRASE = '彻底删除'
export const MAX_SESSION_IDS = 200
export const MAX_BODY_BYTES = 65536
export const CLIENT_BATCH_SIZE = 50

export const AGENT_HANDLES_SYMBOL = Symbol.for('dsh-delete-history.agentHandles')
export const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
export const SHA256_PATTERN = /^[a-f0-9]{64}$/
export const ATTACHMENT_ID_PATTERN = /^sha256:([a-f0-9]{64})$/
export const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

const AGENT_METHODS = ['create', 'createFromData', 'resume']
const SCAN_PAGE_SIZE = 500
const MAX_SCAN_PAGES = 100000

class DeleteHttpError extends Error {
  constructor(statusCode, code, message, extra = {}) {
    super(message)
    this.name = 'DeleteHttpError'
    this.statusCode = statusCode
    this.code = code
    this.extra = extra
  }

  toJSON() {
    return { code: this.code, message: this.message, ...this.extra }
  }
}

export function resolveDshHome(env = process.env, homeDirectory = os.homedir()) {
  const configured = typeof env?.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  return path.resolve(configured || path.join(homeDirectory, '.dsh'))
}

export function ensureAgentHandleStore(target = globalThis) {
  let store = target[AGENT_HANDLES_SYMBOL]
  if (!(store instanceof Map)) {
    store = new Map()
    target[AGENT_HANDLES_SYMBOL] = store
  }
  return store
}

function captureHandle(handle, store) {
  try {
    const agent = handle?.agent
    const id = agent?.id ?? agent?.session?.id
    if (typeof id === 'string' && id.length > 0 && typeof handle?.dispose === 'function') {
      store.set(id, { agent, handle })
    }
  } catch {
    // Capture must never disturb the original agent call.
  }
}

/**
 * Wrap the concrete agent registry so every created/resumed AgentHandle can be
 * disposed by the history deleter. Returns an idempotent restore function.
 */
export function patchAgentHandles(ctxOrAgents, store = ensureAgentHandleStore()) {
  const agents = ctxOrAgents?.agents && typeof ctxOrAgents.agents.create === 'function'
    ? ctxOrAgents.agents
    : ctxOrAgents
  const real = agents?.[Symbol.for('cordis.original')] ?? agents
  if (!real || (typeof real !== 'object' && typeof real !== 'function')) {
    return () => {}
  }

  const patched = []
  for (const method of AGENT_METHODS) {
    const original = real[method]
    if (typeof original !== 'function') continue
    const hadOwn = Object.prototype.hasOwnProperty.call(real, method)
    const wrapper = function (...args) {
      const result = Reflect.apply(original, this, args)
      if (result && typeof result.then === 'function') {
        result.then(
          (handle) => captureHandle(handle, store),
          () => {},
        )
        return result
      }
      captureHandle(result, store)
      return result
    }
    try {
      real[method] = wrapper
      patched.push({ method, original, wrapper, hadOwn })
    } catch {
      // A frozen/read-only service cannot be wrapped; preflight still refuses
      // deletion when it encounters a live Agent without a captured handle.
    }
  }

  let restored = false
  return function restoreAgentHandles() {
    if (restored) return
    restored = true
    for (let i = patched.length - 1; i >= 0; i -= 1) {
      const { method, original, wrapper, hadOwn } = patched[i]
      if (real[method] !== wrapper) continue
      try {
        if (hadOwn) real[method] = original
        else delete real[method]
      } catch {
        // Leave an externally frozen method untouched.
      }
    }
  }
}

export function validateDeleteRequest(payload) {
  const fail = (statusCode, code, message) => {
    throw new DeleteHttpError(statusCode, code, message)
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    fail(400, 'bad-request', '请求体必须是 JSON 对象。')
  }
  if (payload.confirmText !== CONFIRM_PHRASE) {
    fail(400, 'confirmation-required', `必须输入精确短语“${CONFIRM_PHRASE}”以确认删除。`)
  }
  const currentSessionId = payload.currentSessionId ?? null
  if (currentSessionId !== null
    && (typeof currentSessionId !== 'string' || !SESSION_ID_PATTERN.test(currentSessionId))) {
    fail(400, 'bad-request', 'currentSessionId 格式无效。')
  }
  if (!Array.isArray(payload.sessionIds)) {
    fail(400, 'bad-request', 'sessionIds 必须是字符串数组。')
  }
  const unique = []
  const seen = new Set()
  for (const raw of payload.sessionIds) {
    if (typeof raw !== 'string' || !SESSION_ID_PATTERN.test(raw)) {
      fail(400, 'bad-request', '包含无效的会话 ID。')
    }
    if (!seen.has(raw)) {
      seen.add(raw)
      unique.push(raw)
    }
  }
  if (unique.length === 0) {
    fail(400, 'bad-request', '至少需要选择一个会话。')
  }
  if (unique.length > MAX_SESSION_IDS) {
    fail(400, 'too-many', `一次最多删除 ${MAX_SESSION_IDS} 个会话。`)
  }
  return { sessionIds: unique, currentSessionId }
}

function isMissing(error) {
  return error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')
}

function relativeSegments(root, target) {
  const rel = path.relative(root, target)
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return null
  }
  return rel.split(path.sep)
}

function isInside(root, target) {
  return relativeSegments(root, target) !== null
}

function samePath(left, right) {
  return path.relative(left, right) === ''
}

function sameSegment(left, right) {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function hasExpectedSegments(actual, expected) {
  if (!actual || actual.length !== expected.length) return false
  return expected.every((segment, index) => sameSegment(actual[index], segment))
}

async function lstatOrNull(target) {
  try {
    return await fs.lstat(target)
  } catch (error) {
    if (isMissing(error)) return null
    throw error
  }
}

async function realpathOrNull(target) {
  try {
    return await fs.realpath(target)
  } catch (error) {
    if (isMissing(error)) return null
    throw error
  }
}

async function prepareRoots(dshHome) {
  const home = path.resolve(dshHome)
  const homeReal = await realpathOrNull(home)
  let sessionsReal = null
  let sessionsUnsafe = false
  if (homeReal !== null) {
    const sessionsPath = path.join(home, 'sessions')
    const stat = await lstatOrNull(sessionsPath)
    if (stat !== null) {
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        sessionsUnsafe = true
      } else {
        const real = await realpathOrNull(sessionsPath)
        if (real !== null && samePath(real, path.join(homeReal, 'sessions'))) {
          sessionsReal = real
        } else {
          sessionsUnsafe = true
        }
      }
    }
  }
  return { home, homeReal, sessionsReal, sessionsUnsafe }
}

/**
 * Resolve a known DSH-owned directory, refusing symlinks or unexpected paths.
 * Returns null when the directory does not exist.
 */
async function resolveOwnedDirectory(homeReal, relativePath, { optional = true } = {}) {
  if (homeReal === null) return null
  const candidate = path.join(homeReal, ...relativePath)
  const stat = await lstatOrNull(candidate)
  if (stat === null) return null
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    if (optional) return null
    throw new Error('unsupported-layout')
  }
  const real = await realpathOrNull(candidate)
  if (real === null) return null
  const segments = relativeSegments(homeReal, real)
  if (!hasExpectedSegments(segments, relativePath)) {
    if (optional) return null
    throw new Error('unsupported-layout')
  }
  return real
}

async function scanSessionDirs(sessionsReal, id) {
  const dirs = []
  const unsafe = []
  if (sessionsReal === null) return { dirs, unsafe }
  let projectEntries
  try {
    projectEntries = await fs.readdir(sessionsReal, { withFileTypes: true })
  } catch (error) {
    if (isMissing(error)) return { dirs, unsafe }
    throw error
  }
  for (const projectEntry of projectEntries) {
    if (!projectEntry.isDirectory()) continue
    const projectPath = path.join(sessionsReal, projectEntry.name)
    const projectStat = await lstatOrNull(projectPath)
    if (projectStat === null || projectStat.isSymbolicLink() || !projectStat.isDirectory()) continue
    let entries
    try {
      entries = await fs.readdir(projectPath, { withFileTypes: true })
    } catch (error) {
      if (isMissing(error)) continue
      throw error
    }
    for (const entry of entries) {
      if (entry.name !== id) continue
      const candidate = path.join(projectPath, id)
      if (entry.isSymbolicLink()) {
        unsafe.push(candidate)
        continue
      }
      if (!entry.isDirectory()) continue
      const real = await realpathOrNull(candidate)
      if (real === null) {
        unsafe.push(candidate)
        continue
      }
      const segments = relativeSegments(sessionsReal, real)
      if (!segments || segments.length !== 2 || segments[1] !== id) {
        unsafe.push(candidate)
        continue
      }
      const realStat = await lstatOrNull(real)
      if (realStat === null || realStat.isSymbolicLink() || !realStat.isDirectory()) {
        unsafe.push(candidate)
        continue
      }
      if (!dirs.includes(real)) dirs.push(real)
    }
  }
  return { dirs, unsafe }
}

function extractAttachmentRefs(events) {
  const refs = new Map()
  const stack = [events]
  const seen = new WeakSet()
  while (stack.length > 0) {
    const value = stack.pop()
    if (!value || typeof value !== 'object') continue
    if (seen.has(value)) continue
    seen.add(value)
    if (Array.isArray(value)) {
      for (const item of value) stack.push(item)
      continue
    }
    if (typeof value.attachmentId === 'string') {
      const match = ATTACHMENT_ID_PATTERN.exec(value.attachmentId)
      if (match) {
        const sha = match[1]
        let names = refs.get(sha)
        if (!names) {
          names = new Set()
          refs.set(sha, names)
        }
        // ImageAttachmentRef also carries an optional display name; only a
        // file reference (attachmentId + name, no mediaType) names a files/ alias.
        if (value.mediaType === undefined && isSafeAliasName(value.name)) names.add(value.name)
      }
    }
    for (const key of Object.keys(value)) {
      const child = value[key]
      if (child && typeof child === 'object') stack.push(child)
    }
  }
  return refs
}

function isSafeAliasName(name) {
  return typeof name === 'string'
    && name.length > 0
    && name !== '.'
    && name !== '..'
    && !name.includes('/')
    && !name.includes('\\')
    && !name.includes('\0')
    && !name.includes(':')
    && path.basename(name) === name
}

function mergeRefs(target, source) {
  for (const [sha, names] of source) {
    let current = target.get(sha)
    if (!current) {
      current = new Set()
      target.set(sha, current)
    }
    for (const name of names) current.add(name)
  }
}

async function scanSessionRefs(persistence, id) {
  const handle = await persistence.open(id, 'read')
  if (!handle || typeof handle.read !== 'function') {
    throw new Error('persistence-read-unsupported')
  }
  let failure
  try {
    const refs = new Map()
    let offset = 0
    for (let page = 0; page < MAX_SCAN_PAGES; page += 1) {
      const slice = await handle.read(offset, SCAN_PAGE_SIZE)
      const events = Array.isArray(slice?.events) ? slice.events : []
      if (events.length === 0) return refs
      mergeRefs(refs, extractAttachmentRefs(events))
      const last = events[events.length - 1]
      let next = Number.isSafeInteger(last?.seq) ? last.seq + 1 : offset + events.length
      if (next <= offset) next = offset + events.length
      offset = next
    }
    throw new Error('persistence-scan-limit')
  } catch (error) {
    failure = error
    throw error
  } finally {
    try {
      await handle.close?.()
    } catch (closeError) {
      if (failure === undefined) throw closeError
    }
  }
}

async function buildClosure(rootId, snapshotsById, childrenByParent) {
  const closure = new Set()
  const queue = [rootId]
  while (queue.length > 0) {
    const id = queue.shift()
    if (closure.has(id) || !snapshotsById.has(id)) continue
    closure.add(id)
    const children = childrenByParent.get(id)
    if (children) {
      for (const child of children) {
        if (!closure.has(child)) queue.push(child)
      }
    }
  }
  return closure
}

function normalizeList(value) {
  return Array.isArray(value) ? value : []
}

function getWorkspaceSets(workspaceRegistry) {
  return {
    archived: new Set(normalizeList(workspaceRegistry?.archivedSessionIds)),
    pinned: new Set(normalizeList(workspaceRegistry?.pinnedSessionIds)),
  }
}

function titleOfSnapshot(snapshot) {
  const title = snapshot?.header?.title
  return typeof title === 'string' && title.length > 0 ? title : undefined
}

function originOfSnapshot(snapshot) {
  return snapshot?.header?.origin === 'subagent' ? 'subagent' : 'session'
}

function resultError(code, message) {
  return `${code}: ${message}`
}

function logFailure(logger, id, code) {
  try {
    logger?.warn?.(`${PLUGIN_NAME}: session ${id} failed (${code})`)
  } catch {
    // Logging is best-effort and never carries conversation content.
  }
}

async function preflight(options, requestedIds, currentSessionId) {
  const ctx = options.ctx ?? options
  const dshHome = options.dshHome ?? resolveDshHome(options.env, options.homedir)
  const persistence = options.sessionPersistence
    ?? ctx?.sessionPersistence
    ?? (typeof ctx?.get === 'function' ? ctx.get('sessionPersistence') : undefined)
  const agents = options.agents
    ?? ctx?.agents
    ?? (typeof ctx?.get === 'function' ? ctx.get('agents') : undefined)
  const workspaceRegistry = options.workspaceRegistry
    ?? ctx?.workspaceRegistry
    ?? (typeof ctx?.get === 'function' ? ctx.get('workspaceRegistry') : undefined)
  const storageDomain = options.storageDomain
    ?? ctx?.storageDomain
    ?? (typeof ctx?.get === 'function' ? ctx.get('storageDomain') : undefined)
  const handleStore = options.agentHandles ?? ensureAgentHandleStore()

  if (!persistence || typeof persistence.list !== 'function' || typeof persistence.open !== 'function') {
    throw new DeleteHttpError(409, 'precondition-failed', '会话存储服务不可用，未删除任何数据。')
  }
  if (!agents || typeof agents.get !== 'function') {
    throw new DeleteHttpError(409, 'precondition-failed', '无法检查运行中的会话，未删除任何数据。')
  }
  if (!workspaceRegistry || typeof workspaceRegistry.list !== 'function'
    || typeof workspaceRegistry.archiveSession !== 'function'
    || typeof workspaceRegistry.unpinSession !== 'function'
    || typeof workspaceRegistry.unarchiveSession !== 'function') {
    throw new DeleteHttpError(409, 'precondition-failed', '工作区服务不可用，未删除任何数据。')
  }

  const roots = await prepareRoots(dshHome)

  let snapshots
  try {
    snapshots = await persistence.list()
  } catch {
    throw new DeleteHttpError(409, 'precondition-failed', '无法读取会话列表，未删除任何数据。')
  }
  if (!Array.isArray(snapshots)) snapshots = []

  const snapshotsById = new Map()
  for (const snapshot of snapshots) {
    const id = snapshot?.header?.id
    if (typeof id === 'string' && !snapshotsById.has(id)) snapshotsById.set(id, snapshot)
  }

  for (const id of requestedIds) {
    if (snapshotsById.has(id)) continue
    const live = agents.get(id)
    if (!live) continue
    const captured = handleStore.get(id)
    if (!captured || captured.agent !== live || typeof captured.handle?.dispose !== 'function') {
      throw new DeleteHttpError(
        409,
        'restart-required',
        '该会话在插件加载前已打开，请重启 DSH 后再删除。',
        { ids: [id] },
      )
    }
    let snapshot
    try {
      snapshot = typeof persistence.stat === 'function' ? await persistence.stat(id) : undefined
    } catch {
      snapshot = undefined
    }
    if (!snapshot?.header?.id) {
      throw new DeleteHttpError(409, 'precondition-failed', '无法读取活动会话的元数据，未删除任何数据。', { ids: [id] })
    }
    snapshotsById.set(id, snapshot)
  }

  const childrenByParent = new Map()
  for (const [id, snapshot] of snapshotsById) {
    const header = snapshot.header
    if (header?.origin !== 'subagent' || typeof header.parentSession !== 'string') continue
    let children = childrenByParent.get(header.parentSession)
    if (!children) {
      children = []
      childrenByParent.set(header.parentSession, children)
    }
    children.push(id)
  }

  const closures = new Map()
  const targetIds = new Set()
  for (const id of requestedIds) {
    if (!snapshotsById.has(id)) continue
    const closure = await buildClosure(id, snapshotsById, childrenByParent)
    closures.set(id, closure)
    for (const member of closure) targetIds.add(member)
  }

  if (currentSessionId !== null
    && (requestedIds.includes(currentSessionId) || targetIds.has(currentSessionId))) {
    throw new DeleteHttpError(
      409,
      'current-session-protected',
      '当前正在查看的会话不能删除，请先切换到其他对话。',
      { ids: [currentSessionId] },
    )
  }

  const missingHandles = []
  for (const id of targetIds) {
    const live = agents.get(id)
    if (!live) continue
    const captured = handleStore.get(id)
    if (!captured || captured.agent !== live || typeof captured.handle?.dispose !== 'function') {
      missingHandles.push(id)
    }
  }
  if (missingHandles.length > 0) {
    throw new DeleteHttpError(
      409,
      'restart-required',
      '该会话在插件加载前已打开，请重启 DSH 后再删除。',
      { ids: missingHandles },
    )
  }

  if (roots.sessionsUnsafe && targetIds.size > 0) {
    throw new DeleteHttpError(409, 'unsupported-layout', '会话目录布局不受支持，未删除任何数据。')
  }

  const artifactDirs = new Map()
  for (const id of targetIds) {
    const scan = await scanSessionDirs(roots.sessionsReal, id)
    if (scan.unsafe.length > 0) {
      throw new DeleteHttpError(409, 'unsupported-layout', '会话目录布局不受支持，未删除任何数据。', { ids: [id] })
    }
    const snapshot = snapshotsById.get(id)
    const location = snapshot?.location
    if (location !== undefined) {
      if (!location || location.kind !== 'jsonl' || typeof location.path !== 'string' || !path.isAbsolute(location.path)) {
        throw new DeleteHttpError(409, 'unsupported-layout', '会话日志位置不受支持，未删除任何数据。', { ids: [id] })
      }
      if (roots.sessionsReal === null) {
        throw new DeleteHttpError(409, 'unsupported-layout', '会话目录不存在或不可用，未删除任何数据。', { ids: [id] })
      }
      const locationPath = path.resolve(location.path)
      const locationSegments = relativeSegments(roots.sessionsReal, locationPath)
      if (!locationSegments || locationSegments.length !== 3 || locationSegments[1] !== id) {
        throw new DeleteHttpError(409, 'unsupported-layout', '会话日志位置不受支持，未删除任何数据。', { ids: [id] })
      }
      const locationDir = path.dirname(locationPath)
      const locationDirReal = await realpathOrNull(locationDir)
      if (locationDirReal === null || !scan.dirs.some(dir => samePath(dir, locationDirReal))) {
        throw new DeleteHttpError(409, 'unsupported-layout', '会话日志位置与目录不匹配，未删除任何数据。', { ids: [id] })
      }
    }
    artifactDirs.set(id, scan.dirs)
  }

  const refsBySession = new Map()
  if (targetIds.size > 0) {
    for (const id of snapshotsById.keys()) {
      try {
        refsBySession.set(id, await scanSessionRefs(persistence, id))
      } catch {
        const target = targetIds.has(id)
        throw new DeleteHttpError(
          409,
          'precondition-failed',
          target ? '无法读取待删除会话日志，未删除任何数据。' : '无法确认附件是否被其他会话共享，未删除任何数据。',
          { ids: [id] },
        )
      }
    }
  }

  const depths = new Map()
  for (const [rootId, closure] of closures) {
    const queue = [[rootId, 0]]
    while (queue.length > 0) {
      const [id, depth] = queue.shift()
      if (!closure.has(id)) continue
      if ((depths.get(id) ?? -1) >= depth) continue
      depths.set(id, depth)
      for (const child of childrenByParent.get(id) ?? []) {
        if (closure.has(child)) queue.push([child, depth + 1])
      }
    }
  }

  return {
    ctx, dshHome, roots, persistence, agents, workspaceRegistry, storageDomain, handleStore,
    snapshotsById, closures, targetIds, artifactDirs, refsBySession, depths,
  }
}

async function removeContainedFile(rootDir, filePath) {
  if (rootDir === null) return false
  const lexicalSegments = relativeSegments(rootDir, filePath)
  if (!lexicalSegments || lexicalSegments.length === 0) return false
  let stat
  try {
    stat = await fs.lstat(filePath)
  } catch (error) {
    if (isMissing(error)) return false
    throw error
  }
  if (!stat.isFile() || stat.isSymbolicLink()) return false
  const real = await realpathOrNull(filePath)
  if (real === null) return false
  if (!relativeSegments(rootDir, real)) throw new Error('artifact-path-escape')
  await fs.unlink(real)
  return true
}

async function removeProjectionCacheFile(homeReal, id) {
  if (homeReal === null) return false
  const dir = await resolveOwnedDirectory(homeReal, ['storages', 'session_projcache', 'sessions'])
  if (dir === null) return false
  return removeContainedFile(dir, path.join(dir, `${id}.json`))
}

async function removeAliasFiles(filesRoot, sha, names, warnings) {
  if (filesRoot === null) return { removed: 0, failed: false }
  const prefix = sha.slice(0, 2)
  const prefixDir = path.join(filesRoot, prefix)
  const shaDir = path.join(prefixDir, sha)
  const prefixStat = await lstatOrNull(prefixDir)
  if (prefixStat === null) return { removed: 0, failed: false }
  if (prefixStat.isSymbolicLink() || !prefixStat.isDirectory()) {
    warnings.push(`附件别名目录布局异常，已跳过：${sha.slice(0, 8)}…`)
    return { removed: 0, failed: true }
  }
  const shaStat = await lstatOrNull(shaDir)
  if (shaStat === null) return { removed: 0, failed: false }
  if (shaStat.isSymbolicLink() || !shaStat.isDirectory()) {
    warnings.push(`附件别名目录布局异常，已跳过：${sha.slice(0, 8)}…`)
    return { removed: 0, failed: true }
  }
  const shaReal = await realpathOrNull(shaDir)
  const shaSegments = shaReal ? relativeSegments(filesRoot, shaReal) : null
  if (!shaSegments || shaSegments.length !== 2
    || !sameSegment(shaSegments[0], prefix) || shaSegments[1] !== sha) {
    warnings.push(`附件别名目录越界，已跳过：${sha.slice(0, 8)}…`)
    return { removed: 0, failed: true }
  }

  let removed = 0
  let failed = false
  for (const name of names) {
    if (!isSafeAliasName(name)) continue
    try {
      if (await removeContainedFile(shaReal, path.join(shaReal, name))) removed += 1
    } catch {
      failed = true
      warnings.push(`附件别名删除失败：${sha.slice(0, 8)}…`)
    }
  }
  try {
    await fs.rmdir(shaReal)
  } catch {
    // Keep non-empty alias directories; only the referenced aliases were ours.
  }
  try {
    await fs.rmdir(prefixDir)
  } catch {
    // Prefix directories are shared by many content hashes.
  }
  return { removed, failed }
}

async function removeAttachmentArtifacts(homeReal, deletedIds, refsBySession, warnings) {
  if (homeReal === null) return 0
  const deletedShas = new Map()
  for (const id of deletedIds) {
    const refs = refsBySession.get(id)
    if (refs) mergeRefs(deletedShas, refs)
  }
  if (deletedShas.size === 0) return 0

  const retainedShas = new Set()
  const retainedAliases = new Map()
  for (const [id, refs] of refsBySession) {
    if (deletedIds.has(id)) continue
    for (const [sha, names] of refs) {
      retainedShas.add(sha)
      if (names.size === 0) continue
      let retainedNames = retainedAliases.get(sha)
      if (!retainedNames) {
        retainedNames = new Set()
        retainedAliases.set(sha, retainedNames)
      }
      for (const name of names) retainedNames.add(name)
    }
  }

  let attachmentsRoot
  try {
    attachmentsRoot = await resolveOwnedDirectory(homeReal, ['attachments', 'v1'], { optional: false })
  } catch {
    warnings.push('附件目录布局异常，已跳过附件清理。')
    return 0
  }
  if (attachmentsRoot === null) return 0

  let objectsRoot = null
  let fileObjectsRoot = null
  let filesRoot = null
  try {
    objectsRoot = await resolveOwnedDirectory(attachmentsRoot, ['objects'], { optional: false })
  } catch {
    warnings.push('图片附件对象目录布局异常，已跳过图片对象清理。')
  }
  try {
    fileObjectsRoot = await resolveOwnedDirectory(attachmentsRoot, ['file-objects'], { optional: false })
  } catch {
    warnings.push('文件附件对象目录布局异常，已跳过文件对象清理。')
  }
  try {
    filesRoot = await resolveOwnedDirectory(attachmentsRoot, ['files'], { optional: false })
  } catch {
    warnings.push('文件附件别名目录布局异常，已跳过文件别名清理。')
  }

  let removed = 0
  for (const [sha, names] of deletedShas) {
    if (!SHA256_PATTERN.test(sha)) continue
    const prefix = sha.slice(0, 2)
    if (!retainedShas.has(sha)) {
      if (objectsRoot !== null) {
        try {
          if (await removeContainedFile(objectsRoot, path.join(objectsRoot, prefix, sha))) removed += 1
        } catch {
          warnings.push(`图片附件对象删除失败：${sha.slice(0, 8)}…`)
        }
      }
      if (fileObjectsRoot !== null) {
        try {
          if (await removeContainedFile(fileObjectsRoot, path.join(fileObjectsRoot, prefix, sha))) removed += 1
        } catch {
          warnings.push(`文件附件对象删除失败：${sha.slice(0, 8)}…`)
        }
      }
    }
    const retainedNames = retainedAliases.get(sha)
    const aliasesToDelete = new Set()
    for (const name of names) {
      if (!retainedNames || !retainedNames.has(name)) aliasesToDelete.add(name)
    }
    if (filesRoot !== null && aliasesToDelete.size > 0) {
      try {
        const aliasResult = await removeAliasFiles(filesRoot, sha, aliasesToDelete, warnings)
        removed += aliasResult.removed
      } catch {
        warnings.push(`文件附件别名清理失败：${sha.slice(0, 8)}…`)
      }
    }
  }
  return removed
}

async function removeRequestImageCache(homeReal, warnings) {
  if (homeReal === null) return
  let dir
  try {
    dir = await resolveOwnedDirectory(homeReal, ['cache', 'attachments', 'request-images'], { optional: false })
  } catch {
    warnings.push('图片派生缓存目录布局异常，已跳过清理。')
    return
  }
  if (dir === null) return
  try {
    await fs.rm(dir, { recursive: true, force: true })
  } catch {
    warnings.push('图片派生缓存清理失败，可能需要稍后重试。')
  }
}

async function deleteSessionDirectories(roots, id, recordedDirs) {
  if (roots.sessionsReal === null) return
  const scan = await scanSessionDirs(roots.sessionsReal, id)
  if (scan.unsafe.length > 0) throw new Error('unsupported-session-layout')
  const candidates = new Set([...recordedDirs, ...scan.dirs])
  for (const candidate of candidates) {
    const segments = relativeSegments(roots.sessionsReal, candidate)
    if (!segments || segments.length !== 2 || segments[1] !== id) {
      throw new Error('unsupported-session-layout')
    }
    const stat = await lstatOrNull(candidate)
    if (stat === null) continue
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('unsupported-session-layout')
    const real = await realpathOrNull(candidate)
    const realSegments = real ? relativeSegments(roots.sessionsReal, real) : null
    if (!real || !realSegments || realSegments.length !== 2 || realSegments[1] !== id) {
      throw new Error('unsupported-session-layout')
    }
    await fs.rm(real, { recursive: true, force: true })
  }
}

async function executePlan(plan, requestedIds) {
  const {
    ctx, roots, agents, workspaceRegistry, storageDomain, handleStore,
    snapshotsById, closures, artifactDirs, refsBySession, depths,
  } = plan
  const warnings = []
  const deletedIds = new Set()
  const failedById = new Map()
  const handledIds = new Set()
  const removed = { sessions: 0, subagents: 0, attachments: 0, workspaceRefs: 0, cacheRecords: 0 }

  const failUnit = (unit, code, message, suffix = '') => {
    const error = resultError(code, message) + (suffix ? ` ${suffix}` : '')
    for (const id of unit) {
      if (deletedIds.has(id) || failedById.has(id)) continue
      failedById.set(id, { error })
    }
  }

  for (const rootId of requestedIds) {
    if (!snapshotsById.has(rootId)) continue
    if (handledIds.has(rootId)) continue
    const unit = [...closures.get(rootId)].filter(id => !handledIds.has(id))
    for (const id of unit) handledIds.add(id)

    let archivedByUs = false
    let archiveRestoreAttempted = false
    let archiveRestoreFailure = ''
    const rollbackArchive = async () => {
      if (!archivedByUs || archiveRestoreAttempted) return archiveRestoreFailure
      archiveRestoreAttempted = true
      try {
        await workspaceRegistry.unarchiveSession(rootId)
        archivedByUs = false
        archiveRestoreFailure = ''
      } catch {
        archiveRestoreFailure = '归档状态恢复失败，该会话可能仍显示为已归档。'
        warnings.push(`会话 ${rootId} 的归档状态恢复失败，可能仍显示为已归档。`)
      }
      return archiveRestoreFailure
    }

    try {
      const { archived } = getWorkspaceSets(workspaceRegistry)
      if (!archived.has(rootId)) {
        await workspaceRegistry.archiveSession(rootId, { stopActivity: true })
        archivedByUs = true
      }
    } catch {
      logFailure(ctx?.logger, rootId, 'archive-failed')
      failUnit(unit, 'archive-failed', '无法停止该会话的活动，已跳过删除。')
      continue
    }

    try {
      const liveIds = unit
        .filter(id => agents.get(id))
        .sort((left, right) => (depths.get(right) ?? 0) - (depths.get(left) ?? 0))
      for (const id of liveIds) {
        const live = agents.get(id)
        if (!live) continue
        const captured = handleStore.get(id)
        if (!captured || captured.agent !== live || typeof captured.handle?.dispose !== 'function') {
          throw new Error('restart-required')
        }
        await captured.handle.dispose()
      }
    } catch (error) {
      const code = error?.message === 'restart-required' ? 'restart-required' : 'dispose-failed'
      logFailure(ctx?.logger, rootId, code)
      const restoreFailure = await rollbackArchive()
      failUnit(
        unit,
        code,
        code === 'restart-required'
          ? '该会话在插件加载前已打开，请重启 DSH 后再删除。'
          : '无法停止该会话的活动，已跳过删除。',
        restoreFailure,
      )
      continue
    }

    try {
      for (const id of unit) {
        const sets = getWorkspaceSets(workspaceRegistry)
        if (sets.pinned.has(id)) {
          await workspaceRegistry.unpinSession(id)
          removed.workspaceRefs += 1
        }
        if (getWorkspaceSets(workspaceRegistry).archived.has(id)) {
          await workspaceRegistry.unarchiveSession(id)
          removed.workspaceRefs += 1
          if (id === rootId) archivedByUs = false
        }
        for (const entity of workspaceRegistry.list()) {
          if (Array.isArray(entity?.sessionIds) && entity.sessionIds.includes(id)) {
            await entity.detachSession(id)
            removed.workspaceRefs += 1
          }
        }

        let cacheDeleted = false
        const table = storageDomain?.get?.('session_projcache')?.table?.('sessions')
        if (table && typeof table.delete === 'function') {
          const deleted = await table.delete(id)
          if (deleted) cacheDeleted = true
        }
        if (await removeProjectionCacheFile(roots.homeReal, id)) cacheDeleted = true
        if (cacheDeleted) removed.cacheRecords += 1
      }
    } catch (error) {
      logFailure(ctx?.logger, rootId, 'cleanup-failed')
      const restoreFailure = await rollbackArchive()
      failUnit(unit, 'cleanup-failed', '清理会话引用或缓存失败，已保留会话文件。', restoreFailure)
      continue
    }

    for (let index = 0; index < unit.length; index += 1) {
      const id = unit[index]
      try {
        await deleteSessionDirectories(roots, id, artifactDirs.get(id) ?? [])
      } catch {
        logFailure(ctx?.logger, id, 'file-delete-failed')
        const restoreFailure = await rollbackArchive()
        const suffix = restoreFailure ? ` ${restoreFailure}` : ''
        failedById.set(id, { error: resultError('file-delete-failed', '无法删除会话文件。') + suffix })
        for (const rest of unit.slice(index + 1)) {
          if (!deletedIds.has(rest) && !failedById.has(rest)) {
            failedById.set(rest, {
              error: resultError('not-attempted', '同一删除单元中前一个会话删除失败。') + suffix,
            })
          }
        }
        break
      }
      deletedIds.add(id)
      const snapshot = snapshotsById.get(id)
      if (originOfSnapshot(snapshot) === 'subagent') removed.subagents += 1
      else removed.sessions += 1
      const captured = handleStore.get(id)
      if (captured) handleStore.delete(id)
    }
  }

  if (deletedIds.size > 0) {
    removed.attachments = await removeAttachmentArtifacts(
      roots.homeReal, deletedIds, refsBySession, warnings,
    )
    await removeRequestImageCache(roots.homeReal, warnings)
  }

  const emit = typeof ctx?.emit === 'function' ? ctx.emit.bind(ctx) : null
  for (const id of deletedIds) {
    if (!emit) {
      warnings.push(`无法通知在线客户端刷新：${id}`)
      continue
    }
    try {
      emit('api-session/removed', id)
    } catch {
      warnings.push(`通知在线客户端刷新失败：${id}`)
    }
  }

  const results = []
  for (const id of requestedIds) {
    const snapshot = snapshotsById.get(id)
    const title = titleOfSnapshot(snapshot)
    if (deletedIds.has(id)) {
      results.push({ id, status: 'deleted', ...(title === undefined ? {} : { title }) })
    } else if (failedById.has(id)) {
      results.push({
        id,
        status: 'failed',
        ...(title === undefined ? {} : { title }),
        error: failedById.get(id).error,
      })
    } else {
      results.push({ id, status: 'skipped' })
    }
  }

  return {
    statusCode: 200,
    body: {
      ok: results.every(result => result.status !== 'failed'),
      results,
      removed,
      warnings,
    },
  }
}

/**
 * Create the Host deletion engine. `run(request)` resolves to `{statusCode, body}`.
 */
export function createHistoryDeleter(options = {}) {
  let queue = Promise.resolve()

  async function runOnce(request) {
    let validated
    try {
      validated = validateDeleteRequest(request)
    } catch (error) {
      if (error instanceof DeleteHttpError) {
        return { statusCode: error.statusCode, body: { ok: false, error: error.toJSON() } }
      }
      return {
        statusCode: 500,
        body: { ok: false, error: { code: 'internal-error', message: '删除请求处理失败。' } },
      }
    }

    let plan
    try {
      plan = await preflight(options, validated.sessionIds, validated.currentSessionId)
    } catch (error) {
      if (error instanceof DeleteHttpError) {
        return { statusCode: error.statusCode, body: { ok: false, error: error.toJSON() } }
      }
      return {
        statusCode: 409,
        body: {
          ok: false,
          error: { code: 'precondition-failed', message: '删除前检查失败，未删除任何数据。' },
        },
      }
    }

    try {
      return await executePlan(plan, validated.sessionIds)
    } catch {
      return {
        statusCode: 500,
        body: { ok: false, error: { code: 'internal-error', message: '删除过程中发生内部错误。' } },
      }
    }
  }

  function run(request) {
    const result = queue.then(() => runOnce(request))
    queue = result.then(() => undefined, () => undefined)
    return result
  }

  return { run, delete: run, deleteHistory: run }
}

export function createDeleteRouteHandler(arg, routeOptions = {}) {
  const options = arg && typeof arg === 'object' ? arg : {}
  const deleter = typeof arg === 'function' ? { run: arg } : (options.deleter ?? arg)
  const version = routeOptions.version ?? options.version ?? PLUGIN_VERSION
  const maxBodyBytes = routeOptions.maxBodyBytes ?? options.maxBodyBytes ?? MAX_BODY_BYTES
  const prefix = routeOptions.prefix ?? options.prefix ?? '/plugins/dsh-delete-history'
  const header = (headers, name) => {
    if (!headers) return undefined
    if (typeof headers.get === 'function') return headers.get(name) ?? undefined
    if (headers[name] !== undefined) return headers[name]
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === name) return headers[key]
    }
    return undefined
  }

  return async function deleteHistoryRouteHandler(req, res) {
    const sendJson = (statusCode, payload, extraHeaders = {}) => {
      if (res.headersSent) return
      res.statusCode = statusCode
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      for (const [name, value] of Object.entries(extraHeaders)) res.setHeader(name, value)
      res.end(JSON.stringify(payload))
    }
    const fail = (statusCode, code, message, extraHeaders = {}) => {
      sendJson(statusCode, { ok: false, error: { code, message } }, extraHeaders)
    }

    const remoteAddress = req?.socket?.remoteAddress
    if (typeof remoteAddress !== 'string' || !LOOPBACK_ADDRESSES.has(remoteAddress)) {
      fail(403, 'forbidden', '仅允许本机请求。')
      return
    }

    let pathname
    try {
      pathname = new URL(typeof req.url === 'string' ? req.url : '', 'http://localhost').pathname
    } catch {
      fail(400, 'bad-request', '请求地址无效。')
      return
    }

    if (pathname === `${prefix}/health`) {
      if (req.method !== 'GET') {
        fail(405, 'method-not-allowed', '该接口仅支持 GET。', { Allow: 'GET' })
        return
      }
      sendJson(200, { ok: true, name: PLUGIN_NAME, version })
      return
    }

    if (pathname !== `${prefix}/delete`) {
      fail(404, 'not-found', '未找到接口。')
      return
    }

    if (req.method !== 'POST') {
      fail(405, 'method-not-allowed', '该接口仅支持 POST。', { Allow: 'POST' })
      return
    }

    const customHeader = header(req.headers, 'x-dsh-delete-history')
    if (customHeader !== '1') {
      fail(403, 'forbidden', '缺少或无效的自定义请求头。')
      return
    }
    const rawContentType = header(req.headers, 'content-type')
    const contentType = typeof rawContentType === 'string' ? rawContentType.split(';', 1)[0].trim().toLowerCase() : ''
    if (contentType !== 'application/json') {
      fail(403, 'forbidden', '仅接受 application/json 请求。')
      return
    }
    const declaredLength = Number(header(req.headers, 'content-length'))
    if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
      fail(400, 'bad-request', '请求体过大。')
      return
    }

    let text = ''
    try {
      const chunks = []
      let total = 0
      for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        total += buffer.length
        if (total > maxBodyBytes) {
          fail(400, 'bad-request', '请求体过大。')
          return
        }
        chunks.push(buffer)
      }
      text = Buffer.concat(chunks).toString('utf8')
    } catch {
      fail(400, 'bad-request', '无法读取请求体。')
      return
    }

    let payload
    try {
      payload = JSON.parse(text)
    } catch {
      fail(400, 'bad-request', '请求体不是有效的 JSON。')
      return
    }

    let outcome
    try {
      outcome = typeof deleter?.run === 'function' ? await deleter.run(payload) : undefined
    } catch {
      fail(500, 'internal-error', '删除请求处理失败。')
      return
    }
    if (!outcome || !Number.isInteger(outcome.statusCode) || !outcome.body) {
      fail(500, 'internal-error', '删除请求处理失败。')
      return
    }
    sendJson(outcome.statusCode, outcome.body)
  }
}

export { DeleteHttpError, extractAttachmentRefs, scanSessionRefs, scanSessionDirs, prepareRoots }
