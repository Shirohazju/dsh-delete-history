window.__ModuleLoader__.load({
  id: 'dsh-delete-history',
  factory: (require) => {
    const React = require('react')
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
    const Modal = primitives.Modal
    const h = React.createElement

    const MODULE_NAME = 'dsh-delete-history'
    const CONFIRM_PHRASE = '彻底删除'
    const BATCH_SIZE = 50
    const MAX_RENDERED = 500
    const DELETE_ENDPOINT = '/plugins/dsh-delete-history/delete'
    const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
    const CURRENT_PROTECTED_MESSAGE = '当前正在查看的会话不能删除，请先切换到其他对话。'
    const PERMANENT_WARNING = '此操作不可恢复，不进入回收站，也不会先备份。'

    const EMPTY_SESSIONS = Object.freeze({ ids: [], byId: {} })
    const EMPTY_WORKSPACES = Object.freeze({ archivedSessionIds: [], pinnedSessionIds: [] })

    const style = (...parts) => Object.assign({}, ...parts)
    const S = {
      root: {
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
        width: '100%',
        maxWidth: 860,
        margin: '0 auto',
        padding: '4px 0 24px',
        boxSizing: 'border-box',
        color: 'var(--dsw-alias-label-primary, #111827)',
        fontSize: 13,
        lineHeight: '20px',
      },
      title: {
        margin: 0,
        fontSize: 18,
        lineHeight: '26px',
        fontWeight: 600,
        color: 'var(--dsw-alias-label-primary, #111827)',
      },
      description: {
        margin: 0,
        color: 'var(--dsw-alias-label-secondary, #6b7280)',
        fontSize: 13,
        lineHeight: '20px',
      },
      hint: {
        margin: 0,
        color: 'var(--dsw-alias-label-tertiary, #9ca3af)',
        fontSize: 12,
        lineHeight: '18px',
      },
      card: {
        border: '0.5px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.3))',
        borderRadius: 'var(--dsw-radius-lg, 12px)',
        background: 'var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.06))',
        overflow: 'hidden',
      },
      toolbar: {
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 8,
        padding: '10px 12px',
        borderBottom: '0.5px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.2))',
      },
      toolbarSpacer: { flex: '1 1 auto' },
      count: {
        color: 'var(--dsw-alias-label-secondary, #6b7280)',
        fontSize: 12,
        lineHeight: '18px',
      },
      list: {
        maxHeight: 480,
        overflowY: 'auto',
        overscrollBehavior: 'contain',
      },
      row: {
        display: 'flex',
        alignItems: 'flex-start',
        gap: 10,
        padding: '10px 12px',
        borderBottom: '0.5px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.2))',
      },
      rowCurrent: { opacity: 0.68 },
      checkbox: {
        flex: 'none',
        width: 16,
        height: 16,
        margin: '2px 0 0',
        accentColor: '#dc2626',
        cursor: 'pointer',
      },
      rowContent: {
        flex: '1 1 auto',
        minWidth: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 3,
      },
      rowTitleLine: {
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 6,
        minWidth: 0,
      },
      rowTitle: {
        minWidth: 0,
        maxWidth: '100%',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        fontSize: 14,
        lineHeight: '20px',
        fontWeight: 500,
        color: 'var(--dsw-alias-label-primary, #111827)',
      },
      meta: {
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        fontSize: 12,
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-secondary, #6b7280)',
      },
      subtle: {
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        fontSize: 12,
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-tertiary, #9ca3af)',
      },
      badge: {
        display: 'inline-flex',
        alignItems: 'center',
        borderRadius: 999,
        padding: '1px 7px',
        fontSize: 11,
        lineHeight: '17px',
        fontWeight: 500,
        whiteSpace: 'nowrap',
        border: '0.5px solid transparent',
      },
      button: {
        appearance: 'none',
        border: '0.5px solid var(--dsw-alias-border-l3, rgba(127, 127, 127, 0.35))',
        borderRadius: 'var(--dsw-radius-md, 8px)',
        background: 'var(--dsw-alias-bg-layer-1, transparent)',
        color: 'var(--dsw-alias-label-primary, #111827)',
        fontFamily: 'inherit',
        fontSize: 13,
        lineHeight: '20px',
        padding: '5px 11px',
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      },
      buttonSmall: { padding: '3px 9px', fontSize: 12, lineHeight: '18px' },
      buttonDisabled: { opacity: 0.45, cursor: 'not-allowed' },
      dangerButton: {
        background: '#dc2626',
        borderColor: '#dc2626',
        color: '#ffffff',
        fontWeight: 600,
      },
      empty: {
        margin: 0,
        padding: '22px 12px',
        textAlign: 'center',
        color: 'var(--dsw-alias-label-tertiary, #9ca3af)',
        fontSize: 13,
      },
      notice: {
        padding: '8px 10px',
        borderRadius: 'var(--dsw-radius-md, 8px)',
        background: 'rgba(22, 163, 74, 0.12)',
        color: 'var(--dsw-alias-state-success-primary, #15803d)',
        fontSize: 13,
        lineHeight: '20px',
      },
      warningBox: {
        padding: '9px 11px',
        borderRadius: 'var(--dsw-radius-md, 8px)',
        background: 'rgba(220, 38, 38, 0.10)',
        border: '0.5px solid rgba(220, 38, 38, 0.28)',
        color: 'var(--dsw-alias-state-error-primary, #b91c1c)',
        fontSize: 13,
        lineHeight: '20px',
      },
      dialogContent: {
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        minWidth: 0,
      },
      dialogBody: {
        margin: 0,
        color: 'var(--dsw-alias-label-secondary, #6b7280)',
        fontSize: 13,
        lineHeight: '20px',
        overflowWrap: 'anywhere',
      },
      targetList: {
        margin: 0,
        padding: '8px 10px 8px 26px',
        maxHeight: 150,
        overflowY: 'auto',
        borderRadius: 'var(--dsw-radius-md, 8px)',
        background: 'var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.06))',
        color: 'var(--dsw-alias-label-secondary, #6b7280)',
        fontSize: 12,
        lineHeight: '18px',
      },
      fieldLabel: {
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        color: 'var(--dsw-alias-label-primary, #111827)',
        fontSize: 13,
        lineHeight: '20px',
      },
      input: {
        boxSizing: 'border-box',
        width: '100%',
        border: '0.5px solid var(--dsw-alias-border-l3, rgba(127, 127, 127, 0.35))',
        borderRadius: 'var(--dsw-radius-md, 8px)',
        background: 'var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.06))',
        color: 'var(--dsw-alias-label-primary, #111827)',
        fontFamily: 'inherit',
        fontSize: 13,
        lineHeight: '20px',
        padding: '7px 10px',
        outline: 'none',
      },
      errorList: {
        margin: 0,
        paddingLeft: 18,
        display: 'flex',
        flexDirection: 'column',
        gap: 3,
        maxHeight: 140,
        overflowY: 'auto',
      },
    }

    function createDialogStore() {
      let snapshot = {
        open: false,
        mode: 'single',
        targets: [],
        confirmText: '',
        busy: false,
        blocked: false,
        error: null,
        results: null,
        warnings: [],
        notice: null,
        opener: null,
      }
      const listeners = new Set()
      return {
        getSnapshot() {
          return snapshot
        },
        subscribe(listener) {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
        set(patch) {
          snapshot = Object.assign({}, snapshot, patch)
          for (const listener of Array.from(listeners)) listener()
        },
        resetDialog(patch) {
          snapshot = Object.assign({}, snapshot, {
            open: false,
            busy: false,
            blocked: false,
            error: null,
            results: null,
            warnings: [],
            confirmText: '',
            targets: [],
            opener: null,
          }, patch)
          for (const listener of Array.from(listeners)) listener()
        },
      }
    }

    function currentSessionIdOf(snapshot) {
      const byId = snapshot && snapshot.byId ? snapshot.byId : {}
      for (const key of Object.keys(byId)) {
        const row = byId[key]
        if (row && (row.retainedBy?.mainView ?? 0) > 0) return row.id || key
      }
      return null
    }

    function sessionRowOf(ctx, sessionId) {
      try {
        const snapshot = ctx.sessions?.list?.getSnapshot?.()
        return snapshot?.byId?.[sessionId]
      } catch {
        return undefined
      }
    }

    function titleOfRow(row, fallback) {
      return (row && (row.displayTitle || row.title)) || fallback
    }

    function isSafeSessionId(id) {
      return typeof id === 'string' && SESSION_ID_PATTERN.test(id)
    }

    function openSingle(ctx, store, target) {
      const sessionId = target && target.sessionId
      if (!isSafeSessionId(sessionId)) return
      const row = sessionRowOf(ctx, sessionId)
      const currentId = currentSessionIdOf(ctx.sessions?.list?.getSnapshot?.())
      const blocked = currentId === sessionId
      store.set({
        open: true,
        mode: 'single',
        targets: [{ sessionId, displayTitle: target.displayTitle || titleOfRow(row, sessionId) }],
        confirmText: '',
        busy: false,
        blocked,
        error: blocked ? CURRENT_PROTECTED_MESSAGE : null,
        results: null,
        warnings: [],
        notice: null,
        opener: typeof document !== 'undefined' ? document.activeElement : null,
      })
    }

    function openBatch(ctx, store, targets) {
      if (!Array.isArray(targets) || targets.length === 0) return
      const currentId = currentSessionIdOf(ctx.sessions?.list?.getSnapshot?.())
      const clean = []
      const seen = new Set()
      for (const target of targets) {
        if (!target || !isSafeSessionId(target.sessionId) || seen.has(target.sessionId)) continue
        seen.add(target.sessionId)
        clean.push({
          sessionId: target.sessionId,
          displayTitle: target.displayTitle || titleOfRow(sessionRowOf(ctx, target.sessionId), target.sessionId),
        })
      }
      if (clean.length === 0) return
      const blocked = clean.some(target => target.sessionId === currentId)
      store.set({
        open: true,
        mode: 'batch',
        targets: clean,
        confirmText: '',
        busy: false,
        blocked,
        error: blocked ? CURRENT_PROTECTED_MESSAGE : null,
        results: null,
        warnings: [],
        notice: null,
        opener: typeof document !== 'undefined' ? document.activeElement : null,
      })
    }

    function closeDialog(store) {
      if (store.getSnapshot().busy) return
      store.resetDialog({})
    }

    function errorMessageOf(data, status) {
      if (data && data.error && typeof data.error.message === 'string') return data.error.message
      return `删除请求失败（HTTP ${status}）。`
    }

    function buildBatches(sessionIds) {
      const batches = []
      for (let index = 0; index < sessionIds.length; index += BATCH_SIZE) {
        batches.push(sessionIds.slice(index, index + BATCH_SIZE))
      }
      return batches
    }

    async function submitDelete(ctx, store) {
      const state = store.getSnapshot()
      if (state.busy || !state.open) return
      const targets = Array.isArray(state.targets) ? state.targets : []
      const sessionIds = []
      const seen = new Set()
      for (const target of targets) {
        if (!target || !isSafeSessionId(target.sessionId) || seen.has(target.sessionId)) continue
        seen.add(target.sessionId)
        sessionIds.push(target.sessionId)
      }
      if (sessionIds.length === 0) {
        store.set({ error: '没有可删除的会话。', blocked: true })
        return
      }

      const currentSessionId = currentSessionIdOf(ctx.sessions?.list?.getSnapshot?.())
      if (currentSessionId !== null && sessionIds.includes(currentSessionId)) {
        store.set({ error: CURRENT_PROTECTED_MESSAGE, blocked: true })
        return
      }

      store.set({ busy: true, error: null, results: null, warnings: [], blocked: false })

      const results = []
      const warnings = []
      let fatalError = null
      let hadFailure = false

      for (const batch of buildBatches(sessionIds)) {
        let response
        try {
          response = await fetch(DELETE_ENDPOINT, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: {
              'Content-Type': 'application/json',
              'X-DSH-Delete-History': '1',
            },
            body: JSON.stringify({
              sessionIds: batch,
              currentSessionId,
              confirmText: CONFIRM_PHRASE,
            }),
          })
        } catch {
          fatalError = '网络请求失败，未能确认删除结果。请刷新页面查看会话列表。'
          break
        }

        let data = null
        try {
          data = await response.json()
        } catch {
          data = null
        }

        if (!response.ok) {
          fatalError = errorMessageOf(data, response.status)
          break
        }
        if (!data || !Array.isArray(data.results)) {
          fatalError = '服务返回了无法识别的响应。'
          break
        }

        results.push(...data.results)
        if (Array.isArray(data.warnings)) warnings.push(...data.warnings)
        if (data.ok === false || data.results.some(result => result && result.status === 'failed')) {
          hadFailure = true
        }
      }

      if (fatalError !== null) {
        store.set({ busy: false, error: fatalError, results, warnings })
        return
      }
      if (hadFailure) {
        store.set({ busy: false, results, warnings })
        return
      }

      const deleted = results.filter(result => result && result.status === 'deleted').length
      const skipped = results.filter(result => result && result.status === 'skipped').length
      const notice = deleted > 0
        ? `已彻底删除 ${deleted} 个会话`
        : (skipped > 0 ? '所选会话已不存在' : '没有需要删除的会话')

      if (deleted > 0) {
        try {
          if (typeof ctx.contextMenus?.notify === 'function') {
            ctx.contextMenus.notify(`已彻底删除 ${deleted} 个会话`, true)
          }
        } catch {
          // Toast failure must not turn a completed deletion into an error.
        }
      }
      store.resetDialog({ notice })
    }

    function badgeStyle(tone) {
      if (tone === 'current') {
        return style(S.badge, {
          color: 'var(--dsw-alias-brand-primary, #2563eb)',
          background: 'rgba(37, 99, 235, 0.12)',
          borderColor: 'rgba(37, 99, 235, 0.22)',
        })
      }
      if (tone === 'running') {
        return style(S.badge, {
          color: 'var(--dsw-alias-state-success-primary, #15803d)',
          background: 'rgba(22, 163, 74, 0.12)',
          borderColor: 'rgba(22, 163, 74, 0.22)',
        })
      }
      if (tone === 'pinned') {
        return style(S.badge, {
          color: 'var(--dsw-alias-state-warn-primary, #b45309)',
          background: 'rgba(217, 119, 6, 0.12)',
          borderColor: 'rgba(217, 119, 6, 0.22)',
        })
      }
      return style(S.badge, {
        color: 'var(--dsw-alias-label-secondary, #6b7280)',
        background: 'rgba(127, 127, 127, 0.12)',
        borderColor: 'rgba(127, 127, 127, 0.2)',
      })
    }

    function Badge({ tone, children }) {
      return h('span', { style: badgeStyle(tone) }, children)
    }

    function formatTime(value) {
      if (value === undefined || value === null || value === '') return '未知'
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return '未知'
      try {
        return date.toLocaleString()
      } catch {
        return date.toISOString()
      }
    }

    function makeSettingsPage(ctx, store, openBatchDialog) {
      const sessionSource = ctx.sessions?.list
      const getWorkspaceSource = () => {
        try {
          return typeof ctx.get === 'function' ? ctx.get('workspaces')?.list : undefined
        } catch {
          return undefined
        }
      }
      const getSessions = () => {
        try {
          return sessionSource?.getSnapshot?.() ?? EMPTY_SESSIONS
        } catch {
          return EMPTY_SESSIONS
        }
      }
      const subscribeSessions = (listener) => {
        try {
          return sessionSource?.subscribe?.(listener) ?? (() => {})
        } catch {
          return () => {}
        }
      }
      const getWorkspaces = () => {
        try {
          return getWorkspaceSource()?.getSnapshot?.() ?? EMPTY_WORKSPACES
        } catch {
          return EMPTY_WORKSPACES
        }
      }
      const subscribeWorkspaces = (listener) => {
        try {
          return getWorkspaceSource()?.subscribe?.(listener) ?? (() => {})
        } catch {
          return () => {}
        }
      }

      return function SettingsPage() {
        const sessionSnapshot = React.useSyncExternalStore(subscribeSessions, getSessions, getSessions)
        const workspaceSnapshot = React.useSyncExternalStore(subscribeWorkspaces, getWorkspaces, getWorkspaces)
        const dialog = React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
        const [selected, setSelected] = React.useState(() => new Set())

        const byId = sessionSnapshot && sessionSnapshot.byId ? sessionSnapshot.byId : {}
        const currentId = currentSessionIdOf(sessionSnapshot)
        const archived = new Set(Array.isArray(workspaceSnapshot?.archivedSessionIds) ? workspaceSnapshot.archivedSessionIds : [])
        const pinned = new Set(Array.isArray(workspaceSnapshot?.pinnedSessionIds) ? workspaceSnapshot.pinnedSessionIds : [])

        const sorted = Object.keys(byId)
          .map(key => byId[key])
          .filter(row => row && !row.blank && row.origin !== 'subagent')
          .sort((left, right) => (Number(right.updatedAt) || 0) - (Number(left.updatedAt) || 0))
        const rendered = sorted.slice(0, MAX_RENDERED)
        const eligibleIds = rendered.filter(row => row.id !== currentId).map(row => row.id)
        const eligibleKey = eligibleIds.join('|')
        const allowed = new Set(eligibleIds)
        const selectedIds = Array.from(selected).filter(id => allowed.has(id))
        const selectedCount = selectedIds.length

        React.useEffect(() => {
          setSelected(previous => {
            const next = new Set()
            let changed = false
            for (const id of previous) {
              if (allowed.has(id)) next.add(id)
              else changed = true
            }
            return changed ? next : previous
          })
        }, [eligibleKey, currentId])

        const toggle = (id) => {
          if (!allowed.has(id)) return
          setSelected(previous => {
            const next = new Set(Array.from(previous).filter(candidate => allowed.has(candidate)))
            if (next.has(id)) next.delete(id)
            else next.add(id)
            return next
          })
        }
        const selectAll = () => setSelected(new Set(eligibleIds))
        const clearAll = () => setSelected(new Set())
        const openSelected = () => {
          const targets = rendered
            .filter(row => selectedIds.includes(row.id))
            .map(row => ({ sessionId: row.id, displayTitle: titleOfRow(row, row.id) }))
          openBatchDialog(targets)
        }

        return h('section', { style: S.root, 'data-plugin': MODULE_NAME },
          h('div', null,
            h('h2', { style: S.title }, '历史对话管理'),
            h('p', { style: style(S.description, { marginTop: 4 }) },
              '仅删除 DSH 本地的会话日志、subagent 后代日志、工作区/置顶/归档引用、投影缓存，以及仅被这些会话引用的附件。不修改项目文件、其他会话、费用统计账本或云端数据。',
            ),
          ),
          h('p', { style: S.hint }, CURRENT_PROTECTED_MESSAGE + ' 手动 fork、side、rewind 会话是独立对话，不会随父会话删除。'),
          dialog.notice ? h('div', { style: S.notice, role: 'status' }, dialog.notice) : null,
          sorted.length > MAX_RENDERED
            ? h('div', { style: S.warningBox, role: 'status' },
              `会话数量较多（${sorted.length} 条），当前仅展示最近更新的 ${MAX_RENDERED} 条；请分批删除，或使用侧栏会话右键菜单。`)
            : null,
          h('div', { style: S.card },
            h('div', { style: S.toolbar },
              h('button', {
                type: 'button',
                style: style(S.button, S.buttonSmall, (eligibleIds.length === 0 || selectedCount === eligibleIds.length) ? S.buttonDisabled : null),
                disabled: eligibleIds.length === 0 || selectedCount === eligibleIds.length,
                onClick: selectAll,
              }, '全选'),
              h('button', {
                type: 'button',
                style: style(S.button, S.buttonSmall, selectedCount === 0 ? S.buttonDisabled : null),
                disabled: selectedCount === 0,
                onClick: clearAll,
              }, '清空'),
              h('span', { style: S.count }, `已选择 ${selectedCount} 个`),
              h('span', { style: S.toolbarSpacer }),
              h('button', {
                type: 'button',
                style: style(S.button, S.buttonSmall, S.dangerButton, selectedCount === 0 ? S.buttonDisabled : null),
                disabled: selectedCount === 0,
                onClick: openSelected,
              }, `删除所选（${selectedCount}）`),
            ),
            rendered.length === 0
              ? h('p', { style: S.empty }, '没有可删除的历史对话')
              : h('div', { style: S.list, role: 'list', 'aria-label': '历史对话列表' },
                rendered.map(row => {
                  const isCurrent = row.id === currentId
                  const isSelected = selected.has(row.id) && !isCurrent
                  const title = titleOfRow(row, row.id)
                  return h('div', {
                    key: row.id,
                    role: 'listitem',
                    style: style(S.row, isCurrent ? S.rowCurrent : null),
                  },
                    h('input', {
                      type: 'checkbox',
                      style: style(S.checkbox, isCurrent ? { cursor: 'not-allowed' } : null),
                      checked: isSelected,
                      disabled: isCurrent,
                      'aria-label': isCurrent ? `${title}（当前会话，不能删除）` : `选择 ${title}`,
                      onChange: () => {
                        if (!isCurrent) toggle(row.id)
                      },
                    }),
                    h('div', { style: S.rowContent },
                      h('div', { style: S.rowTitleLine },
                        h('span', { style: S.rowTitle, title }, title),
                        isCurrent ? h(Badge, { tone: 'current' }, '当前会话') : null,
                        row.running ? h(Badge, { tone: 'running' }, '运行中') : null,
                        archived.has(row.id) ? h(Badge, { tone: 'muted' }, '已归档') : null,
                        pinned.has(row.id) ? h(Badge, { tone: 'pinned' }, '已置顶') : null,
                      ),
                      row.cwd ? h('div', { style: S.meta, title: row.cwd }, `工作目录：${row.cwd}`) : null,
                      h('div', { style: S.subtle, title: row.id }, `更新时间：${formatTime(row.updatedAt)} · ${row.id}`),
                    ),
                  )
                }),
              ),
          ),
          dialog.notice ? null : h('p', { style: S.hint }, '右键侧栏中的会话也可选择“彻底删除历史对话”。'),
        )
      }
    }

    function makeOverlay(ctx, store, submit) {
      return function DeleteConfirmOverlay() {
        const state = React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
        const busy = state.busy
        const batch = state.mode === 'batch'
        const targets = Array.isArray(state.targets) ? state.targets : []
        const results = Array.isArray(state.results) ? state.results : []
        const warnings = Array.isArray(state.warnings) ? state.warnings : []
        const failed = results.filter(result => result && result.status === 'failed')
        const deletedCount = results.filter(result => result && result.status === 'deleted').length
        const skippedCount = results.filter(result => result && result.status === 'skipped').length
        const confirmMatches = !batch || state.confirmText === CONFIRM_PHRASE
        const confirmDisabled = busy || state.blocked || !confirmMatches || targets.length === 0
        const confirmLabel = busy
          ? '正在停止并删除…'
          : (batch ? `彻底删除所选（${targets.length}）` : '永久删除')
        const onClose = () => {
          if (store.getSnapshot().busy) return
          closeDialog(store)
        }

        const footer = h(React.Fragment, null,
          h('button', {
            type: 'button',
            disabled: busy,
            'data-modal-autofocus': batch ? undefined : true,
            style: style(S.button, busy ? S.buttonDisabled : null),
            onClick: onClose,
          }, '取消'),
          h('button', {
            type: 'button',
            disabled: confirmDisabled,
            style: style(S.button, S.dangerButton, confirmDisabled ? S.buttonDisabled : null),
            onClick: () => {
              void submit()
            },
          }, confirmLabel),
        )

        return h(Modal, {
          open: state.open,
          title: '彻底删除历史对话？',
          closeLabel: '关闭',
          onClose,
          footer,
        },
          h('div', {
            'data-dsh-delete-history-dialog': 'true',
            style: S.dialogContent,
          },
            h('p', { style: S.warningBox }, PERMANENT_WARNING),
            batch
              ? h(React.Fragment, null,
                h('p', { style: S.dialogBody }, `将永久删除以下 ${targets.length} 个会话及其 subagent 后代日志、工作区引用、投影缓存和独占附件：`),
                h('ul', { style: S.targetList },
                  targets.slice(0, 8).map(target => h('li', { key: target.sessionId },
                    target.displayTitle && target.displayTitle !== target.sessionId
                      ? `${target.displayTitle}（${target.sessionId}）`
                      : target.sessionId)),
                  targets.length > 8 ? h('li', { key: '__more__' }, `…以及另外 ${targets.length - 8} 个会话`) : null,
                ),
                h('label', { style: S.fieldLabel },
                  h('span', null, `请输入“${CONFIRM_PHRASE}”以确认批量删除`),
                  h('input', {
                    type: 'text',
                    value: state.confirmText,
                    placeholder: '请输入“彻底删除”',
                    'data-modal-autofocus': true,
                    autoComplete: 'off',
                    spellCheck: false,
                    disabled: busy,
                    style: S.input,
                    'aria-label': `请输入“${CONFIRM_PHRASE}”以确认`,
                    onChange: (event) => store.set({ confirmText: event.target.value }),
                    onKeyDown: (event) => {
                      if (event.key === 'Enter' && !confirmDisabled) {
                        event.preventDefault()
                        void submit()
                      }
                    },
                  }),
                ),
              )
              : h(React.Fragment, null,
                h('p', { style: S.dialogBody }, '将永久删除此会话及其 subagent 后代日志、工作区引用、投影缓存和独占附件。'),
                targets[0] ? h('div', { style: S.targetList },
                  h('div', { style: { fontWeight: 500, color: 'var(--dsw-alias-label-primary, #111827)' } },
                    titleOfRow(sessionRowOf(ctx, targets[0].sessionId), targets[0].displayTitle || targets[0].sessionId)),
                  h('div', { style: { overflowWrap: 'anywhere' } }, targets[0].sessionId),
                ) : null,
              ),
            state.error ? h('div', { style: S.warningBox, role: 'alert' }, state.error) : null,
            results.length > 0
              ? h('div', { style: S.dialogBody, role: 'status' },
                `已删除 ${deletedCount} 个会话` +
                (skippedCount > 0 ? `，跳过 ${skippedCount} 个` : '') +
                (failed.length > 0 ? `，失败 ${failed.length} 个` : '') + '。')
              : null,
            failed.length > 0
              ? h('div', { style: S.warningBox, role: 'alert' },
                h('div', { style: { fontWeight: 600, marginBottom: 4 } }, '以下会话未能删除：'),
                h('ul', { style: S.errorList },
                  failed.map(result => h('li', { key: result.id },
                    `${result.title ? `${result.title}（${result.id}）` : result.id}：${result.error || '删除失败'}`)),
                ),
              )
              : null,
            warnings.length > 0
              ? h('div', { style: S.dialogBody, role: 'status' },
                h('div', { style: { fontWeight: 600, marginBottom: 2 } }, '提示：'),
                h('ul', { style: S.errorList },
                  warnings.map((warning, index) => h('li', { key: `warning-${index}` }, warning)),
                ),
              )
              : null,
            busy ? h('div', { style: S.dialogBody, role: 'status' }, '正在停止并删除…') : null,
          ),
        )
      }
    }

    function apply(ctx) {
      const store = createDialogStore()
      const submit = () => submitDelete(ctx, store)
      const SettingsPage = makeSettingsPage(ctx, store, targets => openBatch(ctx, store, targets))
      const DeleteConfirmOverlay = makeOverlay(ctx, store, submit)

      ctx.effect(() => ctx.contextMenus.register({
        id: 'dsh-delete-history.delete-session',
        target: 'session',
        order: 700,
        resolve: (target) => {
          if (!target || !isSafeSessionId(target.sessionId)) return []
          return [{
            id: 'delete-history',
            label: '彻底删除历史对话',
            danger: true,
            separatorBefore: true,
            run: () => openSingle(ctx, store, {
              sessionId: target.sessionId,
              displayTitle: target.displayTitle,
            }),
          }]
        },
      }), 'dsh-delete-history: session context menu')

      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'delete-history',
        order: 300,
        label: () => '历史对话管理',
      }, SettingsPage))

      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'history-delete-confirm',
      }, DeleteConfirmOverlay))
    }

    return {
      name: MODULE_NAME,
      inject: ['slots', 'contextMenus', 'sessions'],
      apply,
    }
  },
})
