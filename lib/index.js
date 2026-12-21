import {
  PLUGIN_NAME,
  PLUGIN_VERSION,
  createDeleteRouteHandler,
  createHistoryDeleter,
  ensureAgentHandleStore,
  patchAgentHandles,
} from './core.js'

export {
  PLUGIN_NAME,
  PLUGIN_VERSION,
  createDeleteRouteHandler,
  createHistoryDeleter,
  ensureAgentHandleStore,
  patchAgentHandles,
} from './core.js'

export const name = PLUGIN_NAME
export const inject = ['webServer', 'agents', 'sessionPersistence', 'workspaceRegistry', 'storageDomain']

export function apply(ctx) {
  const handleStore = ensureAgentHandleStore()
  ctx.effect(
    () => patchAgentHandles(ctx, handleStore),
    `${PLUGIN_NAME}: capture AgentHandle instances`,
  )

  const deleter = createHistoryDeleter({ ctx, agentHandles: handleStore })
  const handler = createDeleteRouteHandler({ deleter, ctx })

  ctx.effect(
    () => {
      // Exact routes keep the /plugins/<package>/client.js resource reachable
      // through the longer-lived /plugins prefix owned by client-modules.
      const disposeDelete = ctx.webServer.register({
        kind: 'exact',
        path: `/plugins/${PLUGIN_NAME}/delete`,
        handler,
        auth: 'required',
      })
      let disposeHealth
      try {
        disposeHealth = ctx.webServer.register({
          kind: 'exact',
          path: `/plugins/${PLUGIN_NAME}/health`,
          handler,
          auth: 'required',
        })
      } catch (error) {
        disposeDelete()
        throw error
      }
      return () => {
        disposeHealth()
        disposeDelete()
      }
    },
    `${PLUGIN_NAME}: history deletion routes`,
  )

  ctx.logger?.info?.(`${PLUGIN_NAME} ${PLUGIN_VERSION} loaded`)
}

export default { name, inject, apply }
