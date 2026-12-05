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
  `Write the suggestion in the same language as the user's most recent message. Set suggestion to exactly one natural message in the user's voice, one line, at most ${MAX_SUGGESTION} characters. No alternatives or explanation. Prefer a grounded prediction; use null only if every concrete next move is arbitrary.`,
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
    "settings.provider.title": "Provider",
    "settings.provider.description": "Pick the provider first. Use the session model or choose a cheaper provider.",
    "settings.provider.placeholder": "Choose a provider",
    "settings.provider.search": "Search providers",
    "settings.provider.session": "Same as the session model",
    "settings.provider.sessionDetail": "Use the model selected in the session",
    "settings.model.title": "Model",
    "settings.model.description": "Search and pick a model of the selected provider.",
    "settings.model.placeholder": "Choose a model",
    "settings.model.search": "Search models",
    "settings.model.selectProvider": "Choose a provider first",
    "settings.model.loading": "Loading models…",
    "settings.model.error": "Could not load the model list",
    "settings.model.empty": "No chat models",
    "settings.model.none": "No models found",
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
    "settings.provider.title": "Провайдер",
    "settings.provider.description": "Сначала выберите провайдера. Можно оставить модель сессии или выбрать дешевле.",
    "settings.provider.placeholder": "Выберите провайдера",
    "settings.provider.search": "Поиск провайдера",
    "settings.provider.session": "Как модель сессии",
    "settings.provider.sessionDetail": "Использовать модель, выбранную в сессии",
    "settings.model.title": "Модель",
    "settings.model.description": "Найдите и выберите модель выбранного провайдера.",
    "settings.model.placeholder": "Выберите модель",
    "settings.model.search": "Поиск модели",
    "settings.model.selectProvider": "Сначала выберите провайдера",
    "settings.model.loading": "Загружаю модели…",
    "settings.model.error": "Не удалось загрузить список моделей",
    "settings.model.empty": "Нет chat-моделей",
    "settings.model.none": "Ничего не найдено",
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
  if (info && info.model && info.model.providerID && info.model.id) {
    return { providerID: info.model.providerID, id: info.model.id }
  }
  return undefined
}

function settingsValue(store) {
  return store && store.value ? store.value : { enabled: true, model: "" }
}

/* ---------------------------------------------------------------- settings */

function splitModel(value) {
  const text = String(value || "")
  const index = text.indexOf("/")
  if (index <= 0) return { provider: "", id: "" }
  return { provider: text.slice(0, index), id: text.slice(index + 1) }
}

