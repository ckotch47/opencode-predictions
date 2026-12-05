/**
 * opencode-predictions — a suggested next message for the current session.
 *
 * After an assistant turn finishes, ask a small model for one natural next
 * user message. The result appears as a composer pill; a click inserts it into
 * the prompt without sending.
 */

const { Command, ComposerPill, Ipc, MenuItem, Panel, Plugin, SettingsPage } = require("@opencode/plugin/gui")
const { Schema } = require("effect")
const { createEffect, createSignal, onCleanup } = require("solid-js")
const crypto = require("node:crypto")

const MAX_SUGGESTION = 240
const CONTEXT_CHARS = 6000
const CONTEXT_MESSAGES = 10
const HISTORY_DIRECTORY = [".opencode", "predictions-history"]
const HISTORY_FILE_LIMIT = 32 * 1024
// Event delivery is verified; resume normal prediction generation.
const EVENT_CAPTURE_ONLY = false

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
    "settings.diagnostics.title": "Diagnostics",
    "settings.diagnostics.description": "Runtime status of the event listener. Message content is not recorded.",
    "diagnostics.pill": "Idle event received — test",
    "diagnostics.pill.title": "Predictions event test",
    "panel.title": "Predictions",
    "panel.empty": "No suggestions yet",
    "panel.clear": "Clear history",
    "panel.insert": "Insert suggestion",
    "panel.saved": "History updated",
    "panel.saveFailed": "Could not save suggestion history",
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
    "settings.diagnostics.title": "Диагностика",
    "settings.diagnostics.description": "Состояние обработчика событий. Текст сообщений не записывается.",
    "diagnostics.pill": "Событие idle поймано — тест",
    "diagnostics.pill.title": "Проверка события предсказаний",
    "panel.title": "Подсказки",
    "panel.empty": "Подсказок пока нет",
    "panel.clear": "Очистить историю",
    "panel.insert": "Вставить подсказку",
    "panel.saved": "История обновлена",
    "panel.saveFailed": "Не удалось сохранить историю подсказок",
    "command.title": "Открыть настройки предсказаний",
    "command.description": "Включить подсказки и выбрать модель",
  },
}

/* ---------------------------------------------------------------- helpers */

function historyToken(ctx) {
  return Ipc.define({
    id: `${ctx.id}.history`,
    methods: {
      read: { input: Schema.String, output: Schema.String },
      append: { input: Schema.String, output: Schema.String },
      clear: { input: Schema.String, output: Schema.String },
    },
  })
}

function historyIdentity(session) {
  const keyedServerID = session && typeof session.key === "string" ? session.key.split("\n", 1)[0] : ""
  const serverID = (session && session.server && session.server.id) || keyedServerID
  const sessionID = session && session.id
  if (
    typeof serverID !== "string" || !serverID || serverID.length > 256 ||
    typeof sessionID !== "string" || !sessionID || sessionID.length > 256
  ) return undefined
  return { serverID, sessionID }
}

function historyPayload(session) {
  const identity = historyIdentity(session)
  return identity ? JSON.stringify(identity) : ""
}

function safeErrorCode(error) {
  const code = error && typeof error.code === "string" ? error.code : ""
  return /^[A-Z0-9_]{1,32}$/.test(code) ? code : "unknown"
}

