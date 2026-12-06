const { createSignal } = require("solid-js")
const { settingsValue, historyFor, saveHistory } = require("../history/history-state.cjs")
const { buildPrompt, parseSuggestion, chooseModel } = require("../../entities/prediction.cjs")
const { safeErrorCode } = require("../../entities/history-store.cjs")
const { recordRequest, recordResponse } = require("../../entities/usage-stats.cjs")

function eventStreamOf(subscription) {
  const stream = subscription && subscription.stream ? subscription.stream : subscription
  if (!stream || typeof stream[Symbol.asyncIterator] !== "function") {
    throw new TypeError("event.subscribe did not return an async event stream")
  }
  return stream
}

function normalizeEvent(event) {
  if (!event || typeof event !== "object") return event
  if (event.data && typeof event.data === "object" && event.data.type) return event.data
  if (typeof event.data === "string") {
    try {
      const parsed = JSON.parse(event.data)
      if (parsed && parsed.type) return parsed
      if (event.event && parsed && typeof parsed === "object") return { type: event.event, ...parsed }
    } catch {
      return event
    }
  }
  if (!event.type && event.event && event.data && typeof event.data === "object") {
    return { type: event.event, ...event.data }
  }
  return event
}

function createEngine(ctx, store, report = () => {}, options = {}) {
  const [version, setVersion] = createSignal(0)
  const suggestions = new Map()
  const generated = new Map()
  const tokens = new Map()
  const running = new Set()

  const bumpVersion = () => setVersion((value) => value + 1)
  const current = () => settingsValue(store)
  const tokenFor = (key) => tokens.get(key) || 0
  const log = (level, message, fields) => {
    if (ctx.log && typeof ctx.log.write === "function") ctx.log.write(level, `opencode-predictions ${message}`, fields)
  }
  const invalidate = (key) => {
    tokens.set(key, tokenFor(key) + 1)
    if (suggestions.delete(key)) bumpVersion()
  }

  const generate = async (server, session, key, token) => {
    const client = server.client
    if (!client || !client.experimental || !client.experimental.generate) {
      log("warn", "generation skipped", { reason: "text-generation API unavailable", sessionID: session.id })
      return
    }
    const info = await client.session.get({ sessionID: session.id })
    const contextMessages = current().contextMessages
    const answer = await client.message.list({ sessionID: session.id, limit: contextMessages, order: "desc" })
    const messages = (answer && answer.data ? answer.data : []).slice().reverse()
    const lastAssistant = [...messages].reverse().find((message) => message.type === "assistant")
    if (!lastAssistant) {
      log("info", "generation skipped", { reason: "no assistant message", sessionID: session.id })
      return
    }
    const historyStore = options.historyStoreFor ? options.historyStoreFor(session) : options.historyStore
    if (generated.get(key) === lastAssistant.id) {
      log("info", "generation skipped", { reason: "assistant message already handled", sessionID: session.id })
      return
    }
    if (historyFor(historyStore).some((item) => item.messageID === lastAssistant.id)) {
      generated.set(key, lastAssistant.id)
      log("info", "generation skipped", { reason: "assistant message already in history", sessionID: session.id })
      return
    }

    const model = chooseModel(current().model, info)
    if (!model) {
      log("warn", "generation skipped", { reason: "no model selected", sessionID: session.id })
      return
    }
    const prompt = buildPrompt(messages, contextMessages)
    const usageDate = recordRequest(options.usageStore, prompt)
    const result = await client.experimental.generate.text({ prompt, model })
    const payload = result && result.data && typeof result.data.text === "string" ? result.data : result
    recordResponse(options.usageStore, usageDate, payload && payload.text)
    if (tokenFor(key) !== token) {
      log("info", "generation discarded", { reason: "session became busy", sessionID: session.id })
      return
    }
    // Record only completed requests: a rejected request must be retryable.
    generated.set(key, lastAssistant.id)
    const text = parseSuggestion(payload && payload.text)
    if (!text) {
      log("info", "generation completed without suggestion", { sessionID: session.id })
      return
    }
    suggestions.set(key, { text, messageID: lastAssistant.id })
    if (options.events) {
      options.events.emit("suggestion.created", {
        session,
        suggestion: {
          text,
          messageID: lastAssistant.id,
          createdAt: new Date().toISOString(),
        },
      })
    } else {
      saveHistory(historyStore, {
        text,
        messageID: lastAssistant.id,
        createdAt: new Date().toISOString(),
      })
    }
    bumpVersion()
    log("info", "suggestion ready", { sessionID: session.id, suggestionLength: text.length })
  }

  const onIdle = (server, sessionID, eventType) => {
    if (!current().enabled) {
      report({ state: "ignored", reason: "predictions disabled", sessionID })
      log("info", "idle event ignored", { reason: "predictions disabled", sessionID })
      return
    }
    const routed = ctx.sessions.current()
    if (!routed || routed.id !== sessionID) {
      report({ state: "ignored", reason: "session is not current", sessionID, currentSessionID: routed && routed.id })
      log("info", "idle event ignored", {
        reason: "session is not current",
        sessionID,
        currentSessionID: routed && routed.id,
      })
      return
    }
    const screen = ctx.screen && ctx.screen.current ? ctx.screen.current() : undefined
    if (!screen) {
      report({ state: "ignored", reason: "no active screen", sessionID })
      log("info", "idle event ignored", { reason: "no active screen", sessionID })
      return
    }
    const composerLength = screen.composer.text().trim().length
    if (composerLength) {
      report({ state: "ignored", reason: "composer is not empty", sessionID, composerLength })
      log("info", "idle event ignored", { reason: "composer is not empty", sessionID, composerLength })
      return
    }
    const key = `${server.id}\n${sessionID}`
    if (running.has(key)) {
      report({ state: "ignored", reason: "generation already running", sessionID })
      log("info", "idle event ignored", { reason: "generation already running", sessionID })
      return
    }
    if (options.diagnosticsOnly) {
      const text = ctx.t("diagnostics.pill")
      suggestions.set(key, { text, test: true, messageID: eventType })
      bumpVersion()
      report({ state: "idle captured", eventType, sessionID, aiCall: "disabled", testPill: "shown" })
      log("info", "idle captured; AI call disabled", { eventType, sessionID })
      return
    }
    report({ state: "accepted", sessionID })
    log("info", "idle event accepted", { sessionID })
    const token = tokenFor(key)
    running.add(key)
      void generate(server, routed, key, token)
      .catch((error) => {
        const code = safeErrorCode(error)
        report({ state: "failed", sessionID, errorCode: code })
        log("warn", "generation failed", { sessionID, errorCode: code })
      })
      .finally(() => running.delete(key))
  }

  const onEvent = (server, event) => {
    // OpenCode's event envelope uses `properties`; keep `data` compatibility
    // for runtimes that wrap the payload under that key.
    const payload = event && (event.properties || event.data)
    const sessionID = payload && payload.sessionID
    if (!sessionID) {
      report({ state: "event ignored", reason: "missing sessionID", type: event && event.type })
      log("info", "session event ignored", { type: event && event.type, reason: "missing sessionID" })
      return
    }
    const status = event.type === "session.status" && payload.status ? payload.status.type : undefined
    report({ state: "event received", type: event.type, status, sessionID })
    log("info", "session event received", { type: event.type, status, sessionID })
    const key = `${server.id}\n${sessionID}`
    if (event.type === "session.status" && payload.status) {
      if (payload.status.type === "busy") {
        invalidate(key)
        return
      }
      if (payload.status.type === "idle") {
        onIdle(server, sessionID, event.type)
        return
      }
    }
    if (event.type === "session.execution.started") {
      invalidate(key)
      return
    }
    if (event.type === "session.execution.succeeded") {
      onIdle(server, sessionID, event.type)
      return
    }
    if (event.type === "session.idle") onIdle(server, sessionID, event.type)
  }

  const accept = (session, screen) => {
    const entry = suggestions.get(session.key)
    if (!entry) return
    screen.composer.insert(`${entry.text} `)
    screen.composer.focus()
    suggestions.delete(session.key)
    bumpVersion()
  }

  const show = (input) => {
    version()
    if (!current().enabled) return undefined
    const entry = suggestions.get(input.session.key)
    if (!entry) return undefined
    if (input.screen.composer.text().trim()) return undefined
    return {
      label: entry.text,
      title: entry.test ? ctx.t("diagnostics.pill.title") : ctx.t("pill.title"),
      icon: "prompt",
      run: () => {
        if (entry.test) {
          suggestions.delete(input.session.key)
          bumpVersion()
          return
        }
        accept(input.session, input.screen)
      },
    }
  }

  return { onEvent, show, accept, invalidate }
}
module.exports = { eventStreamOf, normalizeEvent, createEngine }
