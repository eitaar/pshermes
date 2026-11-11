import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { parse } from 'yaml'
import { atLeastVersion } from './pi-rpc.js'
import { defect } from './model-registry.js'

/** Reuse the installed native schemas; no model discovery, credentials or inference. */
export async function validateNativeConfiguration(plan, dshEntry) {
  try {
    const hostRequire = createRequire(dshEntry)
    const { Config } = await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/dsh-llm-pi-ai')))
    const patch = parse(plan.writes.find(output => output.file === plan.registry.runtimes.dsh.configFile).content,
      { customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: value => value }] })
    const rows = []
    const visit = list => { for (const row of list) { rows.push(row); if (row.insert) visit(row.insert) } }
    visit(patch)
    Config(rows.find(row => row.id === 'llm-pi-ai').config)
    const root = process.env.PI_MANAGED_INSTALL_ROOT ?? join(homedir(), '.pi', 'agent', 'install')
    const version = (await readFile(join(root, 'current-version'), 'utf8')).trim()
    // Pi prunes superseded releases, so an exact version cannot be a contract. The
    // capability checks below are the real compatibility gate.
    if (!/^\d+\.\d+\.\d+$/.test(version) || !atLeastVersion(version, '1.4.0')) {
      defect('native.pi', 'a Pi installation of 1.4.0 or newer is required')
    }
    const agent = join(root, 'releases', version, 'node_modules', '@earendil-works', 'pi-coding-agent')
    const { ModelsConfigSchema } = await import(pathToFileURL(join(agent, 'dist', 'core', 'model-config.js')))
    const modelConfigValue = await import(pathToFileURL(join(agent, 'dist', 'core', 'resolve-config-value.js')))
    if (typeof modelConfigValue.resolveConfigValueOrThrow !== 'function') {
      defect('native.pi', 'installed Pi cannot resolve a command API key')
    }
    const nativeRequire = createRequire(join(agent, 'package.json'))
    const { Compile } = await import(pathToFileURL(nativeRequire.resolve('typebox/compile')))
    const pi = plan.writes.find(output => output.file === join(plan.registry.runtimes.pi.directory, 'models.json'))
    if (!Compile(ModelsConfigSchema).Check(JSON.parse(pi.content))) defect('native.pi', 'generated models fail native schema validation')
  } catch {
    defect('native schemas', 'generated configuration or installed Pi/dsh schema unavailable/invalid; check supported native installations (details redacted)')
  }
}
