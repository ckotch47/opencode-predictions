const { Schema } = require("effect")
const { Ipc } = require("@opencode/plugin/gui")
const crypto = require("node:crypto")
const { HISTORY_DIRECTORY, HISTORY_FILE_LIMIT, HISTORY_LIMIT, MAX_SUGGESTION } = require("../shared/constants.cjs")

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
module.exports = { historyToken, historyIdentity, historyPayload, safeErrorCode, createDiskHistoryStore }
