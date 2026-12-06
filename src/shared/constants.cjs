const MAX_SUGGESTION = 240
const CONTEXT_CHARS = 6000
const CONTEXT_MESSAGES = 10
const MAX_CONTEXT_MESSAGES = 50
const HISTORY_DIRECTORY = [".opencode", "predictions-history"]
const HISTORY_FILE_LIMIT = 32 * 1024
const HISTORY_LIMIT = 20
const EVENT_CAPTURE_ONLY = false

const INSTRUCTION = [
  "This is an app-generated request for a suggested next user message. The user did not write this message.",
  "Predict this user's next message from the whole conversation. Before choosing a new content question, consider whether they want an operation on material already produced. The object may be the assistant's own answer, a draft, a list, a comparison, or an external artifact. They may want to reuse it in a different form, make it easier to read or copy, obtain more items of the same kind, retry an earlier response after discussing its flaw, or make one precise change.",
  "Choose such a move only when the user's purpose, prior reactions, or intended use supports it. Preserve the actual object and requested deliverable; an adjacent explanation or extra content is a different action. If no transformation is supported, choose the strongest grounded question, reply, or continuation. Keep the necessary linked requirements, without inventing observations or a new agenda.",
  `Write the suggestion in the same language as the user's most recent message. Set suggestion to exactly one natural message in the user's voice, one line, at most ${MAX_SUGGESTION} characters. No alternatives or explanation. Prefer a grounded prediction; use null only if every concrete next move is arbitrary.`,
].join("\n")



module.exports = { MAX_SUGGESTION, CONTEXT_CHARS, CONTEXT_MESSAGES, MAX_CONTEXT_MESSAGES, HISTORY_DIRECTORY, HISTORY_FILE_LIMIT, HISTORY_LIMIT, EVENT_CAPTURE_ONLY, INSTRUCTION }
