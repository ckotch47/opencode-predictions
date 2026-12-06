const { el } = require("../shared/dom.cjs")
let nextListID = 0

/** A button that opens a searchable option list in a fixed popover. */
function createSearchSelect(ctx, options) {
  let items = options.items || []
  let value = options.value || ""
  let disabled = Boolean(options.disabled)
  let placeholder = options.placeholder || ""
  let menu
  let closeOutside
  let activeIndex = -1
  const listID = `prediction-search-options-${++nextListID}`

  const label = el("span", {
    class: "min-w-0 flex-1 truncate text-[12px] text-v2-text-text-base",
    text: placeholder,
  })
  const trigger = el(
    "button",
    {
      type: "button",
      class:
        "flex h-7 w-full items-center gap-2 rounded-[6px] border border-v2-border-border-base px-2 text-left hover:bg-v2-overlay-simple-overlay-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-v2-border-border-focus",
      title: placeholder,
    },
    label,
    el("span", { class: "shrink-0 text-[10px] text-v2-text-text-faint", text: "▾" }),
  )
  trigger.setAttribute("aria-haspopup", "listbox")
  trigger.setAttribute("aria-expanded", "false")
  trigger.disabled = disabled
  if (disabled) trigger.style.opacity = "0.5"

  const root = el("div", { style: "position: relative; min-width: 220px; max-width: 320px;" }, trigger)

  const setLabel = () => {
    const selected = items.find((item) => item.value === value)
    label.textContent = selected ? selected.label : placeholder
  }

  const close = (restoreFocus = true) => {
    if (!menu) return
    if (closeOutside) {
      document.removeEventListener("mousedown", closeOutside)
      document.removeEventListener("keydown", closeOutside)
      closeOutside = undefined
    }
    menu.remove()
    menu = undefined
    trigger.setAttribute("aria-expanded", "false")
    if (restoreFocus) trigger.focus()
  }

  const select = (item) => {
    value = item.value
    setLabel()
    close()
    if (options.onChange) options.onChange(value)
  }

  const renderList = (list, query) => {
    list.replaceChildren()
    const needle = String(query || "").trim().toLowerCase()
    const visible = items.filter((item) => {
      if (!needle) return true
      return `${item.label} ${item.detail || ""}`.toLowerCase().includes(needle)
    })
    if (!visible.length) {
      activeIndex = -1
      search.removeAttribute("aria-activedescendant")
      list.append(el("div", { role: "status", style: "padding: 6px 8px; font-size: 11px; color: var(--v2-text-text-faint);", text: ctx.t("settings.model.none") }))
      return
    }
    visible.forEach((item, index) => {
      const selected = item.value === value
      const row = el(
        "button",
        {
          type: "button",
          role: "option",
          tabindex: "-1",
          "aria-selected": selected ? "true" : "false",
          "data-option-index": index,
          class:
            "flex w-full items-center gap-2 rounded-[6px] px-2 py-1 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-v2-border-border-focus",
          style: `display: flex; width: 100%; align-items: center; gap: 8px; padding: 5px 8px; text-align: left; border: 0; background: ${
            selected ? "var(--v2-overlay-simple-overlay-hover)" : "transparent"
          }; color: var(--v2-text-text-base); cursor: pointer;`,
          onclick: () => select(item),
        },
        el("span", { style: "min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px;", text: item.label }),
        item.detail
          ? el("span", { style: "flex-shrink: 0; font-size: 10px; color: var(--v2-text-text-faint);", text: item.detail })
          : undefined,
      )
      row.id = `${listID}-option-${index}`
      list.append(row)
    })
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
        "width: 100%; box-sizing: border-box; height: 28px; border: 1px solid var(--v2-border-border-base); border-radius: 6px; background: var(--v2-background-bg-base); color: var(--v2-text-text-base); font-size: 12px; padding: 0 8px;",
    })
    search.addEventListener("focus", () => {
      search.style.outline = "2px solid var(--v2-border-border-focus)"
      search.style.outlineOffset = "2px"
    })
    search.addEventListener("blur", () => {
      search.style.outline = ""
      search.style.outlineOffset = ""
    })
    const list = el("div", { style: "max-height: 260px; overflow-y: auto; padding: 4px;" })
    list.setAttribute("role", "listbox")
    activeIndex = -1
    renderList(list, "")
    search.addEventListener("input", () => {
      activeIndex = -1
      search.removeAttribute("aria-activedescendant")
      renderList(list, search.value)
    })
    search.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault()
        close()
        return
      }
      if (event.key === "Tab") {
        close(false)
        return
      }
      const optionsList = [...list.children].filter((node) => node.getAttribute("role") === "option")
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault()
        if (optionsList.length) {
          const delta = event.key === "ArrowDown" ? 1 : -1
          activeIndex = (activeIndex + delta + optionsList.length) % optionsList.length
          search.setAttribute("aria-activedescendant", `${listID}-option-${activeIndex}`)
        }
      } else if (event.key === "Enter" && activeIndex >= 0 && optionsList[activeIndex]) {
        event.preventDefault()
        optionsList[activeIndex].click()
      }
    })
    search.setAttribute("aria-label", options.searchPlaceholder || placeholder || "Search")
    search.setAttribute("role", "combobox")
    search.setAttribute("aria-autocomplete", "list")
    search.setAttribute("aria-expanded", "true")
    search.setAttribute("aria-controls", listID)
    list.id = listID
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
    trigger.setAttribute("aria-expanded", "true")
    const rect = trigger.getBoundingClientRect()
    const width = 300
    menu.style.width = `${width}px`
    menu.style.left = `${Math.max(8, Math.min(rect.left, (window.innerWidth || width) - width - 8))}px`
    menu.style.top = `${Math.round(rect.bottom + 4)}px`
    search.focus()

    closeOutside = (event) => {
      if (event && event.type === "keydown") {
        if (event.key === "Escape" && event.target !== search) close()
        return
      }
      const target = event && event.target
      if (target && (menu === target || (menu && menu.contains && menu.contains(target)))) return
      if (target && trigger.contains && trigger.contains(target)) return
      close(false)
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
module.exports = { createSearchSelect }