/** A button that opens a searchable option list in a fixed popover. */
function createSearchSelect(ctx, options) {
  let items = options.items || []
  let value = options.value || ""
  let disabled = Boolean(options.disabled)
  let placeholder = options.placeholder || ""
  let menu
  let closeOutside

  const label = el("span", {
    class: "min-w-0 flex-1 truncate text-[12px] text-v2-text-text-base",
    text: placeholder,
  })
  const trigger = el(
    "button",
    {
      type: "button",
      class:
        "flex h-7 w-full items-center gap-1 rounded-[6px] border border-v2-border-border-base px-2 text-left hover:bg-v2-overlay-simple-overlay-hover",
      title: placeholder,
    },
    label,
    el("span", { class: "shrink-0 text-[10px] text-v2-text-text-faint", text: "▾" }),
  )
  trigger.disabled = disabled
  if (disabled) trigger.style.opacity = "0.5"

  const root = el("div", { style: "position: relative; min-width: 220px; max-width: 320px;" }, trigger)

  const setLabel = () => {
    const selected = items.find((item) => item.value === value)
    label.textContent = selected ? selected.label : placeholder
  }

  const close = () => {
    if (!menu) return
    if (closeOutside) {
      document.removeEventListener("mousedown", closeOutside)
      document.removeEventListener("keydown", closeOutside)
      closeOutside = undefined
    }
    menu.remove()
    menu = undefined
  }

  const renderList = (list, query) => {
    list.replaceChildren()
    const needle = String(query || "").trim().toLowerCase()
    const visible = items.filter((item) => {
      if (!needle) return true
      return `${item.label} ${item.detail || ""}`.toLowerCase().includes(needle)
    })
    if (!visible.length) {
      list.append(el("div", { style: "padding: 6px 8px; font-size: 11px; color: var(--v2-text-text-faint);", text: ctx.t("settings.model.none") }))
      return
    }
    for (const item of visible) {
      const selected = item.value === value
      const row = el(
        "button",
        {
          type: "button",
          style: `display: flex; width: 100%; align-items: center; gap: 8px; padding: 5px 8px; text-align: left; border: 0; background: ${
            selected ? "var(--v2-overlay-simple-overlay-hover)" : "transparent"
          }; color: var(--v2-text-text-base); cursor: pointer;`,
          onclick: () => {
            value = item.value
            setLabel()
            close()
            if (options.onChange) options.onChange(value)
          },
        },
        el("span", { style: "min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px;", text: item.label }),
        item.detail
          ? el("span", { style: "flex-shrink: 0; font-size: 10px; color: var(--v2-text-text-faint);", text: item.detail })
          : undefined,
      )
      list.append(row)
    }
  }

  const open = () => {
    if (disabled) return
    if (menu) {
      close()
      return
    }
    const search = el("input", {
      type: "text",
      placeholder: options.searchPlaceholder || "",
      style:
        "width: 100%; box-sizing: border-box; height: 28px; border: 1px solid var(--v2-border-border-base); border-radius: 5px; background: var(--v2-background-bg-base); color: var(--v2-text-text-base); font-size: 12px; padding: 0 7px; outline: none;",
    })
    const list = el("div", { style: "max-height: 260px; overflow-y: auto; padding: 4px;" })
    renderList(list, "")
    search.addEventListener("input", () => renderList(list, search.value))
    search.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close()
    })
    menu = el(
      "div",
      {
        style:
          "position: fixed; z-index: 90; box-sizing: border-box; padding: 6px; border: 1px solid var(--v2-border-border-base); border-radius: 6px; background: var(--v2-background-bg-base); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.24);",
      },
      search,
      list,
    )
    document.body.append(menu)
    const rect = trigger.getBoundingClientRect()
    const width = 300
    menu.style.width = `${width}px`
    menu.style.left = `${Math.max(8, Math.min(rect.left, (window.innerWidth || width) - width - 8))}px`
    menu.style.top = `${Math.round(rect.bottom + 4)}px`
    search.focus()

    closeOutside = (event) => {
      if (event && event.type === "keydown") {
        if (event.key === "Escape") close()
        return
      }
      const target = event && event.target
      if (target && (menu === target || (menu && menu.contains && menu.contains(target)))) return
      if (target && trigger.contains && trigger.contains(target)) return
      close()
    }
    document.addEventListener("mousedown", closeOutside)
    document.addEventListener("keydown", closeOutside)
  }

  trigger.addEventListener("click", open)

  const api = {
    root,
    open,
    close,
    setItems(next, nextValue) {
      items = next || []
      if (nextValue !== undefined) value = nextValue
      setLabel()
      if (menu) {
        // Rebuild through the input's current query would need the node; close is simplest.
        close()
      }
    },
    setValue(next) {
      value = next || ""
      setLabel()
    },
    setPlaceholder(next) {
      placeholder = next || ""
      trigger.title = placeholder
      setLabel()
    },
    setDisabled(next) {
      disabled = Boolean(next)
      trigger.disabled = disabled
      trigger.style.opacity = disabled ? "0.5" : ""
      if (disabled) close()
    },
  }
  setLabel()
  return api
}

