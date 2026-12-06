const { Schema } = require("effect")
const { CONTEXT_MESSAGES, MAX_CONTEXT_MESSAGES } = require("../../shared/constants.cjs")

function settingsValue(store) {
  const value = store && store.value ? store.value : {}
  const requested = Number(value.contextMessages)
  return {
    enabled: value.enabled !== false,
    model: typeof value.model === "string" ? value.model : "",
    contextMessages: Math.max(1, Math.min(MAX_CONTEXT_MESSAGES, Math.floor(requested) || CONTEXT_MESSAGES)),
  }
}

const HISTORY_LIMIT = 20
const SUGGESTION_HISTORY_SCHEMA = Schema.Struct({
  items: Schema.Array(Schema.Struct({ text: Schema.String, messageID: Schema.String, createdAt: Schema.String })),
})

function historyFor(store) {
  const items = store && store.value && store.value.items
  return Array.isArray(items) ? items : []
}

function saveHistory(store, item) {
  if (!store || typeof store.update !== "function") return { status: "failed", count: 0 }
  try {
    store.update((draft) => {
      const current = Array.isArray(draft.items) ? draft.items : []
      if (current.some((entry) => entry.messageID === item.messageID)) return
      draft.items = [...current, item].slice(-HISTORY_LIMIT)
    })
    const items = historyFor(store)
    const saved = items.some((entry) => entry.messageID === item.messageID)
    return { status: saved ? "stored" : "failed", count: items.length }
  } catch {
    return { status: "failed", count: historyFor(store).length }
  }
}

function clearHistory(store) {
  if (!store || typeof store.update !== "function") return
  store.update((draft) => {
    draft.items = []
  })
}

function createHistoryStoreFor(ctx) {
  const stores = new Map()
  const getKey = (session) =>
    session && (session.key || `${session.server && session.server.id ? session.server.id : ""}\n${session.id || ""}`)
  const historyStoreFor = (session) => {
    const key = getKey(session)
    if (!key || !session) return undefined
    if (!stores.has(key)) {
      stores.set(
        key,
        ctx.storage.store("history", {
          schema: SUGGESTION_HISTORY_SCHEMA,
          initial: { items: [] },
          scope: { session },
        }),
      )
    }
    return stores.get(key)
  }
  historyStoreFor.clear = () => stores.clear()
  return historyStoreFor
}

function createInternalEventBus() {
  const listeners = new Map()
  return {
    on(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(listener)
      return () => listeners.get(type)?.delete(listener)
    },
    emit(type, payload) {
      for (const listener of listeners.get(type) || []) listener(payload)
    },
  }
}

function registerHistoryPersistence(events, historyStoreFor, report, log) {
  return events.on("suggestion.created", ({ session, suggestion }) => {
    let result
    try {
      result = saveHistory(historyStoreFor(session), suggestion)
    } catch {
      result = { status: "failed", count: 0 }
    }
    const outcome = {
      sessionKey: session.key,
      sessionID: session.id,
      ...result,
    }
    report({ state: result.status === "stored" ? "history updated" : "history save failed", ...outcome })
    log("info", "suggestion history update", {
      sessionID: session.id,
      status: result.status,
      count: result.count,
    })
    events.emit("suggestion.history.updated", outcome)
  })
}

module.exports = { settingsValue, historyFor, saveHistory, clearHistory, createHistoryStoreFor, createInternalEventBus, registerHistoryPersistence }
