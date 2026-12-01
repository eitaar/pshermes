import { readFile, writeFile } from 'node:fs/promises'
import { isMap, isSeq, parseDocument } from 'yaml'
import { canonicalModelId, modelIdParts } from '@pshermes/provider/model-id'
import { localProvider as catalogProvider } from '@pshermes/provider/local-model-capabilities'

/**
 * The dsh picker group that serves the registry's dsh default.
 *
 * dsh persists its default as one provider/model pair, so the pair must name the group the live
 * catalog publishes under: every managed ChatGPT offering stays in the one plan group its
 * registration scopes, while an API-key connection gets its own group named after the connection.
 *
 * @param registry - the Canonical Model Registry; its providers decide the API-key providers.
 * @param entries - the declared dsh entries, whose authentication is the most specific evidence.
 * @param defaultId - the registry default to resolve; the saved spelling when the registry was
 *   already canonicalized, because only a registration-qualified id still states its plan fact.
 * @returns the pair to select, or undefined when the registry names no default at all.
 */
export function dshDefaultRoute({ registry, entries = [], defaultId = registry?.defaults?.dsh }) {
  if (typeof defaultId !== 'string' || defaultId === '') return undefined
  const parts = modelIdParts(defaultId)
  const model = canonicalModelId(defaultId)
  const declared = entries.find(entry => entry.id === model)
  // The plan fact follows the connection's authentication, never the id's shape: a stable id cannot
  // state it. A registration-qualified id is the one remaining piece of evidence, because only a
  // SIWC connection ever minted one, and its connection may be configured on the provider instead.
  const plan = declared?.definition?.auth === 'chatgpt'
    || registry.providers?.[parts?.connection]?.auth === 'chatgpt'
    || (parts?.registration !== undefined && registry.providers?.[parts.connection] === undefined)
  return { provider: plan ? 'pshermes' : catalogProvider(model), model }
}

/**
 * Whether pshermes may set the dsh default.
 *
 * dsh owns its default once the owner has chosen a model, so an existing override is the signal
 * that this is no longer a first run. The seed never reads or compares model names.
 *
 * @param inherited - the composed value the profile would use without an override.
 * @param override - the row's own config, empty while the owner has never edited it.
 */
export const shouldSeed = ({ override } = {}) => Object.keys(override ?? {}).length === 0

/**
 * Seed dsh's default model once, through dsh's own configuration editor.
 *
 * dsh persists a selection through `configEditor.edit`, so the seed writes the way any native choice
 * would: an override on the `agent-default-model` row. It never runs once the owner has an override,
 * never touches the profile patch itself, and reports instead of throwing when dsh cannot be edited.
 *
 * @param editor - the `configEditor` service, absent on a Host that does not compose it.
 * @param route - the pair `dshDefaultRoute` decided, or undefined when the registry names no default.
 * @returns `seeded` when the override was written, `kept` when one already existed, `unavailable`
 *   when there is nothing to seed or no editor to seed through.
 */
export async function seedDshDefault({ editor, route } = {}) {
  if (editor === undefined || route === undefined) return 'unavailable'
  const row = editor.configuration?.().find(({ entry }) => entry?.options?.id === 'agent-default-model')
  if (row === undefined || !shouldSeed(row)) return 'kept'
  await editor.edit(row.entry, current => ({ ...current, provider: route.provider, model: route.model }))
  return 'seeded'
}

const RETIRED_ROWS = ['pshermes-managed-default', 'pshermes-managed-default-bridge']
const RETIRED_ISOLATE = 'pshermesManagedDefault'

/**
 * Remove what the retired managed-default override left in a profile patch.
 *
 * Only the artefacts pshermes itself wrote are touched: the two plugin rows (top level or inside an
 * `insert` wrapper) and the isolate key that pointed the row at the bridge. Everything else in the
 * document, including the owner's own `agent-default-model` config, stays as authored.
 *
 * @param document - a parsed profile patch.
 * @returns the same document plus the artefact names that were removed.
 */
export function repairManagedDefault(document) {
  const changed = []
  if (!isSeq(document?.contents)) return { document, changed }
  // The retired isolate sat on the same row the old projection wrote, and that lookup was
  // recursive: a profile that carries the row inside an `insert` sequence keeps it there.
  const retireIsolate = item => {
    if (!isMap(item) || item.get('id') !== 'agent-default-model') return
    const isolate = item.get('isolate')
    if (!isMap(isolate) || isolate.get('agentDefaultModel') !== RETIRED_ISOLATE) return
    isolate.delete('agentDefaultModel')
    if (isolate.items.length === 0) item.delete('isolate')
    changed.push('isolate')
  }
  const prune = rows => {
    for (let index = rows.items.length - 1; index >= 0; index -= 1) {
      const item = rows.items[index]
      if (!isMap(item)) continue
      const id = item.get('id')
      if (RETIRED_ROWS.includes(id)) { rows.items.splice(index, 1); changed.push(id); continue }
      retireIsolate(item)
      const inserted = item.get('insert')
      if (!isSeq(inserted)) continue
      prune(inserted)
      // A wrapper that carried nothing else goes with the rows it inserted.
      if (inserted.items.length === 0) rows.items.splice(index, 1)
    }
  }
  prune(document.contents)
  return { document, changed }
}

/**
 * Repair this Host's profile patch once, and only when there is something to retire.
 *
 * A clean patch is read and left alone, so a restart never rewrites the owner's file or reloads the
 * profile for nothing.
 *
 * @param patchPath - this profile's patch, from `profileContext`.
 * @param read - file reader, injected by tests.
 * @param write - file writer, injected by tests.
 * @returns the artefact names removed, empty when the patch was already clean.
 */
export async function repairProfilePatch({ patchPath, read = readFile, write = writeFile }) {
  if (typeof patchPath !== 'string' || patchPath === '') return []
  const document = parseDocument(await read(patchPath, 'utf8'), { uniqueKeys: true, strict: true, stringKeys: true,
    prettyErrors: false, customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: value => value }] })
  const { changed } = repairManagedDefault(document)
  if (changed.length === 0) return []
  await write(patchPath, document.toString())
  return changed
}
