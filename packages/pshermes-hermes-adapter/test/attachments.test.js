import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { NO_TEXT, prepareContent, stageAttachments, uploadsRoot } from '../src/attachments.js'

const imageRef = { attachmentId: 'img-1', mediaType: 'image/png', bytes: 3, width: 1, height: 1, name: 'shot.png' }
const fileRef = (overrides = {}) => ({ attachmentId: 'file-1', name: 'report.md', bytes: 4, ...overrides })

const host = (bytes = 'file') => ({
  attachments: {
    async readImage(ref) { return { ref, data: new Uint8Array([1, 2, 3]) } },
    async *readFileStream(_ref) { yield new TextEncoder().encode(bytes) },
  },
})

const withRoot = async run => {
  const root = await mkdtemp(join(tmpdir(), 'pshermes-attach-'))
  process.env.PSHERMES_UPLOADS_DIR = root
  try { return await run(root) } finally { delete process.env.PSHERMES_UPLOADS_DIR; await rm(root, { recursive: true, force: true }) }
}

test('a file attachment is staged outside the workspace and named in the prompt', async () => {
  await withRoot(async root => {
    const prepared = await prepareContent(host('hello'), {
      sessionId: 'session-pi-1',
      content: [{ type: 'text', text: 'Summarise this.' }, { type: 'file', attachment: fileRef() }],
    })
    const staged = /^- (.+report\.md)$/m.exec(prepared.text)?.[1]
    assert(staged, prepared.text)
    assert.equal(staged.startsWith(root), true, 'staged outside the workspace')
    assert.equal(await readFile(staged, 'utf8'), 'hello')
    assert.match(prepared.text, /Attached files \(absolute paths\):/)
    assert.match(prepared.text, /^Summarise this\./)
    assert.deepEqual(prepared.images, [])
  })
})

test('an attachment-only message keeps a usable instruction', async () => {
  await withRoot(async () => {
    const prepared = await prepareContent(host(), { sessionId: 's', content: [{ type: 'file', attachment: fileRef() }] })
    assert.equal(prepared.text.startsWith(NO_TEXT), true)
  })
})

test('image references become native image parts and are not written to disk', async () => {
  await withRoot(async () => {
    const prepared = await prepareContent(host(), { sessionId: 's', content: [{ type: 'image', attachment: imageRef }] })
    assert.deepEqual(prepared.images, [{ type: 'image', data: Buffer.from([1, 2, 3]).toString('base64'), mimeType: 'image/png' }])
    assert.equal(prepared.text, NO_TEXT)
  })
})

test('oversized or excessive attachments are refused before anything is written', async () => {
  await withRoot(async root => {
    await assert.rejects(stageAttachments(host(), { sessionId: 's', content: [
      { type: 'file', attachment: fileRef({ bytes: 20 * 1024 * 1024 + 1 }) }] }), /exceeds/)
    assert.equal(uploadsRoot().startsWith(root), true)
    const many = Array.from({ length: 21 }, (_, index) => ({ type: 'file', attachment: fileRef({ attachmentId: `f-${index}` }) }))
    await assert.rejects(stageAttachments(host(), { sessionId: 's', content: many }), /at most/)
  })
})

test('a host without the attachment service fails instead of dropping the file', async () => {
  await withRoot(async () => {
    await assert.rejects(prepareContent({}, { sessionId: 's', content: [{ type: 'file', attachment: fileRef() }] }),
      /file attachments are unavailable/)
  })
})
