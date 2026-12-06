const { createSignal, createEffect, onCleanup } = require("solid-js")
const { el } = require("../shared/dom.cjs")
const { historyFor, clearHistory } = require("../features/history/history-state.cjs")
const { renderUsageSummary } = require("./usage-summary.cjs")

function renderHistoryPanel(ctx, historyStoreFor, invalidate, events, props, clearDiskHistory = clearHistory, usageStore) {
  const root = el("div", {
    class: "flex h-full min-h-0 flex-col gap-2 overflow-y-auto p-3",
    style: "background: var(--v2-background-bg-base);",
  })
  const [historyRevision, setHistoryRevision] = createSignal(0)
  const [historyStatusBySession, setHistoryStatusBySession] = createSignal({})
  const usageSummary = renderUsageSummary(ctx, usageStore)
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
      el("div", { class: "text-[12px] font-medium text-v2-text-text-base", text: ctx.t("panel.title") }),
      el("button", {
        type: "button",
        class: "rounded-[6px] px-2 py-1 text-[11px] text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-v2-border-border-focus",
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
    content.push(usageSummary)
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
            { class: "flex flex-col gap-2 rounded-[6px] border border-v2-border-border-base p-3" },
            el("div", { class: "whitespace-pre-wrap break-words text-[12px] text-v2-text-text-base", text: item.text }),
            el("button", {
              type: "button",
              class: "self-start rounded-[6px] px-2 py-1 text-[11px] text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-v2-border-border-focus",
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
module.exports = { renderHistoryPanel }