function createDiskHistoryStore(fs, path, cryptoModule = crypto, getSession = async () => undefined, flags = require("node:constants")) {
  const locks = new Map()
  const noFollow = flags.O_NOFOLLOW || 0
  const directoryFlag = flags.O_DIRECTORY || 0
  const safeItems = (items) => {
    if (!Array.isArray(items) || items.length > HISTORY_LIMIT) throw new Error("invalid history")
    return items.map((item) => {
      if (!item || typeof item.text !== "string" || item.text.length > MAX_SUGGESTION ||
          typeof item.messageID !== "string" || item.messageID.length > 256 ||
          typeof item.createdAt !== "string" || item.createdAt.length > 64) throw new Error("invalid history")
      return { text: item.text, messageID: item.messageID, createdAt: item.createdAt }
    })
  }
  const targetFor = async (input) => {
    const data = JSON.parse(input)
    if (!data || Object.keys(data).some((key) => key !== "serverID" && key !== "sessionID" && key !== "item") ||
        typeof data.serverID !== "string" || data.serverID !== "sidecar" ||
        typeof data.sessionID !== "string" || !data.sessionID || data.sessionID.length > 256) throw new Error("invalid identity")
    const session = await getSession(data.serverID, data.sessionID)
    if (!session || session.id !== data.sessionID || typeof session.directory !== "string" || !path.isAbsolute(session.directory)) {
      throw new Error("session unavailable")
    }
    const project = await fs.realpath(session.directory)
    const root = path.join(project, ...HISTORY_DIRECTORY)
    const digest = cryptoModule.createHash("sha256").update(`${data.serverID}\0${data.sessionID}`).digest("hex")
    return { data, project, root, file: path.join(root, `${digest}.json`) }
  }
  const serialize = (key, operation) => {
    const previous = locks.get(key) || Promise.resolve()
    const next = previous.catch(() => {}).then(operation)
    locks.set(key, next)
    return next.finally(() => { if (locks.get(key) === next) locks.delete(key) })
  }
  const ensureRoot = async ({ project, root }) => {
    const parent = path.join(project, ".opencode")
    try {
      const existing = await fs.lstat(parent)
      if (!existing.isDirectory() || existing.isSymbolicLink()) throw new Error("unsafe history path")
    } catch (error) {
      if (error.code !== "ENOENT") throw error
      await fs.mkdir(parent, { mode: 0o700 })
    }
    const parentStat = await fs.lstat(parent)
    if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) throw new Error("unsafe history path")
    try {
      const existing = await fs.lstat(root)
      if (!existing.isDirectory() || existing.isSymbolicLink()) throw new Error("unsafe history path")
    } catch (error) {
      if (error.code !== "ENOENT") throw error
      await fs.mkdir(root, { mode: 0o700 })
    }
    const rootStat = await fs.lstat(root)
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error("unsafe history path")
    // Verify that the checked directory entries still resolve inside the session root.
    if ((await fs.realpath(parent)) !== parent || (await fs.realpath(root)) !== root) throw new Error("unsafe history path")
    if (directoryFlag) {
      const parentHandle = await fs.open(parent, flags.O_RDONLY | directoryFlag | noFollow)
      let rootHandle
      try {
        rootHandle = await fs.open(root, flags.O_RDONLY | directoryFlag | noFollow)
      } finally {
        await rootHandle?.close()
        await parentHandle.close()
      }
    }
  }
  const readFileNoFollow = async (file) => {
    const handle = await fs.open(file, flags.O_RDONLY | noFollow)
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > HISTORY_FILE_LIMIT) throw new Error("unsafe history file")
      if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) throw new Error("history file permissions are too broad")
      return await handle.readFile("utf8")
    } finally { await handle.close() }
  }
  const respond = async (status, items = []) => JSON.stringify({ status, items })
  return {
    async read(input) {
      try {
        const target = await targetFor(input)
        const body = await serialize(target.file, async () => {
          try {
            const parent = await fs.lstat(path.join(target.project, ".opencode"))
            const dir = await fs.lstat(target.root)
            if (!parent.isDirectory() || parent.isSymbolicLink() || !dir.isDirectory() || dir.isSymbolicLink()) throw new Error("unsafe history path")
            const stat = await fs.lstat(target.file)
            if (!stat.isFile() || stat.isSymbolicLink() || stat.size > HISTORY_FILE_LIMIT) throw new Error("unsafe history file")
            return await readFileNoFollow(target.file)
          } catch (error) {
            if (error.code === "ENOENT") return ""
            throw error
          }
        })
        if (!body) return respond("stored", [])
        const parsed = JSON.parse(body)
        if (parsed.serverID !== target.data.serverID || parsed.sessionID !== target.data.sessionID) throw new Error("identity mismatch")
        return respond("stored", safeItems(parsed.items))
      } catch {
        return respond("failed")
      }
    },
    async append(input) {
      let target
      try {
        const payload = JSON.parse(input)
        target = await targetFor(input)
        return await serialize(target.file, async () => {
          await ensureRoot(target)
          let items = []
          try {
            const stat = await fs.lstat(target.file)
            if (!stat.isFile() || stat.isSymbolicLink() || stat.size > HISTORY_FILE_LIMIT) throw new Error("unsafe history file")
            const old = JSON.parse(await readFileNoFollow(target.file))
            if (old.serverID !== target.data.serverID || old.sessionID !== target.data.sessionID) throw new Error("identity mismatch")
            items = safeItems(old.items)
          } catch (error) { if (error.code !== "ENOENT") throw error }
          const item = safeItems([payload.item])[0]
          if (!items.some((entry) => entry.messageID === item.messageID)) items = [...items, item].slice(-HISTORY_LIMIT)
          const content = JSON.stringify({ serverID: target.data.serverID, sessionID: target.data.sessionID, items })
          if (Buffer.byteLength(content) > HISTORY_FILE_LIMIT) throw new Error("history too large")
          const temp = `${target.file}.${cryptoModule.randomBytes(8).toString("hex")}.tmp`
          let tempHandle
          try {
            tempHandle = await fs.open(temp, flags.O_WRONLY | flags.O_CREAT | flags.O_EXCL | noFollow, 0o600)
            await tempHandle.writeFile(content, "utf8")
            await tempHandle.sync()
            await tempHandle.close()
            tempHandle = undefined
            await fs.rename(temp, target.file)
            const check = JSON.parse(await readFileNoFollow(target.file))
            if (!check.items.some((entry) => entry.messageID === item.messageID)) throw new Error("readback failed")
          } finally {
            if (tempHandle) await tempHandle.close().catch(() => {})
            await fs.unlink(temp).catch(() => {})
          }
          return respond("stored", items)
        })
      } catch { return respond("failed") }
    },
    async clear(input) {
      try {
        const target = await targetFor(input)
        return await serialize(target.file, async () => {
          try {
            const parent = await fs.lstat(path.join(target.project, ".opencode"))
            const dir = await fs.lstat(target.root)
            if (!parent.isDirectory() || parent.isSymbolicLink() || !dir.isDirectory() || dir.isSymbolicLink()) throw new Error("unsafe history path")
          } catch (error) { if (error.code !== "ENOENT") throw error }
          try {
            const stat = await fs.lstat(target.file)
            if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("unsafe history file")
            if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) throw new Error("history file permissions are too broad")
            await fs.unlink(target.file)
          } catch (error) { if (error.code !== "ENOENT") throw error }
          return respond("stored", [])
        })
      } catch { return respond("failed") }
    },
  }
}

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

