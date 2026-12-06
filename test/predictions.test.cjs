const assert = require("node:assert")
const Module = require("node:module")

const gui = {
  Plugin: { define: (definition) => definition },
  Ipc: { define: (definition) => definition },
  ComposerPill: { kind: "composer-pill" },
  Panel: { kind: "panel" },
  MenuItem: { kind: "menu-item" },
  SettingsPage: { kind: "settings-page" },
  Command: { kind: "command" },
}
let activeEffect
const runEffect = (fn) => {
  const run = () => {
    const previous = activeEffect
    activeEffect = run
    try {
      fn()
    } finally {
      activeEffect = previous
    }
  }
  run()
  return run
}
const effect = {
  Schema: {
    String: { kind: "string" },
    Boolean: { kind: "boolean" },
    Number: { kind: "number" },
    Struct: (fields) => ({ kind: "struct", fields }),
    Array: (item) => ({ kind: "array", item }),
  },
}
class TestNode {
  constructor(tagName) {
    this.tagName = tagName
    this.children = []
    this.attrs = {}
    this.listeners = {}
    this.style = { cssText: "" }
  }
  append(node) {
    this.children.push(node)
  }
  replaceChildren(...nodes) {
    this.children = nodes
  }
  addEventListener(type, handler) {
    this.listeners[type] = handler
  }
  setAttribute(name, value) {
    this.attrs[name] = value
  }
}
global.document = { createElement: (tagName) => new TestNode(tagName) }
const solid = {
  createSignal: (value) => {
    let current = value
    const subscribers = new Set()
    return [
      () => {
        if (activeEffect) subscribers.add(activeEffect)
        return current
      },
      (next) => {
        current = typeof next === "function" ? next(current) : next
        for (const subscriber of [...subscribers]) subscriber()
      },
    ]
  },
  createEffect: runEffect,
  onCleanup: () => {},
}
const loads = Module._load
Module._load = function (request, parent, isMain) {
  if (request === "@opencode/plugin/gui") return gui
  if (request === "effect") return effect
  if (request === "solid-js") return solid
  return loads.call(this, request, parent, isMain)
}

const pluginBundle = require("../gui-experimental.cjs")
const plugin = pluginBundle.default || pluginBundle
assert.strictEqual(plugin.default, plugin, "the compatibility entry preserves the default export")
assert.strictEqual(plugin.__esModule, true, "the compatibility entry preserves the ES module marker")
assert.ok(plugin.__test, "the compatibility entry forwards the test surface")
const {
  buildPrompt,
  parseSuggestion,
  chooseModel,
  eventStreamOf,
  normalizeEvent,
  historyFor,
  createDiskHistoryStore,
  historyPayload,
  historyIdentity,
  safeErrorCode,
  saveHistory,
  clearHistory,
  createHistoryStoreFor,
  createInternalEventBus,
  registerHistoryPersistence,
  renderHistoryPanel,
  createEngine,
  dateKey,
  estimateTokens,
  recordRequest,
  recordResponse,
  summarizeUsage,
  weekStartKey,
} = plugin.__test

const sunday = new Date(2026, 2, 8, 12)
const usageDays = [
  { date: "2026-03-01", requests: 9, inputTokens: 90, outputTokens: 90 },
  { date: "2026-03-02", requests: 2, inputTokens: 20, outputTokens: 8 },
  { date: "2026-03-08", requests: 1, inputTokens: 12, outputTokens: 4 },
  { date: "2026-03-09", requests: 7, inputTokens: 70, outputTokens: 70 },
]
assert.strictEqual(dateKey(sunday), "2026-03-08")
assert.strictEqual(weekStartKey(sunday), "2026-03-02", "week starts on Monday in local time")
assert.strictEqual(estimateTokens("12345"), 2, "token totals are explicitly an approximate chars-per-four estimate")
assert.deepStrictEqual(summarizeUsage(usageDays, "day", sunday), {
  requests: 1,
  inputTokens: 12,
  outputTokens: 4,
  totalTokens: 16,
})
assert.deepStrictEqual(summarizeUsage(usageDays, "week", sunday), {
  requests: 3,
  inputTokens: 32,
  outputTokens: 12,
  totalTokens: 44,
}, "weekly summaries include Monday through the current local day only")
const usageStoreForTest = {
  value: { days: [] },
  update(mutate) {
    const draft = structuredClone(this.value)
    mutate(draft)
    this.value = draft
  },
}
const usageDate = recordRequest(usageStoreForTest, "12345678", sunday)
recordResponse(usageStoreForTest, usageDate, "abcd", sunday)
assert.deepStrictEqual(usageStoreForTest.value.days, [{
  date: "2026-03-08",
  requests: 1,
  inputTokens: 2,
  outputTokens: 1,
}], "request and response estimates are stored in the local daily bucket")
const retentionStore = {
  value: {
    days: [
      { date: "2026-02-28", requests: 1, inputTokens: 1, outputTokens: 1 },
      { date: "2026-03-01", requests: 1, inputTokens: 1, outputTokens: 1 },
    ],
  },
  update(mutate) {
    const draft = structuredClone(this.value)
    mutate(draft)
    this.value = draft
  },
}
recordRequest(retentionStore, "", sunday)
assert.deepStrictEqual(retentionStore.value.days.map((day) => day.date), ["2026-03-01", "2026-03-08"], "the store keeps the current day plus the prior seven days")
assert.doesNotThrow(() => recordRequest({ update() { throw new Error("storage unavailable") } }, "prompt", sunday), "usage storage failures must not break predictions")
assert.strictEqual(plugin.stores.usage.scope, "global", "usage aggregates persist across sessions and windows")

