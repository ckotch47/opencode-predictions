const { createSignal, createEffect } = require("solid-js")
const { el } = require("../shared/dom.cjs")
const { summarizeUsage } = require("../entities/usage-stats.cjs")

function renderUsageSummary(ctx, usageStore, options = {}) {
  const embedded = options.embedded === true
  const [period, setPeriod] = createSignal("day")
  const root = el("section", {
    class: embedded
      ? "flex flex-col gap-2"
      : "flex flex-col gap-2 rounded-[6px] border border-v2-border-border-base p-2",
  })

  createEffect(() => {
    const selected = period()
    const usage = summarizeUsage(usageStore && usageStore.value && usageStore.value.days, selected)
    const controls = el(
      "div",
      { class: "flex gap-1", role: "group", "aria-label": ctx.t("usage.period") },
      ...["day", "week"].map((item) =>
        el("button", {
          type: "button",
          class: `rounded-[6px] px-2 py-1 text-[11px] ${selected === item ? "bg-v2-overlay-simple-overlay-hover text-v2-text-text-base" : "text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover"} focus-visible:outline focus-visible:outline-2 focus-visible:outline-v2-border-border-focus`,
          text: ctx.t(`usage.${item}`),
          "aria-pressed": selected === item ? "true" : "false",
          onclick: () => setPeriod(item),
        }),
      ),
    )
    const heading = embedded
      ? controls
      : el(
          "div",
          { class: "flex items-center justify-between gap-2" },
          el("div", { class: "text-[11px] font-medium text-v2-text-text-base", text: ctx.t("usage.title") }),
          controls,
        )
    const metrics = el(
      "div",
      { class: "grid grid-cols-2 gap-2" },
      el(
        "div",
        { class: "flex flex-col" },
        el("div", { class: "text-[10px] text-v2-text-text-muted", text: ctx.t("usage.requests") }),
        el("div", { class: "text-[13px] font-medium text-v2-text-text-base", text: String(usage.requests) }),
      ),
      el(
        "div",
        { class: "flex flex-col" },
        el("div", { class: "text-[10px] text-v2-text-text-muted", text: ctx.t("usage.tokens") }),
        el("div", { class: "text-[13px] font-medium text-v2-text-text-base", text: `~${usage.totalTokens}` }),
        el("div", {
          class: "text-[10px] text-v2-text-text-faint",
          text: ctx.t("usage.inputOutput", { input: usage.inputTokens, output: usage.outputTokens }),
        }),
      ),
    )
    const children = [heading, metrics]
    if (!embedded) children.push(el("div", { class: "text-[10px] text-v2-text-text-faint", text: ctx.t("usage.estimateNote") }))
    root.replaceChildren(...children)
  })

  return root
}

module.exports = { renderUsageSummary }
