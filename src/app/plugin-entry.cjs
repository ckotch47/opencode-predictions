const { Command, ComposerPill, Ipc, MenuItem, Panel, Plugin, SettingsPage } = require("@opencode/plugin/gui")
const { Schema } = require("effect")
const { createEffect, createSignal, onCleanup } = require("solid-js")
const crypto = require("node:crypto")
const { EVENT_CAPTURE_ONLY } = require("../shared/constants.cjs")
const i18n = require("../shared/i18n.cjs")
const { historyToken, historyIdentity, historyPayload, safeErrorCode, createDiskHistoryStore } = require("../entities/history-store.cjs")
const { settingsValue, historyFor, saveHistory, clearHistory, createHistoryStoreFor, createInternalEventBus, registerHistoryPersistence } = require("../features/history/history-state.cjs")
const { renderHistoryPanel } = require("../pages/history-panel.cjs")
const { renderUsageSummary } = require("../pages/usage-summary.cjs")
const { renderSettings } = require("../pages/settings-page.cjs")
const { eventStreamOf, normalizeEvent, createEngine } = require("../features/predictions/engine.cjs")
const { parseSuggestion, buildPrompt, chooseModel } = require("../entities/prediction.cjs")
const { dateKey, estimateTokens, recordRequest, recordResponse, summarizeUsage, weekStartKey } = require("../entities/usage-stats.cjs")
const { createSearchSelect } = require("../widgets/search-select.cjs")


