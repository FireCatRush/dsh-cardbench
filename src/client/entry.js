import { createBoardArrangement } from './arrangement.js'
import { createBoardController } from './controller.js'
import { watchExternalSessionArchives } from './archive-navigation.js'
import { BlockRenderers, createContentView } from './content.js'
import { createFormatters } from './format.js'
import { createNoteViews } from './views/notes.js'
import { createDetailView } from './views/detail.js'
import { createGroupPicker } from './views/groups.js'
import groupStyles from './groups.css'
import { createBoardViews } from './views/page.js'
import { createIdeaTreeView } from './views/idea-tree.js'
import { createSplitResizer } from './split-resizer.js'
import { createVersionActions } from './version-actions.js'
import { labels } from './labels.js'
import boardStyles from './board.css'
import resizerStyles from './split-resizer.css'
import canvasStyles from './free-canvas.css'
import treeStyles from './idea-tree.css'

window.__ModuleLoader__.load({
  id: 'dsh-cardbench',
  factory(require) {
    const React = require('react')
    const NS = 'cardbench'
    const PANEL_ID = 'cardbench'
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const clientServices = { uiWorkspace: null, workspaces: null, pluginManager: null }
        /** Set by `apply`; falls back to the key so a missing dictionary never throws. */
        let translate = (key) => key
        function tr(key) {
          try {
            const value = translate(key)
            return typeof value === 'string' ? value : key
          } catch {
            return key
          }
        }

        const controller = createBoardController(React, tr, clientServices)
        const format = createFormatters(tr)
        const GroupPicker = createGroupPicker({ React, controller, tr, format })
        const { DragHandle, useArrangement } = createBoardArrangement({ React, storageKey: 'dsh-cardbench.order.v1' })
        const renderers = new BlockRenderers()
        const CardBody = createContentView(React, { registry: renderers })
        const notes = createNoteViews({
          React, controller, tr, format, CardBody, DragHandle, GroupPicker,
        })
        const IdeaTree = createIdeaTreeView({ React, tr, controller })
        const Drawer = createDetailView({
          React, controller, tr, format, CardBody, notes, IdeaTree,
        })
        const SplitResizer = createSplitResizer(React)
        const stylesheet = [boardStyles, resizerStyles, treeStyles, canvasStyles, groupStyles].join('\n')
        const { WhiteboardPage, SidebarIcon } = createBoardViews({
          React, controller, tr, format, notes, Drawer, useArrangement, stylesheet, SplitResizer,
          versionActions: createVersionActions(tr, () => clientServices.pluginManager),
        })

        globalThis.__CARD_BENCH__ = { phase: 'apply', at: new Date().toISOString(), seats: {} }
        ctx.effect(() => () => controller.disposeOperations(), 'cardbench: pending operations')

        function noteSeat(seat, ok, detail) {
          globalThis.__CARD_BENCH__.seats[seat] = ok ? 'ok' : String(detail ?? 'failed')
          if (!ok) console.error(`[cardbench] seat failed: ${seat}`, detail)
        }

        try {
          ctx.effect(() => ctx.locale.register(NS, labels), 'cardbench: dictionaries')
          noteSeat('locale', true)
        } catch (error) {
          noteSeat('locale', false, error)
        }

        try {
          translate = ctx.locale.bind(NS)
        } catch (error) {
          noteSeat('locale.bind', false, error)
        }

        if (ctx.provide) {
          try {
            ctx.provide('cardbenchRenderers', {
              register(type, version, component) {
                if (!Number.isSafeInteger(version) || version < 1) throw new TypeError('Expected a positive block version')
                return renderers.register(type, component, version)
              },
            })
          } catch (error) { noteSeat('cardbenchRenderers', false, error) }
        }

        // The native RPC runs with the current DSH peer's plugin-management permissions.
        ctx.inject(['remote', 'remote.pluginManager'], scope => {
          scope.effect(() => {
            clientServices.pluginManager = scope.remote.pluginManager
            return () => { clientServices.pluginManager = null }
          }, 'cardbench: version management')
        })

        // Follow native archives even when the optional session navigation UI is unavailable.
        try {
          ctx.inject(['workspaces'], (scope) => {
            scope.effect(() => {
              const workspaces = scope.workspaces
              clientServices.workspaces = workspaces
              const stop = controller.followSessionArchives(workspaces.list)
              return () => {
                stop()
                if (clientServices.workspaces === workspaces) clientServices.workspaces = null
              }
            }, 'cardbench: native session archives')
          })
        } catch (error) { noteSeat('workspaces', false, error) }

        // Optional navigation services used by the discussion drawer.
        try {
          ctx.inject(['uiWorkspace', 'layout', 'sessions', 'workspaces'], (scope) => {
            scope.effect(() => {
              clientServices.uiWorkspace = scope.uiWorkspace
              clientServices.layout = scope.layout
              clientServices.sessions = scope.sessions
              const stop = watchExternalSessionArchives(scope.layout, scope.workspaces.list, scope.sessions.list)
              noteSeat('clientServices', true)
              return () => {
                stop?.()
                clientServices.uiWorkspace = null
                clientServices.layout = null
                clientServices.sessions = null
              }
            }, 'cardbench: client services')
          })
        } catch (error) {
          noteSeat('clientServices', false, `inject: ${String(error?.message ?? error)}`)
        }

        // Full page: keyed `main` slot. `key` must equal the panellist `id`.
        try {
          ctx.slots.inject('main', () => {
            try {
              const dispose = ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS }, WhiteboardPage)
              noteSeat('main', true)
              return dispose
            } catch (error) {
              noteSeat('main', false, error)
            }
          })
        } catch (error) {
          noteSeat('main', false, `inject: ${String(error?.message ?? error)}`)
        }

        // Left rail: list slot whose `id` addresses the `main` key; icon only.
        try {
          ctx.slots.inject('sidebar.panellist', () => {
            try {
              const dispose = ctx.slots.register({
                name: 'sidebar.panellist',
                id: PANEL_ID,
                order: 30,
                label: () => tr('panel'),
                locale: NS,
              }, SidebarIcon)
              noteSeat('sidebar.panellist', true)
              return dispose
            } catch (error) {
              noteSeat('sidebar.panellist', false, error)
            }
          })
        } catch (error) {
          noteSeat('sidebar.panellist', false, `inject: ${String(error?.message ?? error)}`)
        }
      },
    }
  },
})
