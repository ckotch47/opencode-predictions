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
  }
  append(...nodes) {
    for (const node of nodes) if (node !== undefined && node !== null) this.children.push(node)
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
}
global.document = {
  createElement: (tag) => new Node(tag),
  createTextNode: (text) => ({ tagName: "#text", textContent: String(text), children: [] }),
  body: new Node("body"),
  addEventListener() {},
  removeEventListener() {},
}

const gui = {
  Plugin: { define: (definition) => definition },
  ComposerPill: { kind: "composer-pill" },
  SettingsPage: { kind: "settings-page" },
  Command: { kind: "command" },
}
const effect = { Schema: { String: { kind: "string" }, Boolean: { kind: "boolean" }, Struct: (fields) => ({ kind: "struct", fields }) } }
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

const models = [
  { id: "flash", providerID: "deepseek", name: "Flash", type: "chat", enabled: true },
  { id: "haiku", providerID: "anthropic", name: "Haiku", type: "chat", enabled: true },
]
const server = {
  builtin: true,
  client: { model: { list: async () => ({ data: models }) } },
}
const ctx = {
  t,
  servers: { list: () => ["sidecar"], get: () => server },
  ui: {
    SettingsLayout: (props) => ({ kind: "layout", props }),
    SettingsSection: (props) => ({ kind: "section", props }),
    SettingsRow: (props) => ({ kind: "row", props }),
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
  const page = plugin.__test.renderSettings(ctx, store)
  assert.strictEqual(page.kind, "layout")
  const rows = page.props.children.props.children
  assert.strictEqual(rows.length, 2)
  const toggle = rows[0].props.children
  const select = rows[1].props.children

  assert.strictEqual(toggle.checked, true)
  toggle.checked = false
  for (const handler of toggle.listeners.change) handler()
  assert.strictEqual(store.value.enabled, false)
  toggle.checked = true
  for (const handler of toggle.listeners.change) handler()
  assert.strictEqual(store.value.enabled, true)

  await sleep(20)
  const labels = select.children.map((option) => option.textContent)
  assert.ok(labels.includes("Как модель сессии"), `session model option is missing: ${labels}`)
  assert.ok(labels.some((label) => label.includes("Flash")), `model option is missing: ${labels}`)

  select.value = "deepseek/flash"
  for (const handler of select.listeners.change) handler()
  assert.strictEqual(store.value.model, "deepseek/flash")

  console.log("OK opencode-predictions settings")
})().catch((error) => {
  console.error("[FAIL]", error)
  process.exit(1)
})