assert.strictEqual(parseSuggestion('  "Сделай diff"\n'), "Сделай diff")
assert.strictEqual(parseSuggestion("null"), "")
assert.strictEqual(parseSuggestion("Первая строка\nВторая"), "Первая строка")
assert.strictEqual(parseSuggestion("x".repeat(300)).length, 240)

const messages = [
  { type: "user", text: "Проверь плагин" },
  {
    type: "assistant",
    content: [
      { type: "text", text: "Плагин проверен, тесты проходят." },
      { type: "tool", name: "shell" },
    ],
  },
]
const prompt = buildPrompt(messages)
assert.ok(buildPrompt(messages, 1).includes("Плагин проверен"))
assert.ok(!buildPrompt(messages, 1).includes("Проверь плагин"), "configured message count bounds prompt history")
assert.ok(buildPrompt(messages, 1000).includes("Проверь плагин"), "oversized values remain safely capped")
assert.ok(prompt.includes("app-generated request"))
assert.ok(prompt.includes("Проверь плагин"))
assert.ok(prompt.includes("Плагин проверен"))
assert.ok(prompt.includes("Tools: shell"))

assert.deepStrictEqual(chooseModel("deepseek/flash", { model: { providerID: "x", id: "y" } }), {
  providerID: "deepseek",
  id: "flash",
})
assert.deepStrictEqual(chooseModel("", { model: { providerID: "x", id: "y" } }), { providerID: "x", id: "y" })
assert.deepStrictEqual(chooseModel("", { model: { providerID: "x", id: "y", variant: "default" } }), {
  providerID: "x",
  id: "y",
})
assert.strictEqual(chooseModel("", {}), undefined)
assert.strictEqual(safeErrorCode(Object.assign(new Error("sensitive provider response"), { code: "ETIMEDOUT" })), "ETIMEDOUT")
assert.strictEqual(safeErrorCode(new Error("sensitive provider response")), "unknown")
const asyncEvents = {
  async *[Symbol.asyncIterator]() {
    yield { type: "session.idle" }
  },
}
assert.strictEqual(eventStreamOf({ stream: asyncEvents }), asyncEvents, "SDK SSE result streams must be unwrapped")
assert.strictEqual(eventStreamOf(asyncEvents), asyncEvents, "direct async iterables must remain supported")
assert.throws(() => eventStreamOf({}), /async event stream/, "invalid event stream results must fail visibly")
assert.deepStrictEqual(
  normalizeEvent({ event: "message", data: JSON.stringify({ type: "session.idle", properties: { sessionID: "ses" } }) }),
  { type: "session.idle", properties: { sessionID: "ses" } },
  "SSE message envelopes must be normalized",
)
const makeHistoryStore = () => ({
  value: { items: [] },
  update(mutate) {
    const draft = { items: [...this.value.items] }
    mutate(draft)
    this.value = draft
  },
})
const durableHistory = makeHistoryStore()
const isolatedHistory = makeHistoryStore()
for (let index = 0; index < 23; index += 1) {
  saveHistory(durableHistory, {
    text: `suggestion-${index}`,
    messageID: `message-${index}`,
    createdAt: `time-${index}`,
  })
}
assert.strictEqual(historyFor(durableHistory).length, 20, "history is capped at 20 per session")
assert.strictEqual(historyFor(durableHistory)[0].text, "suggestion-3", "history keeps the newest 20")
assert.deepStrictEqual(historyFor(isolatedHistory), [], "separate session stores remain isolated")
assert.strictEqual(saveHistory({ value: { items: [] }, update() { throw new Error("storage unavailable") } }, {
  text: "not logged",
  messageID: "failure",
  createdAt: "time",
}).status, "failed", "write exceptions are reported as failed saves")
const storeLookups = []
const cachedHistoryStoreFor = createHistoryStoreFor({
  storage: {
    store(name, options) {
      const store = makeHistoryStore()
      storeLookups.push({ name, options, store })
      return store
    },
  },
})
const sessionRef = { key: "sidecar\nses", id: "ses" }
assert.strictEqual(cachedHistoryStoreFor(sessionRef), cachedHistoryStoreFor({ ...sessionRef }), "the same session key reuses its store handle")
assert.strictEqual(cachedHistoryStoreFor({ key: "sidecar\nother", id: "other" }) === cachedHistoryStoreFor(sessionRef), false)
assert.strictEqual(storeLookups.length, 2, "one store handle is created per session key")
assert.deepStrictEqual(storeLookups[0].options.scope, { session: sessionRef })
cachedHistoryStoreFor.clear()
const panelInserted = []
const panelEvents = createInternalEventBus()
const panel = renderHistoryPanel(
  { t: (key) => key },
  () => durableHistory,
  (key) => assert.strictEqual(key, "sidecar\nses"),
  panelEvents,
  {
    session: { key: "sidecar\nses" },
    screen: { composer: { insert: (text) => panelInserted.push(text), focus: () => panelInserted.push("focus") } },
  },
)
assert.strictEqual(panel.children.length, 22, "the panel shows a header, usage summary, and all 20 saved suggestions")
assert.ok(panel.children[2].children[0].textContent === "suggestion-22", "the newest suggestion appears first")
panel.children[2].children[1].listeners.click()
assert.deepStrictEqual(panelInserted, ["suggestion-22 ", "focus"], "the panel can insert a full saved suggestion")
saveHistory(durableHistory, { text: "new event suggestion", messageID: "new-event", createdAt: "later" })
panelEvents.emit("suggestion.history.updated", { sessionKey: "sidecar\nses", status: "stored", count: 20 })
assert.strictEqual(panel.children[2].textContent, "panel.saved", "an internal history event refreshes the panel status")
assert.strictEqual(panel.children[3].children[0].textContent, "new event suggestion", "an internal history event refreshes the list")
panel.children[0].children[1].listeners.click()
assert.deepStrictEqual(historyFor(durableHistory), [], "clear history removes the current session's suggestions")
const failedEvents = createInternalEventBus()
let failedOutcome
let failedReport
registerHistoryPersistence(
  failedEvents,
  () => ({ value: { items: [] }, update() { throw new Error("storage unavailable") } }),
  (value) => {
    failedReport = value
  },
  () => {},
)
failedEvents.on("suggestion.history.updated", (value) => {
  failedOutcome = value
})
failedEvents.emit("suggestion.created", {
  session: { key: "sidecar\nfailed", id: "failed" },
  suggestion: { text: "must not be logged", messageID: "failed-message", createdAt: "time" },
})
assert.strictEqual(failedOutcome.status, "failed", "write failures are published to the history panel")
assert.strictEqual(failedReport.state, "history save failed", "write failures are visible in diagnostics")

