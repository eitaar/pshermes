import { createHash } from 'node:crypto'
import { mkdir, open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

// Attachments arrive already admitted by dsh: a decoded image/file reference,
// never bytes. Files are staged outside the workspace and referenced by path;
// images travel as native image input.
const FILE_CAP = 20 * 1024 * 1024
const MESSAGE_CAP = 50 * 1024 * 1024
const MAX_FILES = 20

export const NO_TEXT = 'See the attached files.'
export const uploadsRoot = () => process.env.PSHERMES_UPLOADS_DIR ?? join(tmpdir(), 'pshermes-uploads')

const safeName = name => {
  const leaf = basename(String(name ?? 'file')).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim()
  return (leaf || 'file').slice(-120)
}

const writeOnce = async (path, stream, signal) => {
  const handle = await open(path, 'wx')
  let bytes = 0
  try {
    for await (const chunk of stream) {
      signal?.throwIfAborted()
      bytes += chunk.byteLength
      if (bytes > FILE_CAP) throw new Error(`attached file exceeds ${FILE_CAP} bytes`)
      await handle.write(chunk)
    }
  } finally { await handle.close() }
  return bytes
}

/**
 * Stage every file reference for one message and describe it in prompt text.
 * The model gets an absolute path; nothing is copied into the workspace.
 */
export async function stageAttachments(ctx, { sessionId, content, signal }) {
  const files = content.filter(part => part.type === 'file')
  if (files.length > MAX_FILES) throw new Error(`at most ${MAX_FILES} files per message`)
  const directory = join(uploadsRoot(), String(sessionId ?? 'session'))
  const lines = []
  let total = 0
  for (const [index, part] of files.entries()) {
    signal?.throwIfAborted()
    const ref = part.attachment
    if (!ref || typeof ctx.attachments?.readFileStream !== 'function') throw new Error('file attachments are unavailable in this Host')
    if (!Number.isSafeInteger(ref.bytes) || ref.bytes > FILE_CAP) throw new Error(`attached file exceeds ${FILE_CAP} bytes`)
    total += ref.bytes
    if (total > MESSAGE_CAP) throw new Error(`attachments exceed ${MESSAGE_CAP} bytes per message`)
    await mkdir(directory, { recursive: true })
    const stamp = createHash('sha256').update(String(ref.attachmentId)).digest('hex').slice(0, 8)
    const path = join(directory, `${String(index).padStart(2, '0')}-${stamp}-${safeName(ref.name)}`)
    try {
      await writeOnce(path, ctx.attachments.readFileStream(ref, signal), signal)
    } catch (error) {
      if (error?.code === 'EEXIST') throw new Error('the same attachment was already staged for this message')
      throw error
    }
    lines.push(`- ${path}`)
  }
  return lines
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
    out.push({ type: 'image', data: Buffer.from(stored.data).toString('base64'), mimeType: part.attachment.mediaType })
  }
  return out
}

/** Text plus a stable attachment block; images are returned separately. */
export async function prepareContent(ctx, { sessionId, content, signal }) {
  const text = content.filter(part => part.type === 'text').map(part => part.text).join('')
  const files = await stageAttachments(ctx, { sessionId, content, signal })
  const images = await imageParts(ctx, { content, signal })
  if (!text.trim() && !files.length && !images.length) throw new Error('message has no content')
  const body = text.trim() ? text : NO_TEXT
  return {
    text: files.length ? `${body}\n\nAttached files (absolute paths):\n${files.join('\n')}` : body,
    images,
  }
}