module.exports = Plugin.define({
  i18n,
  stores: {
    settings: {
      scope: "global",
      schema: Schema.Struct({ enabled: Schema.Boolean, model: Schema.String, contextMessages: Schema.Number }),
      initial: { enabled: true, model: "", contextMessages: 10 },
    },
    usage: {
      scope: "global",
      schema: Schema.Struct({
        days: Schema.Array(Schema.Struct({
          date: Schema.String,
          requests: Schema.Number,
          inputTokens: Schema.Number,
          outputTokens: Schema.Number,
        })),
      }),
      initial: { days: [] },
    },
  },
  setup(ctx) {
    const store = ctx.stores.settings
    const historyIPC = ctx.main(historyToken(ctx))
    const historyCache = new Map()
    const historyStoreFor = (session) => {
      const identity = historyIdentity(session)
      if (!identity) return undefined
      const key = `${identity.serverID}\n${identity.sessionID}`
      if (!historyCache.has(key)) {
        const state = { value: { items: [] }, dirty: false }
        historyCache.set(key, state)
        void historyIPC.read(historyPayload(session)).then((raw) => {
          const result = JSON.parse(raw)
          if (result.status === "stored" && !state.dirty) state.value = { items: result.items }
          historyEvents.emit("suggestion.history.updated", {
            sessionKey: session.key, sessionID: session.id,
            status: result.status === "stored" ? "stored" : "failed",
            count: state.value.items.length,
          })
        }).catch(() => {})
      }
      return historyCache.get(key)
    }
    const clearDiskHistory = async (session) => {
      const result = JSON.parse(await historyIPC.clear(historyPayload(session)))
      const state = historyStoreFor(session)
      if (result.status === "stored" && state) {
        state.value = { items: [] }
        state.dirty = true
      }
      return result.status
    }
    const [diagnostics, setDiagnostics] = createSignal({
      setup: "started",
      mode: EVENT_CAPTURE_ONLY ? "event capture only; AI disabled" : "AI enabled",
      serverIDs: [],
      streams: {},
      lastEvent: null,
      lastLifecycleEvent: null,
      recentEvents: [],
      lastDecision: null,
    })
    const report = (lastDecision) =>
      setDiagnostics((current) => ({
        ...current,
        lastDecision: { ...lastDecision, at: new Date().toISOString() },
      }))
    const updateStream = (serverID, patch) =>
      setDiagnostics((current) => ({
        ...current,
        streams: {
          ...current.streams,
          [serverID]: { ...(current.streams[serverID] || {}), ...patch },
        },
      }))
    const log = (level, message, fields) => {
      if (ctx.log && typeof ctx.log.write === "function") ctx.log.write(level, `opencode-predictions ${message}`, fields)
    }
    const events = createInternalEventBus()
    const historyEvents = events
    const offHistoryPersistence = events.on("suggestion.created", async ({ session, suggestion }) => {
      const payload = JSON.stringify({ ...historyIdentity(session), item: suggestion })
      let result = { status: "failed", items: [] }
      try { result = JSON.parse(await historyIPC.append(payload)) } catch {}
      const cached = historyStoreFor(session)
      if (result.status === "stored" && cached) {
        cached.value = { items: result.items }
        cached.dirty = true
      }
      const outcome = {
        sessionKey: session.key, sessionID: session.id,
        status: result.status === "stored" ? "stored" : "failed",
        count: result.items.length,
      }
      report({ state: outcome.status === "stored" ? "history updated" : "history save failed", ...outcome })
      log("info", "suggestion history update", { sessionID: session.id, status: outcome.status, count: outcome.count })
      events.emit("suggestion.history.updated", outcome)
    })
    const usageStore = ctx.stores.usage
    const engine = createEngine(ctx, store, report, { diagnosticsOnly: EVENT_CAPTURE_ONLY, historyStoreFor, events, usageStore })
    const controller = new AbortController()
    const started = new Set()
    const initialServerIDs = ctx.servers.list()
    setDiagnostics((current) => ({ ...current, serverIDs: initialServerIDs }))
    log("info", "setup started", { serverIDs: initialServerIDs })

    const listen = async (server) => {
      updateStream(server.id, { state: "subscribing", startedAt: new Date().toISOString(), eventCount: 0 })
      log("info", "event stream starting", { serverID: server.id })
      try {
        const subscription = await server.client.event.subscribe({ signal: controller.signal })
        const stream = eventStreamOf(subscription)
        for await (const rawEvent of stream) {
          const event = normalizeEvent(rawEvent)
          setDiagnostics((current) => {
            const stream = current.streams[server.id] || { eventCount: 0 }
            const payload = event && (event.properties || event.data)
            const eventSummary = {
              type: event && (event.type || event.event),
              status: event && event.type === "session.status" && payload && payload.status ? payload.status.type : undefined,
              sessionID: payload && payload.sessionID,
              envelopeKeys: rawEvent && typeof rawEvent === "object" ? Object.keys(rawEvent) : [],
              at: new Date().toISOString(),
            }
            const isLifecycleEvent =
              eventSummary.type === "session.idle" ||
              eventSummary.type === "session.status" ||
              eventSummary.type === "session.execution.started" ||
              eventSummary.type === "session.execution.succeeded"
            return {
              ...current,
              lastEvent: {
                serverID: server.id,
                ...eventSummary,
              },
              lastLifecycleEvent: isLifecycleEvent ? { serverID: server.id, ...eventSummary } : current.lastLifecycleEvent,
              recentEvents: [...current.recentEvents, { serverID: server.id, ...eventSummary }].slice(-20),
              streams: {
                ...current.streams,
                [server.id]: { ...stream, state: "receiving events", eventCount: stream.eventCount + 1 },
              },
            }
          })
          if (
            !event ||
            (event.type !== "session.idle" &&
              event.type !== "session.status" &&
              event.type !== "session.execution.started" &&
              event.type !== "session.execution.succeeded")
          ) continue
          engine.onEvent(server, event)
        }
        updateStream(server.id, { state: "ended" })
        log("warn", "event stream ended", { serverID: server.id })
      } catch (error) {
        if (controller.signal.aborted) return
        const code = safeErrorCode(error)
        updateStream(server.id, { state: "failed", errorCode: code })
        log("warn", "event stream failed", { serverID: server.id, errorCode: code })
      }
    }

    createEffect(() => {
      const serverIDs = ctx.servers.list()
      setDiagnostics((current) => ({ ...current, serverIDs }))
      for (const id of serverIDs) {
        if (started.has(id)) continue
        const server = ctx.servers.get(id)
        if (!server) continue
        started.add(id)
        void listen(server)
      }
    })

    ctx.add(ComposerPill, {
      id: "prediction",
      order: 10,
      show: (input) => engine.show(input),
    })

    ctx.add(Panel, () => ({
      id: "predictions",
      region: "side",
      list: () => [{ id: "predictions", title: ctx.t("panel.title") }],
      render: (props) => renderHistoryPanel(ctx, historyStoreFor, engine.invalidate, events, props, clearDiskHistory, usageStore),
    }))

    ctx.add(MenuItem, () => ({
      menu: "session.panel",
      id: "predictions",
      title: ctx.t("panel.title"),
      icon: "prompt",
      run: () => {
        const session = ctx.sessions.current() || ctx.sessions.list()[0]
        if (!session) return
        if (!ctx.layout.side.opened(session)) ctx.layout.side.toggle(session)
        ctx.layout.open(`${ctx.id}:predictions`, session, { tab: "select" })
      },
    }))

    ctx.add(SettingsPage, () => ({
      id: "opencode-predictions",
      title: ctx.t("settings.page.title"),
      icon: "prompt",
      entries: [
        { id: "prediction.enabled", title: ctx.t("settings.enabled.title"), description: ctx.t("settings.enabled.description") },
        { id: "prediction.provider", title: ctx.t("settings.provider.title"), description: ctx.t("settings.provider.description") },
        { id: "prediction.model", title: ctx.t("settings.model.title"), description: ctx.t("settings.model.description") },
        { id: "prediction.context", title: ctx.t("settings.context.title"), description: ctx.t("settings.context.description") },
        { id: "prediction.usage", title: ctx.t("usage.title"), description: ctx.t("usage.settingsDescription") },
      ],
      render: () => renderSettings(ctx, store, diagnostics, usageStore),
    }))

    ctx.add(Command, () => ({
      id: "predictions",
      title: ctx.t("command.title"),
      description: ctx.t("command.description"),
      keywords: "predictions predictions подсказки следующее сообщение",
      slash: { name: "predictions" },
      run: () => ctx.layout.settings("opencode-predictions"),
    }))

    onCleanup(() => {
      controller.abort()
      started.clear()
      historyCache.clear()
      offHistoryPersistence()
    })
  },
  main(ctx) {
    const fs = require("node:fs/promises")
    const path = require("node:path")
    const provider = createDiskHistoryStore(fs, path, crypto, async (serverID, sessionID) => {
      if (serverID !== "sidecar") return undefined
      const result = await ctx.client.session.get({ sessionID })
      return result && result.data ? result.data : result
    })
    ctx.provide(historyToken(ctx), {
      read: (input) => provider.read(input),
      append: (input) => provider.append(input),
      clear: (input) => provider.clear(input),
    })
  },
})


module.exports.default = module.exports
module.exports.__esModule = true
module.exports.__test = {
  buildPrompt,
  parseSuggestion,
  chooseModel,
  eventStreamOf,
  normalizeEvent,
  historyFor,
  saveHistory,
  clearHistory,
  createHistoryStoreFor,
  historyIdentity,
  historyPayload,
  safeErrorCode,
  createDiskHistoryStore,
  createInternalEventBus,
  registerHistoryPersistence,
  renderHistoryPanel,
  renderUsageSummary,
  createEngine,
  dateKey,
  estimateTokens,
  recordRequest,
  recordResponse,
  summarizeUsage,
  weekStartKey,
  createSearchSelect,
  renderSettings,
}