function renderHistoryPanel(ctx, historyStoreFor, invalidate, events, props, clearDiskHistory = clearHistory) {
  const root = el("div", {
    class: "flex h-full min-h-0 flex-col gap-2 overflow-y-auto p-3",
    style: "background: var(--v2-background-bg-base);",
  })
  const [historyRevision, setHistoryRevision] = createSignal(0)
  const [historyStatusBySession, setHistoryStatusBySession] = createSignal({})
  const offHistory = events.on("suggestion.history.updated", (outcome) => {
    const session = props.session
    if (!session || outcome.sessionKey !== session.key) return
    setHistoryStatusBySession((current) => ({ ...current, [outcome.sessionKey]: outcome.status }))
    setHistoryRevision((value) => value + 1)
  })
  onCleanup(offHistory)

  createEffect(() => {
    historyRevision()
    const session = props.session
    const historyStore = session ? historyStoreFor(session) : undefined
    const items = historyFor(historyStore).slice().reverse()
    const content = []
    const header = el(
      "div",
      { class: "flex items-center justify-between gap-2" },
      el("div", { class: "font-medium text-v2-text-text-base", text: ctx.t("panel.title") }),
      el("button", {
        type: "button",
        class: "rounded px-2 py-1 text-sm text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover",
        text: ctx.t("panel.clear"),
        disabled: items.length === 0,
        onclick: () => {
          if (!session) return
          if (clearDiskHistory === clearHistory) {
            clearHistory(historyStore)
            invalidate(session.key)
            return
          }
          void Promise.resolve(clearDiskHistory(session)).then((status) => {
            if (status === "stored") {
              clearHistory(historyStore)
              setHistoryStatusBySession((current) => ({ ...current, [session.key]: "stored" }))
            } else {
              setHistoryStatusBySession((current) => ({ ...current, [session.key]: "failed" }))
            }
            invalidate(session.key)
            setHistoryRevision((value) => value + 1)
          }).catch(() => {
            setHistoryStatusBySession((current) => ({ ...current, [session.key]: "failed" }))
            setHistoryRevision((value) => value + 1)
          })
        },
      }),
    )
    content.push(header)
    const status = session ? historyStatusBySession()[session.key] : undefined
    if (status) {
      content.push(
        el("div", {
          class: `px-1 text-xs ${status === "stored" ? "text-v2-text-text-muted" : "text-v2-text-text-danger"}`,
          text: ctx.t(status === "stored" ? "panel.saved" : "panel.saveFailed"),
        }),
      )
    }
    if (items.length === 0) {
      content.push(el("div", { class: "px-1 py-3 text-sm text-v2-text-text-muted", text: ctx.t("panel.empty") }))
    } else {
      for (const item of items) {
        content.push(
          el(
            "article",
            { class: "flex flex-col gap-2 rounded-md border border-v2-border-border-base p-3" },
            el("div", { class: "whitespace-pre-wrap break-words text-sm text-v2-text-text-base", text: item.text }),
            el("button", {
              type: "button",
              class: "self-start rounded px-2 py-1 text-sm text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover",
              text: ctx.t("panel.insert"),
              onclick: () => {
                if (!props.screen) return
                props.screen.composer.insert(`${item.text} `)
                props.screen.composer.focus()
              },
            }),
          ),
        )
      }
    }
    root.replaceChildren(...content)
  })

  return root
}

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

