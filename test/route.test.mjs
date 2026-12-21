import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'

import {
  CONFIRM_PHRASE,
  MAX_BODY_BYTES,
  createDeleteRouteHandler,
  validateDeleteRequest,
} from '../lib/core.js'
import { createFixture, fileExists } from './helpers.mjs'

const ENDPOINT = '/plugins/dsh-delete-history/delete'
const HEALTH = '/plugins/dsh-delete-history/health'

function makeReq(options = {}) {
  const {
    method = 'POST',
    url = ENDPOINT,
    remoteAddress = '127.0.0.1',
    headers = {},
    body,
  } = options
  const stream = Readable.from(body === undefined ? [] : [Buffer.isBuffer(body) ? body : Buffer.from(body)])
  return Object.assign(stream, {
    method,
    url,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'x-dsh-delete-history': '1',
      ...headers,
    },
    socket: { remoteAddress },
  })
}

function makeRes() {
  return {
    statusCode: 200,
    headersSent: false,
    headers: {},
    body: '',
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value
    },
    end(chunk) {
      if (chunk !== undefined) this.body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      this.headersSent = true
    },
  }
}

async function invoke(handler, options = {}) {
  const req = makeReq(options)
  const res = makeRes()
  await handler(req, res)
  assert.equal(res.headersSent, true)
  assert.equal(res.headers['cache-control'], 'no-store')
  let json
  try {
    json = JSON.parse(res.body)
  } catch {
    json = undefined
  }
  return { statusCode: res.statusCode, headers: res.headers, body: res.body, json }
}

function validPayload(extra = {}) {
  return {
    sessionIds: ['session-a'],
    currentSessionId: null,
    confirmText: CONFIRM_PHRASE,
    ...extra,
  }
}

function validatedFakeDeleter(calls) {
  return {
    async run(payload) {
      try {
        const validated = validateDeleteRequest(payload)
        calls.push(validated)
        return {
          statusCode: 200,
          body: {
            ok: true,
            results: validated.sessionIds.map(id => ({ id, status: 'skipped' })),
            removed: { sessions: 0, subagents: 0, attachments: 0, workspaceRefs: 0, cacheRecords: 0 },
            warnings: [],
          },
        }
      } catch (error) {
        return {
          statusCode: error.statusCode,
          body: { ok: false, error: error.toJSON() },
        }
      }
    },
  }
}

test('GET health reports plugin identity with no-store headers and rejects other methods', async () => {
  const calls = []
  const handler = createDeleteRouteHandler({ deleter: validatedFakeDeleter(calls) })
  const health = await invoke(handler, { method: 'GET', url: HEALTH })
  assert.equal(health.statusCode, 200)
  assert.deepEqual(health.json, { ok: true, name: 'dsh-delete-history', version: '1.0.0' })
  assert.match(health.headers['content-type'], /^application\/json/)
  assert.equal(health.headers['cache-control'], 'no-store')
  assert.equal(health.headers['x-content-type-options'], 'nosniff')

  const post = await invoke(handler, { method: 'POST', url: HEALTH, body: '{}' })
  assert.equal(post.statusCode, 405)
  assert.equal(post.headers.allow, 'GET')
  assert.equal(post.json.error.code, 'method-not-allowed')
  assert.equal(calls.length, 0)
})

test('delete route rejects non-POST methods and never deletes on GET', async () => {
  const calls = []
  const handler = createDeleteRouteHandler({ deleter: validatedFakeDeleter(calls) })
  for (const method of ['GET', 'PUT', 'PATCH', 'DELETE', 'HEAD']) {
    const response = await invoke(handler, { method, url: ENDPOINT, body: JSON.stringify(validPayload()) })
    assert.equal(response.statusCode, 405, method)
    assert.equal(response.headers.allow, 'POST')
    assert.equal(response.json.error.code, 'method-not-allowed')
  }
  assert.equal(calls.length, 0)
})

test('unknown paths return 404 JSON with no-store', async () => {
  const handler = createDeleteRouteHandler({ deleter: validatedFakeDeleter([]) })
  const response = await invoke(handler, { method: 'GET', url: '/plugins/dsh-delete-history/unknown' })
  assert.equal(response.statusCode, 404)
  assert.equal(response.json.error.code, 'not-found')
  assert.equal(response.headers['cache-control'], 'no-store')
})

