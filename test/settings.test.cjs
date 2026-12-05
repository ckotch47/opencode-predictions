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
  focus() {}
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
const effect = {
  Schema: {
    String: { kind: "string" },
    Boolean: { kind: "boolean" },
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
  onCleanup: () => {},
}
const loads = Module._load
Module._load = function (request, parent, isMain) {
  if (request === "@opencode/plugin/gui") return gui
  if (request === "effect") return effect
  if (request === "solid-js") return solid
  return loads.call(this, request, parent, isMain)
}

const plugin = require("../gui-experimental.cjs")
const messages = plugin.i18n.ru
const t = (key) => messages[key] || key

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
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

;(async () => {
  const page = plugin.__test.renderSettings(ctx, store, () => ({
    setup: "started",
    serverIDs: ["sidecar"],
    streams: { sidecar: { state: "receiving events", eventCount: 1 } },
    lastEvent: { type: "session.idle" },
    lastDecision: { state: "accepted" },
  }))
  assert.strictEqual(page.kind, "layout")
  const rows = page.props.children.props.children
  assert.strictEqual(rows.length, 4)

  const toggle = rows[0].props.children
  assert.strictEqual(toggle.kind, "switch")
  toggle.props.onChange(false)
  assert.strictEqual(store.value.enabled, false)
  toggle.props.onChange(true)
  assert.strictEqual(store.value.enabled, true)

  const providerRoot = rows[1].props.children
  const modelRoot = rows[2].props.children
  assert.ok(textOf(rows[3].props.children).includes("receiving events"), "the diagnostics row must show live state")
  const providerTrigger = providerRoot.children[0]
  const modelTrigger = modelRoot.children[0]

  await sleep(20)
  assert.ok(textOf(providerRoot).includes("Как модель сессии"), `the provider list is missing: ${textOf(providerRoot)}`)
  assert.strictEqual(modelTrigger.disabled, true, "the model select starts disabled")

  for (const handler of providerTrigger.listeners.click) handler()
  const providerMenu = document.body.children[document.body.children.length - 1]
  const providerSearch = input(providerMenu, "Поиск провайдера")
  assert.ok(providerSearch, "the provider search input is missing")
  providerSearch.value = "deep"
  for (const handler of providerSearch.listeners.input || []) handler()
  for (const handler of providerSearch.listeners.input || []) handler()
  const providerOption = clickable(providerMenu, "deepseek")
  assert.ok(providerOption, `the filtered provider is missing: ${textOf(providerMenu)}`)
  for (const handler of providerOption.listeners.click) handler()

  assert.ok(!document.body.children.includes(providerMenu), "the provider menu must close after selection")
  assert.strictEqual(modelTrigger.disabled, false, "the model select enables after a provider")

  for (const handler of modelTrigger.listeners.click) handler()
  const modelMenu = document.body.children[document.body.children.length - 1]
  const modelSearch = input(modelMenu, "Поиск модели")
  assert.ok(modelSearch, "the model search input is missing")
  modelSearch.value = "fla"
  for (const handler of modelSearch.listeners.input || []) handler()
  const modelOption = clickable(modelMenu, "Flash")
  assert.ok(modelOption, `the filtered model is missing: ${textOf(modelMenu)}`)
  for (const handler of modelOption.listeners.click) handler()

  assert.strictEqual(store.value.model, "deepseek/flash")

  console.log("OK opencode-predictions settings")
})().catch((error) => {
  console.error("[FAIL]", error)
  process.exit(1)
})
