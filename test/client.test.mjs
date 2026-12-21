import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const clientPath = path.join(root, 'lib', 'client.js')

async function loadClientModule() {
  const source = await readFile(clientPath, 'utf8')
  let definition
  const React = {
    Fragment: Symbol('react.fragment'),
    createElement(type, props, ...children) {
      return { type, props: props || {}, children }
    },
    useSyncExternalStore(_subscribe, getSnapshot) {
      return getSnapshot()
    },
    useState() {},
    useEffect() {},
    useRef() {},
    useCallback(fn) { return fn },
  }
  const primitives = {
    Modal: function Modal() {},
    Button: function Button() {},
  }
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(input) {
          definition = input
        },
      },
    },
    document: {
      activeElement: null,
      addEventListener() {},
      removeEventListener() {},
    },
    console,
  }
  vm.runInNewContext(source, sandbox, { filename: clientPath })
  assert.ok(definition)
  assert.equal(definition.id, 'dsh-delete-history')
  assert.equal(typeof definition.factory, 'function')
  const required = []
  const exports = definition.factory((name) => {
    required.push(name)
    if (name === 'react') return React
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`unexpected require: ${name}`)
  })
  return { source, definition, exports, required, primitives }
}

test('client bundle is a valid ModuleLoader module exporting name, inject, and apply', async () => {
  const { source, exports, required } = await loadClientModule()
  assert.match(source, /window\.__ModuleLoader__\.load\(\s*\{\s*id:\s*'dsh-delete-history'/)
  assert.deepEqual(required, ['react', '@deepseek-ai/dsh-client-ui-primitives'])
  assert.equal(exports.name, 'dsh-delete-history')
  assert.deepEqual(Array.from(exports.inject), ['slots', 'contextMenus', 'sessions'])
  assert.equal(typeof exports.apply, 'function')
  assert.equal(/\bimport\s/.test(source), false)
  assert.equal(source.includes("const primitives = require('@deepseek-ai/dsh-client-ui-primitives')"), true)
  assert.equal(source.includes('const Modal = primitives.Modal'), true)
  assert.equal(source.includes('.dsh'), false)
})

test('client registers the dangerous session context menu, settings section, and overlay', async () => {
  const { exports, primitives } = await loadClientModule()
  const registrations = []
  const disposers = []
  let notifyCalls = 0

  const ctx = {
    effect(callback, label) {
      const dispose = callback()
      registrations.push({ kind: 'effect', label, dispose })
      return dispose
    },
    contextMenus: {
      register(contribution) {
        registrations.push({ kind: 'menu', contribution })
        return () => {}
      },
      notify() {
        notifyCalls += 1
        return true
      },
    },
    slots: {
      inject(key, callback) {
        registrations.push({ kind: 'inject', key })
        const dispose = callback()
        disposers.push(dispose)
        return dispose
      },
      register(options, component) {
        registrations.push({ kind: 'slot', options, component })
        return () => {}
      },
    },
  }

  exports.apply(ctx)

  const menu = registrations.find(entry => entry.kind === 'menu')
  assert.ok(menu)
  assert.equal(menu.contribution.id, 'dsh-delete-history.delete-session')
  assert.equal(menu.contribution.target, 'session')
  assert.equal(menu.contribution.order, 700)

  const actions = menu.contribution.resolve({ sessionId: 'session-a', displayTitle: '测试会话' })
  assert.equal(actions.length, 1)
  assert.equal(actions[0].id, 'delete-history')
  assert.equal(actions[0].label, '彻底删除历史对话')
  assert.equal(actions[0].danger, true)
  assert.equal(actions[0].separatorBefore, true)
  assert.equal(typeof actions[0].run, 'function')
  assert.doesNotThrow(() => actions[0].run())
  assert.equal(menu.contribution.resolve(undefined).length, 0)
  assert.equal(menu.contribution.resolve({ sessionId: '../bad', displayTitle: 'bad' }).length, 0)

  const settings = registrations.find(entry => entry.kind === 'slot' && entry.options.name === 'settings.section')
  assert.ok(settings)
  assert.equal(settings.options.id, 'delete-history')
  assert.equal(settings.options.order, 300)
  assert.equal(settings.options.label(), '历史对话管理')
  assert.equal(typeof settings.component, 'function')

  const overlay = registrations.find(entry => entry.kind === 'slot' && entry.options.name === 'shell.overlay')
  assert.ok(overlay)
  assert.equal(overlay.options.id, 'history-delete-confirm')
  assert.equal(typeof overlay.component, 'function')

  const rendered = overlay.component()
  assert.equal(rendered.type, primitives.Modal)
  assert.equal(rendered.props.open, true)
  assert.equal(rendered.props.title, '彻底删除历史对话？')
  assert.equal(rendered.props.closeLabel, '关闭')
  assert.equal(typeof rendered.props.onClose, 'function')
  assert.ok(rendered.props.footer)
  const dialogContent = rendered.children.find(child => child && child.props
    && child.props['data-dsh-delete-history-dialog'] === 'true')
  assert.ok(dialogContent)
  assert.equal(dialogContent.props.style.flexDirection, 'column')
  const confirmButton = rendered.props.footer.children.find(child => child && Array.isArray(child.children)
    && child.children[0] === '永久删除')
  assert.ok(confirmButton)
  assert.equal(confirmButton.props.disabled, false)

  rendered.props.onClose()
  const closed = overlay.component()
  assert.equal(closed.type, primitives.Modal)
  assert.equal(closed.props.open, false)

  assert.deepEqual(
    registrations.filter(entry => entry.kind === 'inject').map(entry => entry.key),
    ['settings.section', 'shell.overlay'],
  )
  assert.equal(notifyCalls, 0)
})

test('client source contains the required destructive UX copy, request contract, and batching limits', async () => {
  const { source } = await loadClientModule()
  const requiredCopy = [
    '彻底删除历史对话',
    '历史对话管理',
    '彻底删除历史对话？',
    '永久删除',
    '彻底删除所选（',
    '此操作不可恢复，不进入回收站，也不会先备份',
    '正在停止并删除…',
    '请输入“彻底删除”',
    '已彻底删除',
    '当前会话',
    '运行中',
    '已归档',
    '已置顶',
    '没有可删除的历史对话',
    '请先切换到其他对话',
    '删除所选（',
    '全选',
    '清空',
    'role: \'alert\'',
    'role: \'status\'',
  ]
  for (const text of requiredCopy) {
    assert.equal(source.includes(text), true, `missing copy: ${text}`)
  }
  assert.equal(source.includes("const CONFIRM_PHRASE = '彻底删除'"), true)
  assert.equal(source.includes('const BATCH_SIZE = 50'), true)
  assert.equal(source.includes('const MAX_RENDERED = 500'), true)
  assert.equal(source.includes("const DELETE_ENDPOINT = '/plugins/dsh-delete-history/delete'"), true)
  assert.equal(source.includes("'X-DSH-Delete-History': '1'"), true)
  assert.equal(source.includes("'Content-Type': 'application/json'"), true)
  assert.equal(source.includes('method: \'POST\''), true)
  assert.equal(source.includes('credentials: \'same-origin\''), true)
  assert.equal(source.includes('confirmText: CONFIRM_PHRASE'), true)
  assert.equal(source.includes("mode === 'batch'"), true)
  assert.equal(source.includes('state.confirmText === CONFIRM_PHRASE'), true)
  assert.equal(source.includes('disabled: confirmDisabled'), true)
  assert.equal(source.includes('failed.map'), true)
  assert.equal(source.includes('result.error'), true)
  assert.equal(source.includes('ctx.contextMenus.notify(`已彻底删除 ${deleted} 个会话`, true)'), true)
  assert.equal(source.includes('row.origin !== \'subagent\''), true)
  assert.equal(source.includes('row.retainedBy?.mainView'), true)
  assert.equal(source.includes('return h(Modal, {'), true)
  assert.equal(source.includes("title: '彻底删除历史对话？'"), true)
  assert.equal(source.includes("closeLabel: '关闭'"), true)
  assert.equal(source.includes("'data-dsh-delete-history-dialog': 'true'"), true)
  assert.equal(source.includes("'data-modal-autofocus': true"), true)
  assert.equal(source.includes("if (store.getSnapshot().busy) return"), true)
  assert.equal(source.includes('autoFocus: true'), false)
  assert.equal(source.includes("role: 'dialog'"), false)
  assert.equal(source.includes('aria-modal'), false)
  assert.equal(source.includes("position: 'fixed'"), false)
  assert.equal(source.includes('data-dsh-delete-history-overlay'), false)
})
