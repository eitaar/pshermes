/**
 * Skill discovery for externally owned conversations.
 *
 * dsh keeps the skill registry in the host plane but lets an Agent Preset own
 * local discovery, so a native Agent reads its preset's layer plus the global
 * one. An external runtime Agent has no preset layer, so the registry would
 * answer with the bundled skills only. This mounts the same filesystem
 * provider into that Agent's scope, and adds the runtime's own skill
 * directories on top of the dsh defaults.
 *
 * @module pshermes-hermes-adapter/skill-catalog
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readdir } from 'node:fs/promises'
import { hostModule } from './host-modules.js'

const environment = (env, key) => {
  const value = env[key]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/**
 * Default skill roots that only one runtime knows about.
 *
 * Pi already reads `~/.agents/skills` and project `.agents/skills`, which the
 * dsh defaults cover, but keeps user skills in its agent directory. Hermes
 * keeps its own library under HERMES_HOME and reads project `.hermes/skills`.
 *
 * @param harness - `hermes` or `pi`.
 * @param cwd - the conversation working directory, when known.
 * @param env - environment to read roots from.
 * @returns absolute directories; missing ones are simply absent from discovery.
 */
export function runtimeSkillDirs(harness, cwd, env = process.env) {
  const home = homedir()
  const dirs = []
  if (harness === 'pi') {
    dirs.push(join(environment(env, 'PI_CODING_AGENT_DIR') ?? join(home, '.pi', 'agent'), 'skills'))
    if (cwd) dirs.push(join(cwd, '.pi', 'skills'))
    return dirs
  }
  const hermesHome = environment(env, 'HERMES_HOME')
    ?? join(environment(env, 'LOCALAPPDATA') ?? join(home, 'AppData', 'Local'), 'hermes')
  dirs.push(join(hermesHome, 'skills'))
  if (cwd) dirs.push(join(cwd, '.hermes', 'skills'))
  return dirs
}

/**
 * Widen each root by one level.
 *
 * dsh inspects only the immediate entries of a root, so a library that groups
 * skills into categories (Hermes ships `apple/apple-notes/SKILL.md`) would
 * otherwise contribute nothing. The root itself stays in the list for flat and
 * directly nested skills.
 *
 * @param roots - candidate roots, in precedence order.
 * @returns the roots plus their immediate subdirectories; absent roots are kept
 *   so a root created later still matches the configured layout.
 */
export async function expandSkillRoots(roots) {
  const expanded = []
  for (const root of roots) {
    if (expanded.includes(root)) continue
    expanded.push(root)
    let entries
    try { entries = await readdir(root, { withFileTypes: true }) } catch { continue }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue
      const child = join(root, entry.name)
      if (!expanded.includes(child)) expanded.push(child)
    }
  }
  return expanded
}

/**
 *
 * The registration files into the Agent's own scope layer, so it never joins
 * the global catalog a native conversation reads and disappears with the
 * Agent. Cordis only exposes `skills` to a context that declares it, so the
 * provider is mounted as a tiny scoped plugin; watching is off because the
 * catalog is read on demand and a watcher per conversation would be a poor
 * trade.
 *
 * @param ctx - adapter context, used to detect that a skill registry exists.
 * @param agentCtx - the Agent's scoped context; the registration belongs to it.
 * @param options.harness - runtime label deciding the extra skill roots.
 * @param options.cwd - conversation working directory, when known.
 * @param options.customSkillDirs - extra roots from configuration.
 * @param options.load - provider module override for tests.
 * @returns an async disposer, or undefined when no skill registry is mounted.
 */
export async function mountSkillCatalog(ctx, agentCtx, options = {}) {
  const registry = typeof ctx.get === 'function' ? ctx.get('skills') : undefined
  if (registry === undefined || agentCtx === undefined || typeof agentCtx.plugin !== 'function') return undefined
  const load = options.load ?? (() => hostModule('@deepseek-ai/dsh-skill-filesystem'))
  const { FileSystemSkillProvider } = await load()
  const customSkillDirs = await expandSkillRoots([...(options.customSkillDirs ?? []),
    ...runtimeSkillDirs(options.harness, options.cwd)])
  const config = { includeDefaultRoots: true, customSkillDirs, watch: false }
  const fiber = agentCtx.plugin({
    name: 'pshermes-skill-catalog',
    inject: ['skills'],
    apply(scoped) {
      scoped.skills.registerProvider(control => new FileSystemSkillProvider(scoped, control, config))
    },
  })
  return async () => { await fiber.dispose() }
}