function renderSettings(ctx, store) {
  const t = ctx.t
  const current = settingsValue(store)
  const initial = splitModel(current.model)
  let selectedProvider = initial.provider
  let modelId = initial.id
  let models = []

  const toggle = ctx.ui.Switch({
    get checked() {
      return Boolean(settingsValue(store).enabled)
    },
    onChange: (checked) => {
      store.set({ ...settingsValue(store), enabled: Boolean(checked) })
    },
    label: t("settings.enabled.title"),
    hideLabel: true,
  })

  const providerSelect = createSearchSelect(ctx, {
    placeholder: t("settings.provider.placeholder"),
    searchPlaceholder: t("settings.provider.search"),
    value: selectedProvider,
    items: [{ value: "", label: t("settings.provider.session"), detail: t("settings.provider.sessionDetail") }],
    onChange: (value) => {
      selectedProvider = value
      if (selectedProvider === "") {
        modelId = ""
        store.set({ ...settingsValue(store), model: "" })
      } else if (modelId && !models.some((model) => model.providerID === selectedProvider && model.id === modelId)) {
        modelId = ""
        store.set({ ...settingsValue(store), model: "" })
      }
      updateModels()
    },
  })

  const modelSelect = createSearchSelect(ctx, {
    placeholder: t("settings.model.selectProvider"),
    searchPlaceholder: t("settings.model.search"),
    value: modelId,
    items: [],
    disabled: true,
    onChange: (value) => {
      modelId = value
      store.set({
        ...settingsValue(store),
        model: selectedProvider && modelId ? `${selectedProvider}/${modelId}` : "",
      })
    },
  })

  const updateModels = () => {
    const filtered = selectedProvider
      ? models
          .filter((model) => model.providerID === selectedProvider)
          .map((model) => ({ value: model.id, label: model.name || model.id, detail: model.id }))
      : []
    modelSelect.setPlaceholder(selectedProvider ? t("settings.model.placeholder") : t("settings.model.selectProvider"))
    modelSelect.setItems(filtered, modelId)
    modelSelect.setDisabled(!selectedProvider)
  }

  const server =
    ctx.servers
      .list()
      .map((id) => ctx.servers.get(id))
      .find((entry) => entry && entry.builtin) ||
    ctx.servers.list().map((id) => ctx.servers.get(id)).find(Boolean)
  const client = server && server.client

  void (async () => {
    if (!client || !client.model) {
      providerSelect.setItems([{ value: "", label: t("settings.model.error") }], "")
      return
    }
    try {
      const [modelsResponse, providersResponse] = await Promise.all([
        client.model.list({}),
        client.provider && client.provider.list ? client.provider.list({}).catch(() => ({ data: [] })) : Promise.resolve({ data: [] }),
      ])
      models = ((modelsResponse && modelsResponse.data) || []).filter(
        (model) => model && model.enabled !== false && (!model.type || model.type === "chat"),
      )
      const names = new Map(((providersResponse && providersResponse.data) || []).map((provider) => [provider.id, provider.name || provider.id]))
      const providers = []
      const seen = new Set()
      for (const model of models) {
        if (seen.has(model.providerID)) continue
        seen.add(model.providerID)
        providers.push({
          value: model.providerID,
          label: names.get(model.providerID) || model.providerID,
          detail: model.providerID,
        })
      }
      if (selectedProvider && !seen.has(selectedProvider)) {
        providers.push({ value: selectedProvider, label: selectedProvider, detail: selectedProvider })
      }
      providerSelect.setItems(
        [{ value: "", label: t("settings.provider.session"), detail: t("settings.provider.sessionDetail") }, ...providers],
        selectedProvider,
      )
      updateModels()
    } catch {
      providerSelect.setItems([{ value: "", label: t("settings.model.error") }], "")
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
      id: "prediction.provider",
      title: t("settings.provider.title"),
      description: t("settings.provider.description"),
      children: providerSelect.root,
    }),
    ctx.ui.SettingsRow({
      id: "prediction.model",
      title: t("settings.model.title"),
      description: t("settings.model.description"),
      children: modelSelect.root,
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
    const payload = result && result.data && typeof result.data.text === "string" ? result.data : result
    const text = parseSuggestion(payload && payload.text)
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
    if (event.type === "session.status" && event.data.status) {
      if (event.data.status.type === "busy") {
        invalidate(key)
        return
      }
      if (event.data.status.type === "idle") {
        onIdle(server, sessionID)
        return
      }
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
        { id: "prediction.provider", title: ctx.t("settings.provider.title"), description: ctx.t("settings.provider.description") },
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
module.exports.__test = { buildPrompt, parseSuggestion, chooseModel, createEngine, createSearchSelect, renderSettings }
