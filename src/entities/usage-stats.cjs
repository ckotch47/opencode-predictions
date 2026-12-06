function dateKey(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value)
  if (!Number.isFinite(date.getTime())) return undefined
  const year = String(date.getFullYear()).padStart(4, "0")
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

function shiftDateKey(value, amount) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || "")
  if (!parts) return undefined
  const date = new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]))
  if (!Number.isFinite(date.getTime())) return undefined
  date.setDate(date.getDate() + amount)
  return dateKey(date)
}

function estimateTokens(text) {
  const length = typeof text === "string" ? text.length : 0
  return Math.ceil(length / 4)
}

function nonNegativeInteger(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0
}

function normalizeDays(days, now = new Date()) {
  const today = dateKey(now)
  const cutoff = today && shiftDateKey(today, -7)
  if (!cutoff || !today || !Array.isArray(days)) return []
  return days
    .filter((day) => day && typeof day.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day.date) && day.date >= cutoff && day.date <= today)
    .map((day) => ({
      date: day.date,
      requests: nonNegativeInteger(day.requests),
      inputTokens: nonNegativeInteger(day.inputTokens),
      outputTokens: nonNegativeInteger(day.outputTokens),
    }))
}

function updateDay(store, key, update, now = new Date()) {
  if (!store || typeof store.update !== "function" || !key) return
  try {
    store.update((draft) => {
      const days = normalizeDays(draft.days, now)
      let day = days.find((item) => item.date === key)
      if (!day) {
        day = { date: key, requests: 0, inputTokens: 0, outputTokens: 0 }
        days.push(day)
        days.sort((left, right) => left.date.localeCompare(right.date))
      }
      update(day)
      draft.days = days
    })
  } catch {
    // Statistics must never prevent an otherwise valid prediction request.
  }
}

function recordRequest(store, prompt, now = new Date()) {
  const key = dateKey(now)
  updateDay(store, key, (day) => {
    day.requests += 1
    day.inputTokens += estimateTokens(prompt)
  }, now)
  return key
}

function recordResponse(store, key, text, now = new Date()) {
  updateDay(store, key, (day) => {
    day.outputTokens += estimateTokens(text)
  }, now)
}

function weekStartKey(value = new Date()) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value)
  if (!Number.isFinite(date.getTime())) return undefined
  date.setHours(0, 0, 0, 0)
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7))
  return dateKey(date)
}

function summarizeUsage(days, period = "day", now = new Date()) {
  const today = dateKey(now)
  const start = period === "week" ? weekStartKey(now) : today
  const summary = { requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 }
  if (!start || !today) return summary
  for (const day of normalizeDays(days, now)) {
    if (day.date < start || day.date > today) continue
    summary.requests += day.requests
    summary.inputTokens += day.inputTokens
    summary.outputTokens += day.outputTokens
  }
  summary.totalTokens = summary.inputTokens + summary.outputTokens
  return summary
}

module.exports = {
  dateKey,
  estimateTokens,
  recordRequest,
  recordResponse,
  summarizeUsage,
  weekStartKey,
}