function renderSettings(ctx, store, diagnostics = () => ({})) {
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
    (() => {
      const status = el("pre", {
        style: "max-width: 520px; max-height: 180px; overflow: auto; white-space: pre-wrap; font: 11px/1.5 monospace; color: var(--v2-text-text-base);",
      })
      createEffect(() => {
        status.textContent = JSON.stringify(diagnostics(), null, 2)
      })
      return ctx.ui.SettingsRow({
        id: "prediction.diagnostics",
        title: t("settings.diagnostics.title"),
        description: t("settings.diagnostics.description"),
        children: status,
      })
    })(),
  ]

  return ctx.ui.SettingsLayout({
    title: t("settings.page.title"),
    description: t("settings.page.description"),
    children: ctx.ui.SettingsSection({ title: t("settings.section"), children: rows }),
  })
}

/* ------------------------------------------------------------------ setup */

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
    const answer = await client.message.list({ sessionID: session.id, limit: 16, order: "desc" })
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
    const result = await client.experimental.generate.text({ prompt: buildPrompt(messages), model })
    if (tokenFor(key) !== token) {
      log("info", "generation discarded", { reason: "session became busy", sessionID: session.id })
      return
    }
    // Record only completed requests: a rejected request must be retryable.
    generated.set(key, lastAssistant.id)
    const payload = result && result.data && typeof result.data.text === "string" ? result.data : result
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
    const engine = createEngine(ctx, store, report, { diagnosticsOnly: EVENT_CAPTURE_ONLY, historyStoreFor, events })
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
      render: (props) => renderHistoryPanel(ctx, historyStoreFor, engine.invalidate, events, props, clearDiskHistory),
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
      ],
      render: () => renderSettings(ctx, store, diagnostics),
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
  createEngine,
  createSearchSelect,
  renderSettings,
}
