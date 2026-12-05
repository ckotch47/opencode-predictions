const assert = require("node:assert")
const Module = require("node:module")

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
const { buildPrompt, parseSuggestion, chooseModel, createEngine } = plugin.__test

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

;(async () => {
  let generateCalls = 0
  const inserted = []
  let focused = 0
  const session = { id: "ses", key: "sidecar\nses" }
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
      list: async () => ({
        data: [
          { type: "assistant", id: "msg-2", content: [{ type: "text", text: "Готово." }, { type: "tool", name: "edit" }] },
          { type: "user", id: "msg-1", text: "Сделай правку." },
        ],
      }),
    },
    experimental: {
      generate: {
        text: async () => {
          generateCalls += 1
          return { text: "Добавь тест" }
        },
      },
    },
  }
  const store = { value: { enabled: true, model: "" }, set(next) { store.value = next } }
  const ctx = {
    t: (key) => key,
    stores: { settings: store },
    sessions: { current: () => session },
    screen: { current: () => screen },
  }
  const engine = createEngine(ctx, store)
  const server = { id: "sidecar", client }

  engine.onEvent(server, { type: "session.idle", data: { sessionID: "ses" } })
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.strictEqual(generateCalls, 1, "the suggestion is generated once")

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

  console.log("OK opencode-predictions")
})().catch((error) => {
  console.error("[FAIL]", error)
  process.exit(1)
})
