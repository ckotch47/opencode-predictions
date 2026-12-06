const { MAX_SUGGESTION, CONTEXT_CHARS, CONTEXT_MESSAGES, MAX_CONTEXT_MESSAGES, INSTRUCTION } = require("../shared/constants.cjs")
const { trim } = require("../shared/dom.cjs")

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

function buildPrompt(messages, requestedCount = CONTEXT_MESSAGES) {
  const count = Math.max(1, Math.min(MAX_CONTEXT_MESSAGES, Math.floor(Number(requestedCount) || CONTEXT_MESSAGES)))
  const parts = []
  for (const message of messages.slice(-count)) {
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
module.exports = { parseSuggestion, buildPrompt, chooseModel }