;(async () => {
  let generateCalls = 0
  let generatedPrompt
  const inserted = []
  const logged = []
  let focused = 0
  const session = { id: "ses", key: "sidecar\nses" }
  let assistantID = "msg-2"
  let messageListRequest
  const recentMessages = Array.from({ length: 20 }, (_, index) => {
    const ordinal = 20 - index
    return ordinal === 20
      ? { type: "assistant", id: assistantID, content: [{ type: "text", text: "Самый новый ответ" }] }
      : { type: ordinal % 2 ? "user" : "assistant", id: `msg-${ordinal}`, text: `Сообщение-${ordinal}`, content: [{ type: "text", text: `Ответ-${ordinal}` }] }
  })
  const screen = {
    composer: {
      text: () => "",
      insert: (text) => inserted.push(text),
      focus: () => {
        focused += 1
      },
    },
  }
  const client = {
    session: {
      get: async () => ({ id: "ses", model: { providerID: "deepseek", id: "flash" } }),
    },
    message: {
      list: async (request) => {
        messageListRequest = request
        return { data: [{ ...recentMessages[0], id: assistantID }, ...recentMessages.slice(1)] }
      },
    },
    experimental: {
      generate: {
        text: async ({ prompt: value }) => {
          generateCalls += 1
          generatedPrompt = value
          return { text: "Добавь тест" }
        },
      },
    },
  }
  const store = { value: { enabled: true, model: "", contextMessages: 20 }, set(next) { store.value = next } }
  const generatedHistory = makeHistoryStore()
  const ctx = {
    t: (key) => key,
    log: { write: (...args) => logged.push(args) },
    stores: { settings: store },
    sessions: { current: () => session },
    screen: { current: () => screen },
  }
  const historyUpdates = []
  const events = createInternalEventBus()
  events.on("suggestion.history.updated", (outcome) => historyUpdates.push(outcome))
  registerHistoryPersistence(events, () => generatedHistory, () => {}, (...args) => logged.push(args))
  const engineReports = []
  const usageStore = {
    value: { days: [] },
    update(mutate) {
      const draft = structuredClone(this.value)
      mutate(draft)
      this.value = draft
    },
  }
  const engine = createEngine(ctx, store, (value) => engineReports.push(value), { historyStoreFor: () => generatedHistory, events, usageStore })
  const server = { id: "sidecar", client }

  engine.onEvent(server, { type: "session.idle", properties: { sessionID: "ses" } })
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.strictEqual(generateCalls, 1, "the suggestion is generated once")
  assert.strictEqual(messageListRequest.limit, 20, "message API fetches the configured context window")
  assert.ok(generatedPrompt.includes("Сообщение-1"), "the oldest selected context message reaches the model")
  assert.ok(generatedPrompt.includes("Самый новый ответ"), "the newest selected context message reaches the model")
  assert.ok(generatedPrompt.indexOf("Сообщение-1") < generatedPrompt.indexOf("Ответ-2"), "descending API results are reversed into chronology")
  assert.ok(usageStore.value.days.length)
  assert.strictEqual(historyFor(generatedHistory).length, 1, "generated suggestions are persisted")
  assert.strictEqual(historyUpdates[0].status, "stored", "generated suggestions publish a successful history update")
  assert.strictEqual(summarizeUsage(usageStore.value.days, "day").requests, 1, "a model call is recorded as a request")
  assert.ok(summarizeUsage(usageStore.value.days, "day").inputTokens > 0, "the submitted prompt contributes estimated input tokens")
  assert.strictEqual(summarizeUsage(usageStore.value.days, "day").outputTokens, estimateTokens("Добавь тест"), "returned text contributes estimated output tokens")
  assert.ok(!JSON.stringify(logged).includes("Добавь тест"), "history diagnostics must not log suggestion text")

  const view = engine.show({ session, screen })
  assert.ok(view, "the pill must be shown")
  assert.strictEqual(view.label, "Добавь тест")
  view.run()
  assert.deepStrictEqual(inserted, ["Добавь тест "])
  assert.strictEqual(focused, 1)
  assert.strictEqual(engine.show({ session, screen }), undefined, "the suggestion is consumed")

  engine.onEvent(server, { type: "session.idle", data: { sessionID: "ses" } })
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.strictEqual(generateCalls, 1, "the same assistant message does not regenerate")

  store.set({ enabled: false, model: "" })
  assert.strictEqual(engine.show({ session, screen }), undefined, "disabled predictions must hide the pill")

  assistantID = "msg-3"
  let retryCalls = 0
  client.experimental.generate.text = async () => {
    retryCalls += 1
    if (retryCalls === 1) throw new Error("sensitive provider response containing request details")
    return { text: "Повтори проверку" }
  }
  store.set({ enabled: true, model: "" })
  engine.onEvent(server, { type: "session.status", properties: { sessionID: "ses", status: { type: "busy" } } })
  engine.onEvent(server, { type: "session.idle", properties: { sessionID: "ses" } })
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.strictEqual(retryCalls, 1, "the first generation attempt should fail")
  assert.ok(logged.some((entry) => entry[0] === "warn" && entry[1].includes("generation failed") && entry[2].errorCode === "unknown"), "generation failures are logged without raw error text")
  assert.ok(!JSON.stringify(logged).includes("sensitive provider response"), "provider exception text is not logged")
  assert.ok(!JSON.stringify(engineReports).includes("sensitive provider response"), "provider exception text is not exposed in diagnostics")

  engine.onEvent(server, { type: "session.idle", properties: { sessionID: "ses" } })
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.strictEqual(retryCalls, 2, "a failed generation must be retried for the same assistant message")
  assert.strictEqual(engine.show({ session, screen }).label, "Повтори проверку")
  engine.onEvent(server, { type: "session.execution.started", properties: { sessionID: "ses" } })
  assert.strictEqual(engine.show({ session, screen }), undefined, "a new execution must hide the stale suggestion")

  let idleDiagnostic
  const eventOnlyEngine = createEngine(ctx, store, (value) => {
    idleDiagnostic = value
  }, { diagnosticsOnly: true })
  const callsBeforeEventOnly = retryCalls
  eventOnlyEngine.onEvent(server, { type: "session.execution.succeeded", properties: { sessionID: "ses" } })
  assert.strictEqual(retryCalls, callsBeforeEventOnly, "event-only mode must not call the model")
  assert.strictEqual(idleDiagnostic.state, "idle captured")
  assert.strictEqual(idleDiagnostic.eventType, "session.execution.succeeded")
  const testPill = eventOnlyEngine.show({ session, screen })
  assert.strictEqual(testPill.label, "diagnostics.pill")
  testPill.run()
  assert.deepStrictEqual(inserted, ["Добавь тест "], "dismissing the diagnostic pill must not alter the composer")
  assert.strictEqual(eventOnlyEngine.show({ session, screen }), undefined, "the diagnostic pill is one-shot")

  const contributions = []
  let historyStoreLookups = 0
  const appUsageStore = { value: { days: usageStore.value.days }, update(mutate) { mutate(this.value) } }
  plugin.setup({
    stores: { settings: store, usage: appUsageStore },
    t: (key) => key,
    log: { write: (...args) => logged.push(args) },
    servers: { list: () => [], get: () => undefined },
    sessions: { current: () => session, list: () => [session] },
    layout: { side: { opened: () => false, toggle() {} }, open() {} },
    main: () => ({ read: async () => JSON.stringify({ status: "stored", items: [] }), append: async () => JSON.stringify({ status: "stored", items: [] }), clear: async () => JSON.stringify({ status: "stored", items: [] }) }),
    add: (registry, item) => contributions.push({ registry, item: typeof item === "function" ? item() : item }),
  })
  const panelContribution = contributions.find((item) => item.registry === gui.Panel)
  assert.ok(panelContribution, "the plugin contributes a right-side history panel")
  assert.strictEqual(panelContribution.item.region, "side")
  assert.strictEqual(panelContribution.item.width, undefined, "the panel does not force a fixed width")
  const sidebarView = panelContribution.item.render({ session, screen })
  assert.ok(sidebarView, "the side panel renders the persisted per-session suggestions")
  const usageSection = sidebarView.children[1]
  assert.ok(usageSection, "the panel shows prediction usage before history")
  const periodGroup = usageSection.children[0].children[1]
  assert.strictEqual(periodGroup.attrs.role, "group")
  assert.strictEqual(periodGroup.children[0].attrs["aria-pressed"], "true", "daily usage is selected initially")
  periodGroup.children[1].listeners.click()
  const updatedPeriodGroup = sidebarView.children[1].children[0].children[1]
  assert.strictEqual(updatedPeriodGroup.children[1].attrs["aria-pressed"], "true", "the weekly toggle updates the selected period")
  panelContribution.item.render({ session, screen })
  const menuContribution = contributions.find((item) => item.registry === gui.MenuItem)
  assert.ok(menuContribution, "the panel has a session-panel launcher")

  const fs = require("node:fs/promises")
  const path = require("node:path")
  const os = require("node:os")
  const projectDir = await fs.mkdtemp(path.join(os.tmpdir(), "predictions-history-"))
  assert.deepStrictEqual(
    historyIdentity({ key: "server-from-key\nsession-from-key", id: "session-from-key", directory: projectDir }),
    { serverID: "server-from-key", sessionID: "session-from-key" },
    "session keys provide the server identity without accepting a project path",
  )
  try {
    const diskSessions = new Map()
    const disk = createDiskHistoryStore(fs, path, undefined, async (serverID, sessionID) => {
      const session = diskSessions.get(`${serverID}\n${sessionID}`)
      return session && { id: sessionID, directory: session.directory }
    })
    const diskSession = { id: "session-a", server: { id: "sidecar" }, directory: projectDir }
    diskSessions.set("sidecar\nsession-a", diskSession)
    for (let index = 0; index < 23; index += 1) {
      const result = JSON.parse(await disk.append(JSON.stringify({
        ...JSON.parse(historyPayload(diskSession)),
        item: { text: `item-${index}`, messageID: `message-${index}`, createdAt: "now" },
      })))
      assert.strictEqual(result.status, "stored")
    }
    const loaded = JSON.parse(await disk.read(historyPayload(diskSession)))
    assert.strictEqual(loaded.items.length, 20, "disk history retains only the newest 20 records")
    assert.strictEqual(loaded.items[0].text, "item-3")
    const historyDirectory = path.join(projectDir, ".opencode", "predictions-history")
    const historyFiles = await fs.readdir(historyDirectory)
    assert.strictEqual(historyFiles.length, 1, "one hashed file is written for the session")
    const historyStat = await fs.stat(path.join(historyDirectory, historyFiles[0]))
    assert.strictEqual(historyStat.mode & 0o077, 0, "history files are not accessible to group or other users")
    if (process.platform !== "win32") {
      const digest = require("node:crypto").createHash("sha256").update("sidecar\0session-a").digest("hex")
      const historyFile = path.join(historyDirectory, `${digest}.json`)
      await fs.chmod(historyFile, 0o644)
      try {
        assert.strictEqual(JSON.parse(await disk.read(historyPayload(diskSession))).status, "failed", "permissive existing files are rejected")
        assert.strictEqual(JSON.parse(await disk.clear(historyPayload(diskSession))).status, "failed", "clear rejects permissive files")
      } finally {
        await fs.chmod(historyFile, 0o600)
      }
    }
    const other = { ...diskSession, id: "session-b" }
    diskSessions.set("sidecar\nsession-b", other)
    assert.deepStrictEqual(JSON.parse(await disk.read(historyPayload(other))).items, [], "disk history is isolated by session")
    assert.strictEqual(JSON.parse(await disk.read(JSON.stringify({ serverID: "sidecar", sessionID: "unknown" }))).status, "failed")
    assert.strictEqual(JSON.parse(await disk.clear(historyPayload(diskSession))).status, "stored")
    assert.deepStrictEqual(JSON.parse(await disk.read(historyPayload(diskSession))).items, [])
    const invalid = await disk.append(JSON.stringify({
      ...JSON.parse(historyPayload(diskSession)),
      item: { text: "x".repeat(241), messageID: "oversized", createdAt: "now" },
    }))
    assert.strictEqual(JSON.parse(invalid).status, "failed", "invalid oversized records are rejected")
    const forgedPath = JSON.parse(historyPayload(diskSession))
    forgedPath.projectDir = os.tmpdir()
    assert.strictEqual(JSON.parse(await disk.append(JSON.stringify({
      ...forgedPath,
      item: { text: "forged", messageID: "forged", createdAt: "now" },
    }))).status, "failed", "renderer-supplied project paths are rejected")
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "predictions-outside-"))
    try {
      const symlinkProject = path.join(projectDir, "symlink-project")
      await fs.mkdir(symlinkProject)
      await fs.symlink(outsideDir, path.join(symlinkProject, ".opencode"))
      const symlinkSession = { id: "symlink-session", server: { id: "sidecar" }, directory: symlinkProject }
      diskSessions.set("sidecar\nsymlink-session", symlinkSession)
      assert.strictEqual(JSON.parse(await disk.append(JSON.stringify({
        ...JSON.parse(historyPayload(symlinkSession)),
        item: { text: "symlink", messageID: "symlink", createdAt: "now" },
      }))).status, "failed", "symlinked project storage directories are rejected")
      assert.deepStrictEqual(await fs.readdir(outsideDir), [], "a rejected symlink does not create outside files")
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true })
    }
  } finally {
    await fs.rm(projectDir, { recursive: true, force: true })
  }

  console.log("OK opencode-predictions")
})().catch((error) => {
  console.error("[FAIL]", error)
  process.exit(1)
})
