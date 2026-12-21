import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

export const PROJECT = '--test-project--'

export function imageEvent(sha, extra = {}) {
  return {
    type: 'user/message',
    payload: {
      attachment: {
        attachmentId: `sha256:${sha}`,
        mediaType: 'image/png',
        bytes: 3,
        width: 1,
        height: 1,
        ...extra,
      },
    },
  }
}

export function fileEvent(sha, name) {
  return {
    type: 'user/message',
    payload: {
      attachment: {
        attachmentId: `sha256:${sha}`,
        name,
        bytes: 3,
      },
    },
  }
}

export function shaFor(label) {
  return Buffer.from(`fixture:${label}`).toString('hex').padEnd(64, '0').slice(0, 64)
}

export class FakePersistence {
  constructor() {
    this.snapshots = []
    this.events = new Map()
    this.opened = []
    this.closed = []
    this.listCalls = 0
  }

  add(snapshot, events) {
    this.snapshots.push(snapshot)
    this.events.set(snapshot.header.id, events.map((event, seq) => ({ seq, ...event })))
  }

  removeSnapshot(id) {
    this.snapshots = this.snapshots.filter(snapshot => snapshot.header.id !== id)
    this.events.delete(id)
  }

  activeSnapshots() {
    return this.snapshots.filter(snapshot => snapshot.location === undefined || existsSync(snapshot.location.path))
  }

  async list() {
    this.listCalls += 1
    return this.activeSnapshots().map(snapshot => ({ ...snapshot, header: { ...snapshot.header } }))
  }

  async stat(id) {
    return this.activeSnapshots().find(snapshot => snapshot.header.id === id)
  }

  async open(id, access) {
    const persistence = this
    const snapshot = this.activeSnapshots().find(candidate => candidate.header.id === id)
    if (!snapshot) throw Object.assign(new Error(`missing session ${id}`), { code: 'SESSION_NOT_FOUND' })
    this.opened.push({ id, access })
    let closed = false
    const events = this.events.get(id) ?? []
    return {
      id,
      header: snapshot.header,
      access,
      async read(offset = 0, length = Number.MAX_SAFE_INTEGER) {
        if (closed) throw new Error('handle closed')
        return {
          eventState: 'owned',
          events: events.filter(event => event.seq >= offset).slice(0, length),
        }
      },
      async close() {
        if (closed) return
        closed = true
        persistence.closed.push(id)
      },
    }
  }
}

export class FakeWorkspaceRegistry {
  constructor(knownIds = () => []) {
    this.archived = new Set()
    this.pinned = new Set()
    this.entities = new Map()
    this.calls = []
    this.knownIds = knownIds
  }

  get archivedSessionIds() {
    return [...this.archived]
  }

  get pinnedSessionIds() {
    return [...this.pinned]
  }

  attach(sessionId, workspaceId = 'workspace-1') {
    let entity = this.entities.get(workspaceId)
    if (!entity) {
      entity = { id: workspaceId, sessionIds: [] }
      this.entities.set(workspaceId, entity)
    }
    if (!entity.sessionIds.includes(sessionId)) entity.sessionIds.unshift(sessionId)
  }

  list() {
    return [...this.entities.values()].map(entity => ({
      id: entity.id,
      sessionIds: [...entity.sessionIds],
      detachSession: async (sessionId) => {
        this.calls.push(['detach', entity.id, sessionId])
        const index = entity.sessionIds.indexOf(sessionId)
        if (index >= 0) entity.sessionIds.splice(index, 1)
      },
    }))
  }

  async archiveSession(sessionId, options = {}) {
    this.calls.push(['archive', sessionId, { ...options }])
    if (!this.knownIds().includes(sessionId)) throw new Error('unknown session')
    if (this.archived.has(sessionId)) return
    this.archived.add(sessionId)
    this.pinned.delete(sessionId)
  }

  async unarchiveSession(sessionId) {
    this.calls.push(['unarchive', sessionId])
    this.archived.delete(sessionId)
  }

  async unpinSession(sessionId) {
    this.calls.push(['unpin', sessionId])
    this.pinned.delete(sessionId)
  }
}

export class FakeAgents {
  constructor() {
    this.live = new Map()
    this.calls = []
  }

  get(id) {
    return this.live.get(id)
  }

  list() {
    return [...this.live.values()]
  }

  addLive(id) {
    const agent = { id, session: { id } }
    this.live.set(id, agent)
    this.calls.push(['addLive', id])
    return agent
  }

  removeLive(id) {
    this.live.delete(id)
  }
}

export class FakeStorageDomain {
  constructor() {
    this.deleted = []
  }

  get(name) {
    if (name !== 'session_projcache') return undefined
    return {
      table: (tableName) => {
        if (tableName !== 'sessions') return undefined
        return {
          delete: async (id) => {
            this.deleted.push(id)
            return true
          },
        }
      },
    }
  }
}

