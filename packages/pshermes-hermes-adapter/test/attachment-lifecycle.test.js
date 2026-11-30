import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { prepareContent } from '../src/attachments.js'
import { createPiRuntime } from '../src/pi-runtime.js'
import { createRuntime } from '../src/runtime.js'

const file = { type: 'file', attachment: { attachmentId: 'file', name: 'note.txt', bytes: 4 } }
const image = { type: 'image', attachment: { attachmentId: 'image', mediaType: 'image/png', bytes: 3, width: 1, height: 1 } }
const host = () => ({ attachments: {
  async *readFileStream() { yield Buffer.from('keep') },
  async readImage() { throw new Error('invalid image receipt') },
} })

async function withUploads(run) {
  const root = await mkdtemp(join(tmpdir(), 'pshermes-retention-'))
  const previous = process.env.PSHERMES_UPLOADS_DIR
  process.env.PSHERMES_UPLOADS_DIR = root
  try { await run(root) } finally {
    if (previous === undefined) delete process.env.PSHERMES_UPLOADS_DIR
    else process.env.PSHERMES_UPLOADS_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
}

const stagedPath = prepared => /^- (.+)$/m.exec(prepared.text)[1]

for (const [name, create] of [['Pi', createPiRuntime], ['Hermes', createRuntime]]) {
  test(`${name} startup refusal cleans its undispatched file`, async () => {
    await withUploads(async root => {
      const ctx = { ...host(), sessions: { get: () => ({ header: { cwd: root } }) },
        logger: () => ({ error() {}, warn() {} }) }
      const mappings = { get: () => ({ storedId: 'native-test', pending: false }), views: () => [] }
      const fail = async () => { throw new Error('startup refused') }
      const runtime = create(ctx, { sessionId: 's', modelRoute: { model: 'test', provider: 'test' } },
        { mappings, startPi: fail, startBackend: fail }, () => {})
      try {
        await assert.rejects(runtime.submit({ requestId: 'r', content: [file] }), /startup refused/)
        const files = await readdir(root, { recursive: true })
        assert.equal(files.some(path => path.endsWith('note.txt')), false, 'nothing was dispatched')
      } finally { runtime.dispose() }
    })
  })
}

test('failed image preparation leaves no staged file from the rejected message', async () => {
  await withUploads(async root => {
    await assert.rejects(prepareContent(host(), { sessionId: 's', content: [file, image] }), /invalid image receipt/)
    const files = await readdir(root, { recursive: true })
    assert.equal(files.some(path => path.endsWith('note.txt')), false, 'rejected input must not leak a staged file')
  })
})

test('pre-dispatch cleanup removes only its own attempt and keeps other conversation attachments', async () => {
  await withUploads(async () => {
    const retained = await prepareContent(host(), { sessionId: 's', content: [file] })
    const rejected = await prepareContent(host(), { sessionId: 's', content: [file] })
    assert.equal(await readFile(stagedPath(retained), 'utf8'), 'keep')
    assert.equal(await readFile(stagedPath(rejected), 'utf8'), 'keep')
    await rejected.cleanup()
    await rejected.cleanup()
    await assert.rejects(readFile(stagedPath(rejected)), { code: 'ENOENT' })
    assert.equal(await readFile(stagedPath(retained), 'utf8'), 'keep')
  })
})