test('loopback gate allows exact loopback sockets and rejects remote or missing sockets with 403', async () => {
  const calls = []
  const handler = createDeleteRouteHandler({ deleter: validatedFakeDeleter(calls) })
  const body = JSON.stringify(validPayload())
  for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
    const response = await invoke(handler, { remoteAddress: address, body })
    assert.equal(response.statusCode, 200, address)
    assert.equal(response.json.ok, true)
  }
  assert.equal(calls.length, 3)

  for (const address of ['192.168.1.20', '::ffff:192.168.1.20', '10.0.0.1', 'localhost', null]) {
    const response = await invoke(handler, { remoteAddress: address, body })
    assert.equal(response.statusCode, 403, String(address))
    assert.equal(response.json.error.code, 'forbidden')
  }
  assert.equal(calls.length, 3)
})

test('custom header and JSON content type are both required', async () => {
  const calls = []
  const handler = createDeleteRouteHandler({ deleter: validatedFakeDeleter(calls) })
  const body = JSON.stringify(validPayload())

  const missingHeader = await invoke(handler, {
    headers: { 'x-dsh-delete-history': undefined },
    body,
  })
  assert.equal(missingHeader.statusCode, 403)
  assert.equal(missingHeader.json.error.code, 'forbidden')

  const wrongHeader = await invoke(handler, {
    headers: { 'x-dsh-delete-history': 'true' },
    body,
  })
  assert.equal(wrongHeader.statusCode, 403)

  for (const contentType of ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain', '', undefined]) {
    const response = await invoke(handler, {
      headers: { 'content-type': contentType },
      body,
    })
    assert.equal(response.statusCode, 403, String(contentType))
    assert.equal(response.json.error.code, 'forbidden')
  }
  assert.equal(calls.length, 0)

  const accepted = await invoke(handler, {
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body,
  })
  assert.equal(accepted.statusCode, 200)
  assert.equal(calls.length, 1)
})

test('invalid JSON and oversize bodies are rejected before the deleter runs', async () => {
  const calls = []
  const handler = createDeleteRouteHandler({ deleter: validatedFakeDeleter(calls) })

  const invalid = await invoke(handler, { body: '{not-json' })
  assert.equal(invalid.statusCode, 400)
  assert.equal(invalid.json.error.code, 'bad-request')

  const declaredTooLarge = await invoke(handler, {
    headers: { 'content-length': String(MAX_BODY_BYTES + 1) },
    body: JSON.stringify(validPayload()),
  })
  assert.equal(declaredTooLarge.statusCode, 400)
  assert.equal(declaredTooLarge.json.error.code, 'bad-request')

  const tooLarge = await invoke(handler, { body: ' '.repeat(MAX_BODY_BYTES + 1) })
  assert.equal(tooLarge.statusCode, 400)
  assert.equal(tooLarge.json.error.code, 'bad-request')

  const exactJson = JSON.stringify(validPayload({ sessionIds: ['session-boundary'] }))
  const exactBody = exactJson + ' '.repeat(MAX_BODY_BYTES - Buffer.byteLength(exactJson))
  assert.equal(Buffer.byteLength(exactBody), MAX_BODY_BYTES)
  const exact = await invoke(handler, { body: exactBody })
  assert.equal(exact.statusCode, 200)
  assert.deepEqual(calls, [{ sessionIds: ['session-boundary'], currentSessionId: null }])
  assert.equal(calls.length, 1)
})

