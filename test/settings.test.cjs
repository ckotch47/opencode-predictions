const assert = require("node:assert")
const Module = require("node:module")

class Node {
  constructor(tag) {
    this.tagName = tag
    this.children = []
    this.textContent = ""
    this.style = { cssText: "" }
    this.attrs = {}
    this.listeners = {}
    this.value = ""
    this.checked = false
    this.disabled = false
    this.parent = undefined
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node === undefined || node === null) continue
      this.children.push(node)
      node.parent = this
    }
  }
  replaceChildren(...nodes) {
    this.children = []
    this.append(...nodes)
  }
  addEventListener(type, handler) {
    if (!this.listeners[type]) this.listeners[type] = []
    this.listeners[type].push(handler)
  }
  setAttribute(name, value) {
    this.attrs[name] = value
  }
  getAttribute(name) {
    return this.attrs[name]
  }
  removeAttribute(name) {
    delete this.attrs[name]
  }
  click() {
    for (const handler of this.listeners.click || []) handler({ target: this, type: "click" })
  }
  focus() {
    document.activeElement = this
  }
  remove() {
    if (!this.parent) return
    const index = this.parent.children.indexOf(this)
    if (index >= 0) this.parent.children.splice(index, 1)
  }
  contains(node) {
    let current = node
    while (current) {
      if (current === this) return true
      current = current.parent
    }
    return false
  }
  getBoundingClientRect() {
    return { top: 40, bottom: 70, left: 100, right: 400, width: 300, height: 30 }
  }
}

const document = {
  createElement: (tag) => new Node(tag),
  createTextNode: (text) => ({ tagName: "#text", textContent: String(text), children: [] }),
  body: new Node("body"),
  listeners: {},
  addEventListener(type, handler) {
    if (!this.listeners[type]) this.listeners[type] = []
    this.listeners[type].push(handler)
  },
  removeEventListener(type, handler) {
    this.listeners[type] = (this.listeners[type] || []).filter((item) => item !== handler)
  },
}
global.document = document
global.window = { innerWidth: 1200 }

