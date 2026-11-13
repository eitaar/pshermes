import { randomUUID } from 'node:crypto'
import { mkdir, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

// Attachments arrive already admitted by dsh: a decoded image/file reference,
// never bytes. Files are staged outside the workspace and referenced by path;
// images travel as native image input.
const FILE_CAP = 20 * 1024 * 1024
const MESSAGE_CAP = 50 * 1024 * 1024
const MAX_ATTACHMENTS = 20

export const NO_TEXT = 'See the attached files.'
export const uploadsRoot = () => process.env.PSHERMES_UPLOADS_DIR ?? join(tmpdir(), 'pshermes-uploads')

const safeName = name => {
  const leaf = basename(String(name ?? 'file')).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim()
  return (leaf || 'file').slice(-120)
}

/** Write one bounded stream; on any failure the caller removes the whole staging directory. */
const writeOnce = async (path, stream, signal) => {
  const handle = await open(path, 'wx')
  let bytes = 0
  try {
    for await (const chunk of stream) {
      signal?.throwIfAborted()
      if (!(chunk instanceof Uint8Array)) throw new Error('attachment stream returned a non-byte chunk')
      bytes += chunk.byteLength
      if (bytes > FILE_CAP) throw new Error(`attached file exceeds ${FILE_CAP} bytes`)
      await handle.writeFile(chunk)
    }
  } finally { await handle.close() }
  return bytes
}

/** Metadata-only admission check; runs before any image read so a refused message costs no memory. */
function admitAttachments(content) {
  const files = content.filter(part => part.type === 'file')
  const images = content.filter(part => part.type === 'image')
  if (files.length + images.length > MAX_ATTACHMENTS) throw new Error(`at most ${MAX_ATTACHMENTS} attachments per message`)
  let total = 0
  for (const part of [...files, ...images]) {
    const declared = part.attachment?.bytes
    if (!Number.isSafeInteger(declared) || declared < 0 || declared > FILE_CAP) throw new Error(`attached file exceeds ${FILE_CAP} bytes`)
    total += declared
  }
  if (total > MESSAGE_CAP) throw new Error(`attachments exceed ${MESSAGE_CAP} bytes per message`)
}

/** Stage one attempt; callers retain dispatched files and clean only undispatched attempts. */
export async function stageAttachments(ctx, { sessionId, content, signal }) {
  admitAttachments(content)
  const files = content.filter(part => part.type === 'file')
  if (!files.length) return { lines: [], cleanup: async () => {} }
  if (typeof ctx.attachments?.readFileStream !== 'function') throw new Error('file attachments are unavailable in this Host')
  const directory = join(uploadsRoot(), String(sessionId ?? 'session'), `${Date.now()}-${randomUUID().slice(0, 8)}`)
  const lines = []
  let written = 0
  try {
    await mkdir(directory, { recursive: true })
    for (const [index, part] of files.entries()) {
      signal?.throwIfAborted()
      const ref = part.attachment
      const path = join(directory, `${String(index).padStart(2, '0')}-${safeName(ref.name)}`)
      written += await writeOnce(path, ctx.attachments.readFileStream(ref, signal), signal)
      if (written > MESSAGE_CAP) throw new Error(`attachments exceed ${MESSAGE_CAP} bytes per message`)
      lines.push(`- ${path}`)
    }
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => {})
    throw error
  }
  return { lines, cleanup: () => rm(directory, { recursive: true, force: true }) }
}

/** Decode admitted image references into native image content parts. */
export async function imageParts(ctx, { content, signal }) {
  const images = content.filter(part => part.type === 'image')
  if (!images.length) return []
  if (typeof ctx.attachments?.readImage !== 'function') throw new Error('image attachments are unavailable in this Host')
  const out = []
  for (const part of images) {
    signal?.throwIfAborted()
    const stored = await ctx.attachments.readImage(part.attachment, signal)
    if (stored.data.byteLength > FILE_CAP) throw new Error(`attached image exceeds ${FILE_CAP} bytes`)
    out.push({ type: 'image', data: Buffer.from(stored.data).toString('base64'), mimeType: part.attachment.mediaType })
  }
  return out
}

/** Durably store tool-result images; one that cannot be stored is dropped, not fatal. */
export async function saveToolImages(ctx, parts) {
  if (typeof ctx.attachments?.saveImage !== 'function') return []
  const out = []
  for (const part of parts.slice(0, MAX_ATTACHMENTS)) {
    try {
      const data = Buffer.from(part.data, 'base64')
      if (!data.byteLength || data.byteLength > FILE_CAP) continue
      out.push({ type: 'image', attachment: await ctx.attachments.saveImage({ data, mediaType: part.mediaType }) })
    } catch { /* the text result still stands without its image */ }
  }
  return out
}

/** Text plus a stable attachment block; images are returned separately. */
export async function prepareContent(ctx, { sessionId, content, signal }) {
  const text = content.filter(part => part.type === 'text').map(part => part.text).join('')
  admitAttachments(content)
  // Images before files: a refused image must not leave a staged file behind.
  const images = await imageParts(ctx, { content, signal })
  const { lines: files, cleanup } = await stageAttachments(ctx, { sessionId, content, signal })
  if (!text.trim() && !files.length && !images.length) throw new Error('message has no content')
  const body = text.trim() ? text : NO_TEXT
  return {
    text: files.length ? `${body}\n\nAttached files (absolute paths):\n${files.join('\n')}` : body,
    images,
    cleanup,
  }
}
