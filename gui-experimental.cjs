/**
 * opencode-predictions — a suggested next message for the current session.
 *
 * After an assistant turn finishes, ask a small model for one natural next
 * user message. The result appears as a composer pill; a click inserts it into
 * the prompt without sending.
 */

const { Command, ComposerPill, Plugin, SettingsPage } = require("@opencode/plugin/gui")
const { Schema } = require("effect")
const { createEffect, createSignal, onCleanup } = require("solid-js")

const MAX_SUGGESTION = 240
const CONTEXT_CHARS = 6000
const CONTEXT_MESSAGES = 10

const INSTRUCTION = [
  "This is an app-generated request for a suggested next user message. The user did not write this message.",
  "Predict this user's next message from the whole conversation. Before choosing a new content question, consider whether they want an operation on material already produced. The object may be the assistant's own answer, a draft, a list, a comparison, or an external artifact. They may want to reuse it in a different form, make it easier to read or copy, obtain more items of the same kind, retry an earlier response after discussing its flaw, or make one precise change.",
  "Choose such a move only when the user's purpose, prior reactions, or intended use supports it. Preserve the actual object and requested deliverable; an adjacent explanation or extra content is a different action. If no transformation is supported, choose the strongest grounded question, reply, or continuation. Keep the necessary linked requirements, without inventing observations or a new agenda.",
  `Set suggestion to exactly one natural message in the user's voice, one line, at most ${MAX_SUGGESTION} characters. No alternatives or explanation. Prefer a grounded prediction; use null only if every concrete next move is arbitrary.`,
].join("\n")

/* ---------------------------------------------------------------- i18n */

const i18n = {
  en: {
    "pill.title": "Suggested next message",
    "settings.page.title": "Predictions",
    "settings.page.description":
      "Suggest the next message after each answer. Each suggestion is a separate model request and spends tokens.",
    "settings.section": "Composer predictions",
    "settings.enabled.title": "Show predictions",
    "settings.enabled.description": "Generate one suggested next message when an answer finishes.",
    "settings.model.title": "Prediction model",
    "settings.model.description":
      "Leave it on the session model or pick a cheaper model. Predictions use the last messages of the current session.",
    "settings.model.session": "Same as the session model",
    "settings.model.loading": "Loading models…",
    "settings.model.error": "Could not load the model list",
    "settings.model.empty": "No chat models",
    "command.title": "Open prediction settings",
    "command.description": "Choose whether and with which model to suggest the next message",
  },
  ru: {
    "pill.title": "Подсказка следующего сообщения",
    "settings.page.title": "Предсказания",
    "settings.page.description":
      "Подсказывать следующее сообщение после ответа. Каждая подсказка — отдельный запрос к модели и тратит токены.",
    "settings.section": "Предсказания в композере",
    "settings.enabled.title": "Показывать подсказки",
    "settings.enabled.description": "Генерировать одно следующее сообщение, когда ответ завершён.",
    "settings.model.title": "Модель для подсказок",
    "settings.model.description":
      "Оставьте модель сессии или выберите более дешёвую. Для подсказки используются последние сообщения текущей сессии.",
    "settings.model.session": "Как модель сессии",
    "settings.model.loading": "Загружаю модели…",
    "settings.model.error": "Не удалось загрузить список моделей",
    "settings.model.empty": "Нет chat-моделей",
    "command.title": "Открыть настройки предсказаний",
    "command.description": "Включить подсказки и выбрать модель",
  },
}

/* ---------------------------------------------------------------- helpers */

function el(tag, props, ...children) {
  const node = document.createElement(tag)
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null) continue
      if (key === "class") node.className = value
      else if (key === "text") node.textContent = value
      else if (key === "style") node.style.cssText = value
      else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2).toLowerCase(), value)
      else node.setAttribute(key, value)
    }
  }
  for (const child of children.flat(4)) {
    if (child === undefined || child === null || child === false) continue
    node.append(child)
  }
  return node
}

function trim(value, size) {
  const text = String(value || "").replace(/\s+\n/g, "\n").trim()
  return text.length > size ? text.slice(text.length - size) : text
}