test('request validation enforces confirmation phrase, id syntax, deduplication, and 200-id cap', async () => {
  const calls = []
  const handler = createDeleteRouteHandler({ deleter: validatedFakeDeleter(calls) })

  const missingPhrase = await invoke(handler, {
    body: JSON.stringify(validPayload({ confirmText: '' })),
  })
  assert.equal(missingPhrase.statusCode, 400)
  assert.equal(missingPhrase.json.error.code, 'confirmation-required')

  const wrongPhrase = await invoke(handler, {
    body: JSON.stringify(validPayload({ confirmText: '确认删除' })),
  })
  assert.equal(wrongPhrase.statusCode, 400)
  assert.equal(wrongPhrase.json.error.code, 'confirmation-required')

  for (const id of ['../evil', 'a/b', 'a\\b', '..', '', 'bad id', 'x'.repeat(129)]) {
    const response = await invoke(handler, {
      body: JSON.stringify(validPayload({ sessionIds: [id] })),
    })
    assert.equal(response.statusCode, 400, JSON.stringify(id))
    assert.equal(response.json.error.code, 'bad-request')
  }

  const tooMany = Array.from({ length: 201 }, (_, index) => `session-${index}`)
  const tooManyResponse = await invoke(handler, {
    body: JSON.stringify(validPayload({ sessionIds: tooMany })),
  })
  assert.equal(tooManyResponse.statusCode, 400)
  assert.equal(tooManyResponse.json.error.code, 'too-many')

  const empty = await invoke(handler, {
    body: JSON.stringify(validPayload({ sessionIds: [] })),
  })
  assert.equal(empty.statusCode, 400)
  assert.equal(empty.json.error.code, 'bad-request')

  const invalidCurrent = await invoke(handler, {
    body: JSON.stringify(validPayload({ currentSessionId: '../current' })),
  })
  assert.equal(invalidCurrent.statusCode, 400)
  assert.equal(invalidCurrent.json.error.code, 'bad-request')

  const duplicates = await invoke(handler, {
    body: JSON.stringify(validPayload({ sessionIds: ['session-a', 'session-a', 'session-b'] })),
  })
  assert.equal(duplicates.statusCode, 200)
  assert.deepEqual(duplicates.json.results.map(result => result.id), ['session-a', 'session-b'])
  assert.deepEqual(calls, [{ sessionIds: ['session-a', 'session-b'], currentSessionId: null }])
})

test('409 and 200 partial-failure bodies are forwarded unchanged with no-store', async () => {
  const conflictBody = {
    ok: false,
    error: {
      code: 'restart-required',
      message: '该会话在插件加载前已打开，请重启 DSH 后再删除。',
      ids: ['session-x'],
    },
  }
  const partialBody = {
    ok: false,
    results: [
      { id: 'session-a', status: 'deleted', title: 'A' },
      { id: 'session-b', status: 'failed', title: 'B', error: 'archive-failed: 无法停止该会话的活动，已跳过删除。' },
    ],
    removed: { sessions: 1, subagents: 0, attachments: 0, workspaceRefs: 0, cacheRecords: 0 },
    warnings: ['附件清理提示'],
  }
  const responses = [
    { statusCode: 409, body: conflictBody },
    { statusCode: 200, body: partialBody },
  ]
  const handler = createDeleteRouteHandler({
    async run() {
      return responses.shift()
    },
  })
  const body = JSON.stringify(validPayload())

  const conflict = await invoke(handler, { body })
  assert.equal(conflict.statusCode, 409)
  assert.deepEqual(conflict.json, conflictBody)

  const partial = await invoke(handler, { body })
  assert.equal(partial.statusCode, 200)
  assert.deepEqual(partial.json, partialBody)
})

test('a throwing deleter becomes a sanitized 500 JSON response', async () => {
  const handler = createDeleteRouteHandler({
    async run() {
      throw new Error('secret conversation text must not leak')
    },
  })
  const response = await invoke(handler, { body: JSON.stringify(validPayload()) })
  assert.equal(response.statusCode, 500)
  assert.equal(response.json.error.code, 'internal-error')
  assert.equal(response.body.includes('secret conversation text'), false)
})

test('route handler and deletion engine integrate end-to-end over the documented JSON contract', async (t) => {
  const fixture = await createFixture(t)
  await fixture.addSession('session-route-integration', { title: '路由集成' })
  const handler = createDeleteRouteHandler({ deleter: fixture.deleter })
  const response = await invoke(handler, {
    body: JSON.stringify(validPayload({ sessionIds: ['session-route-integration'] })),
  })
  assert.equal(response.statusCode, 200)
  assert.equal(response.json.ok, true)
  assert.deepEqual(response.json.results, [
    { id: 'session-route-integration', status: 'deleted', title: '路由集成' },
  ])
  assert.equal(response.json.removed.sessions, 1)
  assert.equal(await fileExists(fixture.paths.sessionDir('session-route-integration')), false)
  assert.deepEqual(fixture.emitted, [
    { event: 'api-session/removed', id: 'session-route-integration' },
  ])
})