const gui = {
  Plugin: { define: (definition) => definition },
  ComposerPill: { kind: "composer-pill" },
  SettingsPage: { kind: "settings-page" },
  Command: { kind: "command" },
}
const cleanups = []
const effect = {
  Schema: {
    String: { kind: "string" },
    Boolean: { kind: "boolean" },
    Number: { kind: "number" },
    Struct: (fields) => ({ kind: "struct", fields }),
    Array: (item) => ({ kind: "array", item }),
  },
}
const solid = {
  createSignal: (value) => {
    let current = value
    return [() => current, (next) => (current = typeof next === "function" ? next(current) : next)]
  },
  createEffect: (fn) => fn(),
  onCleanup: (fn) => cleanups.push(fn),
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
const messages = plugin.i18n.ru
const t = (key) => messages[key] || key
const { dateKey } = plugin.__test

const textOf = (node) => {
  if (!node || typeof node === "string") return String(node || "")
  return `${node.textContent || ""}${(node.children || []).map(textOf).join("")}`
}
const walk = (node, visit) => {
  visit(node)
  for (const child of node && node.children ? node.children : []) {
    if (child && child.children) walk(child, visit)
  }
}
const clickable = (root, text) => {
  let found
  walk(root, (node) => {
    if (node.listeners && node.listeners.click && textOf(node).includes(text)) found = node
  })
  return found
}
const input = (root, placeholder) => {
  let found
  walk(root, (node) => {
    if (node.tagName === "input" && node.attrs.placeholder === placeholder) found = node
  })
  return found
}

const models = [
  { id: "flash", providerID: "deepseek", name: "Flash", type: "chat", enabled: true },
  { id: "haiku", providerID: "anthropic", name: "Haiku", type: "chat", enabled: true },
]
const server = {
  builtin: true,
  client: { model: { list: async () => ({ data: models }) }, provider: { list: async () => ({ data: [] }) } },
}
const ctx = {
  t,
  servers: { list: () => ["sidecar"], get: () => server },
  ui: {
    SettingsLayout: (props) => ({ kind: "layout", props }),
    SettingsSection: (props) => ({ kind: "section", props }),
    SettingsRow: (props) => ({ kind: "row", props }),
    Switch: (props) => ({ kind: "switch", props }),
  },
}
const store = {
  value: { enabled: true, model: "" },
  set(next) {
    store.value = next
  },
}
const usageStore = {
  value: { days: [{ date: dateKey(new Date()), requests: 4, inputTokens: 120, outputTokens: 32 }] },
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

;(async () => {
  const page = plugin.__test.renderSettings(ctx, store, () => ({
    setup: "started",
    serverIDs: ["sidecar"],
    streams: { sidecar: { state: "receiving events", eventCount: 1 } },
    lastEvent: { type: "session.idle" },
    lastDecision: { state: "accepted" },
  }), usageStore)
  assert.strictEqual(page.kind, "layout")
  const rows = page.props.children.props.children
  assert.strictEqual(rows.length, 6)

  const toggle = rows[0].props.children
  assert.strictEqual(toggle.kind, "switch")
  toggle.props.onChange(false)
  assert.strictEqual(store.value.enabled, false)
  toggle.props.onChange(true)
  assert.strictEqual(store.value.enabled, true)

  const providerRoot = rows[1].props.children
  const modelRoot = rows[2].props.children
  assert.strictEqual(rows[4].props.id, "prediction.usage")
  assert.strictEqual(rows[4].props.title, "Статистика")
  assert.ok(textOf(rows[4].props.children).includes("4"), "the settings page shows the overall Predictions request count")
  assert.ok(textOf(rows[4].props.children).includes("~152"), "the settings page labels approximate token usage")
  assert.ok(textOf(rows[4].props.children).includes("Сегодня"), "the settings page includes the day/week selector")
  assert.strictEqual(rows[3].props.id, "prediction.context")
  const contextInput = rows[3].props.children
  assert.strictEqual(contextInput.attrs.value, "10", "the default context is ten messages")
  contextInput.listeners.change[0]({ currentTarget: { value: "500" } })
  assert.strictEqual(store.value.contextMessages, 50, "context setting is clamped to the safe maximum")
  assert.ok(textOf(rows[5].props.children).includes("receiving events"), "the diagnostics row remains available after usage")
  const providerTrigger = providerRoot.children[0]
  const modelTrigger = modelRoot.children[0]

  await sleep(20)
  assert.ok(textOf(providerRoot).includes("Как модель сессии"), `the provider list is missing: ${textOf(providerRoot)}`)
  assert.strictEqual(modelTrigger.disabled, true, "the model select starts disabled")
  assert.strictEqual(providerTrigger.attrs["aria-haspopup"], "listbox")
  assert.match(providerTrigger.className, /gap-2/)
  assert.match(providerTrigger.className, /focus-visible:outline-v2-border-border-focus/)

  for (const handler of providerTrigger.listeners.click) handler()
  const providerMenu = document.body.children[document.body.children.length - 1]
  const providerSearch = input(providerMenu, "Поиск провайдера")
  assert.ok(providerSearch, "the provider search input is missing")
  assert.strictEqual(providerSearch.attrs.role, "combobox")
  assert.strictEqual(providerSearch.attrs["aria-controls"], providerMenu.children[1].id)
  providerSearch.value = "deep"
  for (const handler of providerSearch.listeners.input || []) handler()
  for (const handler of providerSearch.listeners.input || []) handler()
  const providerOption = clickable(providerMenu, "deepseek")
  assert.ok(providerOption, `the filtered provider is missing: ${textOf(providerMenu)}`)
  assert.strictEqual(providerOption.attrs.role, "option")
  assert.match(providerOption.className, /rounded-\[6px\]/)
  assert.match(providerOption.className, /focus-visible:outline-v2-border-border-focus/)
  assert.match(providerSearch.style.cssText, /border-radius: 6px/)
  for (const handler of providerSearch.listeners.focus || []) handler()
  assert.strictEqual(providerSearch.style.outline, "2px solid var(--v2-border-border-focus)")
  for (const handler of providerSearch.listeners.blur || []) handler()
  assert.strictEqual(providerSearch.style.outline, "")
  providerSearch.listeners.keydown[0]({ key: "ArrowDown", preventDefault() {} })
  assert.strictEqual(providerSearch.attrs["aria-activedescendant"], providerOption.id)
  providerSearch.listeners.keydown[0]({ key: "Enter", preventDefault() {} })

  assert.ok(!document.body.children.includes(providerMenu), "the provider menu must close after selection")
  assert.strictEqual(document.listeners.mousedown.length, 0, "selection removes outside listeners")
  assert.strictEqual(document.activeElement, providerTrigger, "selection restores focus to its trigger")
  assert.strictEqual(modelTrigger.disabled, false, "the model select enables after a provider")

  for (const handler of modelTrigger.listeners.click) handler()
  const modelMenu = document.body.children[document.body.children.length - 1]
  const modelSearch = input(modelMenu, "Поиск модели")
  assert.ok(modelSearch, "the model search input is missing")
  assert.notStrictEqual(providerMenu.children[1].id, modelMenu.children[1].id, "each select instance has a unique listbox id")
  modelSearch.listeners.keydown[0]({ key: "Tab", preventDefault() {} })
  assert.ok(!document.body.children.includes(modelMenu), "Tab closes the popup without trapping focus")
  assert.strictEqual(document.listeners.mousedown.length, 0, "Tab removes document listeners")
  for (const handler of modelTrigger.listeners.click) handler()
  const escapeMenu = document.body.children[document.body.children.length - 1]
  const escapeSearch = input(escapeMenu, "Поиск модели")
  assert.ok(escapeSearch)
  escapeSearch.value = "fla"
  for (const handler of escapeSearch.listeners.input || []) handler()
  escapeSearch.listeners.keydown[0]({ key: "Escape", preventDefault() {} })
  assert.ok(!document.body.children.includes(escapeMenu), "Escape closes the model menu")
  assert.strictEqual(document.listeners.keydown.length, 0, "Escape removes document listeners")
  assert.strictEqual(document.activeElement, modelTrigger, "Escape restores focus to its trigger")
  for (const handler of modelTrigger.listeners.click) handler()
  const reopenedMenu = document.body.children[document.body.children.length - 1]
  const reopenedSearch = input(reopenedMenu, "Поиск модели")
  reopenedSearch.value = "fla"
  for (const handler of reopenedSearch.listeners.input || []) handler()
  const modelOption = clickable(reopenedMenu, "Flash")
  assert.ok(modelOption, `the filtered model is missing: ${textOf(reopenedMenu)}`)
  for (const handler of modelOption.listeners.click) handler()

  assert.strictEqual(store.value.model, "deepseek/flash")
  providerTrigger.click()
  assert.strictEqual(document.listeners.mousedown.length, 1)
  cleanups.pop()()
  assert.strictEqual(document.listeners.mousedown.length, 0, "settings cleanup removes the open menu listeners")
  assert.strictEqual(document.listeners.keydown.length, 0, "settings cleanup removes keyboard listeners")
  assert.ok(!document.body.children.some((node) => node.tagName === "div" && node.children.some((child) => child.tagName === "input")),
    "settings cleanup removes its open menu")

  console.log("OK opencode-predictions settings")
})().catch((error) => {
  console.error("[FAIL]", error)
  process.exit(1)
})