function parseSuggestion(raw) {
  if (!raw) return ""
  const lines = String(raw)
    .trim()
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
  const first = lines[0] || ""
  const text = first.replace(/^["'`]+|["'`]+$/g, "").trim()
  if (!text || /^null$/i.test(text)) return ""
  return text.slice(0, MAX_SUGGESTION)
}

function buildPrompt(messages) {
  const parts = []
  for (const message of messages.slice(-CONTEXT_MESSAGES)) {
    if (message.type === "user" && message.text) {
      parts.push(`User: ${trim(message.text, 1800)}`)
      continue
    }
    if (message.type !== "assistant") continue
    const text = (message.content || [])
      .filter((part) => part && part.type === "text" && part.text)
      .map((part) => part.text)
      .join("\n")
    const tools = (message.content || [])
      .filter((part) => part && part.type === "tool" && part.name)
      .map((part) => part.name)
    if (text) parts.push(`Assistant: ${trim(text, 2600)}`)
    if (tools.length) parts.push(`Tools: ${[...new Set(tools)].join(", ")}`)
  }
  const conversation = trim(parts.join("\n\n"), CONTEXT_CHARS)
  return `${INSTRUCTION}\n\nConversation:\n${conversation || "(no messages yet)"}`
}

function chooseModel(value, info) {
  if (value && value.includes("/")) {
    const index = value.indexOf("/")
    return { providerID: value.slice(0, index), id: value.slice(index + 1) }
  }
  if (info && info.model) return info.model
  return undefined
}

function settingsValue(store) {
  return store && store.value ? store.value : { enabled: true, model: "" }
}

/* ---------------------------------------------------------------- settings */

function renderSettings(ctx, store) {
  const t = ctx.t
  const current = settingsValue(store)

  const toggle = el("input", { type: "checkbox" })
  toggle.checked = Boolean(current.enabled)
  toggle.addEventListener("change", () => {
    store.set({ ...settingsValue(store), enabled: Boolean(toggle.checked) })
  })

  const select = el(
    "select",
    {
      style:
        "min-width: 220px; max-width: 320px; height: 28px; border-radius: 6px; border: 1px solid var(--v2-border-border-base); background: var(--v2-background-bg-base); color: var(--v2-text-text-base); font-size: 12px; padding: 0 6px;",
    },
  )
  select.disabled = true
  select.append(el("option", { value: "", text: t("settings.model.loading") }))
  select.value = current.model || ""
  select.addEventListener("change", () => {
    store.set({ ...settingsValue(store), model: select.value })
  })

  const server =
    ctx.servers
      .list()
      .map((id) => ctx.servers.get(id))
      .find((entry) => entry && entry.builtin) ||
    ctx.servers.list().map((id) => ctx.servers.get(id)).find(Boolean)
  const client = server && server.client

  void (async () => {
    if (!client || !client.model) {
      select.replaceChildren(el("option", { value: "", text: t("settings.model.error") }))
      return
    }
    try {
      const response = await client.model.list({})
      const models = ((response && response.data) || []).filter(
        (model) => model && model.enabled !== false && (!model.type || model.type === "chat"),
      )
      const options = [el("option", { value: "", text: t("settings.model.session") })]
      for (const model of models) {
        options.push(
          el("option", {
            value: `${model.providerID}/${model.id}`,
            text: `${model.name || model.id} · ${model.providerID}`,
          }),
        )
      }
      if (!models.length) options.push(el("option", { value: "", text: t("settings.model.empty") }))
      select.replaceChildren(...options)
      select.value = current.model || ""
      select.disabled = false
    } catch {
      select.replaceChildren(el("option", { value: "", text: t("settings.model.error") }))
    }
  })()

  const rows = [
    ctx.ui.SettingsRow({
      id: "prediction.enabled",
      title: t("settings.enabled.title"),
      description: t("settings.enabled.description"),
      children: toggle,
    }),
    ctx.ui.SettingsRow({
      id: "prediction.model",
      title: t("settings.model.title"),
      description: t("settings.model.description"),
      children: select,
    }),
  ]

  return ctx.ui.SettingsLayout({
    title: t("settings.page.title"),
    description: t("settings.page.description"),
    children: ctx.ui.SettingsSection({ title: t("settings.section"), children: rows }),
  })
}

/* ------------------------------------------------------------------ setup */

function createEngine(ctx, store) {
  const [version, setVersion] = createSignal(0)
  const suggestions = new Map()
  const generated = new Map()
  const tokens = new Map()
  const running = new Set()

  const bumpVersion = () => setVersion((value) => value + 1)
  const current = () => settingsValue(store)
  const tokenFor = (key) => tokens.get(key) || 0
  const invalidate = (key) => {
    tokens.set(key, tokenFor(key) + 1)
    if (suggestions.delete(key)) bumpVersion()
  }

  const generate = async (server, session, key, token) => {
    const client = server.client
    if (!client || !client.experimental || !client.experimental.generate) return
    const info = await client.session.get({ sessionID: session.id })
    const answer = await client.message.list({ sessionID: session.id, limit: 16, order: "desc" })
    const messages = (answer && answer.data ? answer.data : []).slice().reverse()
    const lastAssistant = [...messages].reverse().find((message) => message.type === "assistant")
    if (!lastAssistant) return
    if (generated.get(key) === lastAssistant.id) return
    generated.set(key, lastAssistant.id)

    const model = chooseModel(current().model, info)
    if (!model) return
    const result = await client.experimental.generate.text({ prompt: buildPrompt(messages), model })
    if (tokenFor(key) !== token) return
    const text = parseSuggestion(result && result.text)
    if (!text) return
    suggestions.set(key, { text, messageID: lastAssistant.id })
    bumpVersion()
  }

  const onIdle = (server, sessionID) => {
    if (!current().enabled) return
    const routed = ctx.sessions.current()
    if (!routed || routed.id !== sessionID) return
    const screen = ctx.screen && ctx.screen.current ? ctx.screen.current() : undefined
    if (!screen || screen.composer.text().trim()) return
    const key = `${server.id}\n${sessionID}`
    if (running.has(key)) return
    const token = tokenFor(key)
    running.add(key)
    void generate(server, routed, key, token)
      .catch(() => {})
      .finally(() => running.delete(key))
  }

  const onEvent = (server, event) => {
    const sessionID = event && event.data && event.data.sessionID
    if (!sessionID) return
    const key = `${server.id}\n${sessionID}`
    if (event.type === "session.status" && event.data.status && event.data.status.type === "busy") {
      invalidate(key)
      return
    }
    if (event.type === "session.idle") onIdle(server, sessionID)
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
      title: ctx.t("pill.title"),
      icon: "prompt",
      run: () => accept(input.session, input.screen),
    }
  }

  return { onEvent, show, accept, invalidate }
}

module.exports = Plugin.define({
  i18n,
  stores: {
    settings: {
      scope: "global",
      schema: Schema.Struct({ enabled: Schema.Boolean, model: Schema.String }),
      initial: { enabled: true, model: "" },
    },
  },
  setup(ctx) {
    const store = ctx.stores.settings
    const engine = createEngine(ctx, store)
    const controller = new AbortController()
    const started = new Set()

    const listen = async (server) => {
      try {
        for await (const event of server.client.event.subscribe(
          { types: ["session.idle", "session.status"] },
          { signal: controller.signal },
        )) {
          engine.onEvent(server, event)
        }
      } catch {
        // A server without an event stream keeps predictions disabled.
      }
    }

    createEffect(() => {
      for (const id of ctx.servers.list()) {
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

    ctx.add(SettingsPage, () => ({
      id: "opencode-predictions",
      title: ctx.t("settings.page.title"),
      icon: "prompt",
      entries: [
        { id: "prediction.enabled", title: ctx.t("settings.enabled.title"), description: ctx.t("settings.enabled.description") },
        { id: "prediction.model", title: ctx.t("settings.model.title"), description: ctx.t("settings.model.description") },
      ],
      render: () => renderSettings(ctx, store),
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
    })
  },
})

module.exports.default = module.exports
module.exports.__esModule = true
module.exports.__test = { buildPrompt, parseSuggestion, chooseModel, createEngine, renderSettings }
