const { createEffect, onCleanup } = require("solid-js")
const { el } = require("../shared/dom.cjs")
const { settingsValue } = require("../features/history/history-state.cjs")
const { createSearchSelect } = require("../widgets/search-select.cjs")
const { renderUsageSummary } = require("./usage-summary.cjs")
const { CONTEXT_MESSAGES, MAX_CONTEXT_MESSAGES } = require("../shared/constants.cjs")

function splitModel(value) {
  const text = String(value || "")
  const index = text.indexOf("/")
  if (index <= 0) return { provider: "", id: "" }
  return { provider: text.slice(0, index), id: text.slice(index + 1) }
}

function renderSettings(ctx, store, diagnostics = () => ({}), usageStore) {
  const t = ctx.t
  const current = settingsValue(store)
  const contextCount = el("input", {
    type: "number", min: "1", max: String(MAX_CONTEXT_MESSAGES), step: "1",
    value: String(current.contextMessages),
    "aria-label": t("settings.context.title"),
    onchange: (event) => {
      const parsed = Number(event.currentTarget.value)
      const bounded = Math.max(1, Math.min(MAX_CONTEXT_MESSAGES, Math.floor(parsed) || CONTEXT_MESSAGES))
      event.currentTarget.value = String(bounded)
      store.set({ ...settingsValue(store), contextMessages: bounded })
    },
  })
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
  let disposed = false
  onCleanup(() => {
    disposed = true
    providerSelect.close()
    modelSelect.close()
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
      if (disposed) return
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
      if (disposed) return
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
    ctx.ui.SettingsRow({
      id: "prediction.context",
      title: t("settings.context.title"),
      description: t("settings.context.description"),
      children: contextCount,
    }),
    ctx.ui.SettingsRow({
      id: "prediction.usage",
      title: t("usage.title"),
      description: t("usage.settingsDescription"),
      children: renderUsageSummary(ctx, usageStore, { embedded: true }),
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
module.exports = { splitModel, renderSettings }