export async function createFixture(t) {
  const home = await mkdtemp(path.join(tmpdir(), 'dsh-delete-history-'))
  t.after(async () => {
    await rm(home, { recursive: true, force: true })
  })

  const sessionsRoot = path.join(home, 'sessions')
  const projCacheRoot = path.join(home, 'storages', 'session_projcache', 'sessions')
  const attachmentsRoot = path.join(home, 'attachments', 'v1')
  const requestCacheRoot = path.join(home, 'cache', 'attachments', 'request-images')
  await mkdir(sessionsRoot, { recursive: true })
  await mkdir(projCacheRoot, { recursive: true })

  const persistence = new FakePersistence()
  const workspaces = new FakeWorkspaceRegistry(
    () => persistence.activeSnapshots().map(snapshot => snapshot.header.id),
  )
  const agents = new FakeAgents()
  const storageDomain = new FakeStorageDomain()
  const emitted = []
  const warnings = []
  const handles = new Map()
  const records = new Map()

  const ctx = {
    agents,
    sessionPersistence: persistence,
    workspaceRegistry: workspaces,
    storageDomain,
    emit(event, id) {
      emitted.push({ event, id })
    },
    logger: {
      warn(...args) {
        warnings.push(args.join(' '))
      },
    },
  }

  async function addSession(id, options = {}) {
    const {
      title,
      cwd = 'C:\\work\\demo',
      origin,
      parentSession,
      isSeeded = false,
      blank = false,
      running = false,
      events = [],
      project = PROJECT,
      archived = false,
      pinned = false,
      workspaceId = 'workspace-1',
      live = false,
      handle = true,
      withCache = true,
      createDir = true,
      location,
    } = options

    const dir = path.join(sessionsRoot, project, id)
    const logPath = path.join(dir, 'session.v4.jsonl.zstd')
    if (createDir) {
      await mkdir(dir, { recursive: true })
      await writeFile(logPath, `fixture:${id}`)
    }
    const header = {
      id,
      isSeeded,
      ...(title === undefined ? {} : { title }),
      ...(cwd === undefined ? {} : { cwd }),
      ...(origin === undefined ? {} : { origin }),
      ...(parentSession === undefined ? {} : { parentSession }),
    }
    const snapshot = {
      header,
      revision: `rev-${id}`,
      ...(location === null ? {} : { location: location ?? { kind: 'jsonl', path: logPath } }),
    }
    persistence.add(snapshot, events)

    if (withCache) await writeFile(path.join(projCacheRoot, `${id}.json`), `{"id":"${id}"}`)
    if (archived) workspaces.archived.add(id)
    if (pinned) workspaces.pinned.add(id)
    if (workspaceId !== null) workspaces.attach(id, workspaceId)

    let agent = null
    if (live) {
      agent = agents.addLive(id)
      if (handle) {
        handles.set(id, {
          agent,
          handle: {
            dispose: async () => {
              agents.calls.push(['dispose', id])
              if (options.disposeError) throw options.disposeError
              agents.removeLive(id)
            },
          },
        })
      }
    }

    const record = {
      id, dir, logPath, snapshot, events, blank, running, agent,
    }
    records.set(id, record)
    return record
  }

  async function writeImageObject(sha) {
    const dir = path.join(attachmentsRoot, 'objects', sha.slice(0, 2))
    await mkdir(dir, { recursive: true })
    const file = path.join(dir, sha)
    await writeFile(file, Buffer.from(`image:${sha}`))
    return file
  }

  async function writeFileObject(sha, name) {
    const objectDir = path.join(attachmentsRoot, 'file-objects', sha.slice(0, 2))
    await mkdir(objectDir, { recursive: true })
    const objectPath = path.join(objectDir, sha)
    await writeFile(objectPath, Buffer.from(`file:${sha}`))
    const aliasPath = await writeFileAlias(sha, name)
    return { objectPath, aliasPath, aliasDir: path.dirname(aliasPath) }
  }

  async function writeFileAlias(sha, name) {
    const aliasDir = path.join(attachmentsRoot, 'files', sha.slice(0, 2), sha)
    await mkdir(aliasDir, { recursive: true })
    const aliasPath = path.join(aliasDir, name)
    await writeFile(aliasPath, Buffer.from(`file:${sha}`))
    return aliasPath
  }

  async function writeRequestImageCache() {
    const dir = path.join(requestCacheRoot, 'ab')
    await mkdir(dir, { recursive: true })
    const file = path.join(dir, 'cached-image')
    await writeFile(file, 'derived')
    return file
  }

  const deleter = (await import('../lib/core.js')).createHistoryDeleter({
    ctx,
    dshHome: home,
    agentHandles: handles,
  })

  return {
    home,
    sessionsRoot,
    projCacheRoot,
    attachmentsRoot,
    requestCacheRoot,
    persistence,
    workspaces,
    agents,
    storageDomain,
    emitted,
    warnings,
    handles,
    records,
    ctx,
    deleter,
    addSession,
    writeImageObject,
    writeFileObject,
    writeFileAlias,
    writeRequestImageCache,
    paths: {
      imageObject: sha => path.join(attachmentsRoot, 'objects', sha.slice(0, 2), sha),
      fileObject: sha => path.join(attachmentsRoot, 'file-objects', sha.slice(0, 2), sha),
      fileAlias: (sha, name) => path.join(attachmentsRoot, 'files', sha.slice(0, 2), sha, name),
      fileAliasDir: sha => path.join(attachmentsRoot, 'files', sha.slice(0, 2), sha),
      projCache: id => path.join(projCacheRoot, `${id}.json`),
      sessionDir: (id, project = PROJECT) => path.join(sessionsRoot, project, id),
    },
  }
}

export async function fileExists(target) {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}
