/**
 * The public model identity: `<connection>/<model>`.
 *
 * A legacy id additionally carried the SIWC registration it was minted under,
 * `<connection>@<registration>/<model>`. That registration is a credential binding, not part of the
 * identity: it is a new record on every login, so an id that embeds it cannot be persisted. Ids are
 * read through this module so a stored legacy reference keeps pointing at the same model.
 *
 * Model names may themselves contain slashes; only the first segment is the connection.
 * @param id - a catalog model id.
 * @returns the connection, the model and, for a legacy id, its registration; or undefined for a
 * string that is not a model id.
 */
export function modelIdParts(id) {
  if (typeof id !== 'string') return undefined
  const slash = id.indexOf('/')
  if (slash < 1 || slash === id.length - 1) return undefined
  const head = id.slice(0, slash)
  const at = head.indexOf('@')
  const connection = at < 0 ? head : head.slice(0, at)
  const registration = at < 0 ? undefined : head.slice(at + 1)
  if (!connection || registration === '') return undefined
  return { connection, model: id.slice(slash + 1), ...(registration === undefined ? {} : { registration }) }
}

/**
 * The same model under its stable identity.
 * @param id - a catalog model id, legacy or stable.
 * @returns the stable id, or the input unchanged when it is not a model id at all.
 */
export function canonicalModelId(id) {
  const parts = modelIdParts(id)
  return parts === undefined ? id : `${parts.connection}/${parts.model}`
}
