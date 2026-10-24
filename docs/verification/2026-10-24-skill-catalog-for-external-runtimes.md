# Skill catalog, `/name` invocation and runtime commands for owned conversations

Date: 2026-10-24
Issue: #8 follow-up (owner request: use Pi/Hermes skills from the dsh WebUI)

## Symptom

In the dsh WebUI, a Pi- or Hermes-owned conversation showed almost no skills in
the `/` menu. A native dsh conversation in the same window showed the whole
library. Measured on one authenticated Host:

| Conversation | `skills/list` | `commands/list` |
| --- | --- | --- |
| native dsh | 182 | compact, export, feedback, goal, permission, plan |
| Hermes-owned | 1 (`diagnose-windows-sandbox-acl`, the bundled skill) | export, feedback, permission |

## Cause

`@deepseek-ai/dsh-skill` is a host-plane registry with host **and per-scope**
layers, and `dsh-web-app` deliberately disables the host `skill-filesystem` row:
local discovery belongs to the Agent Preset, which registers its provider into
that preset's layer. A native Agent inherits its preset layer through the scope
chain. An externally owned Agent has no preset, so its scope chain reaches only
the global layer, which holds the bundled provider — hence exactly one skill.

`skills/list` resolves `cwd` from the session and passes `scope: agent`, so the
registry was correct; nothing was wrong with the lookup. Only the registration
was missing.

## Fix

- `src/skill-catalog.js` mounts `@deepseek-ai/dsh-skill-filesystem` inside the
  Agent's own scope as a tiny plugin that declares `inject: ['skills']` (Cordis
  refuses an undeclared service access, and a mount on the adapter's context
  would file into the global layer instead). Discovery therefore joins only that
  conversation and disappears with it. Watching is off.
- `runtimeSkillDirs()` adds the roots the dsh defaults miss: Hermes ships
  `$HERMES_HOME/skills` (grouped into categories) and project `.hermes/skills`;
  Pi keeps user skills in `$PI_CODING_AGENT_DIR/skills` (or `~/.pi/agent`) and
  project `.pi/skills`. dsh already covers `~/.agents/skills` and project
  `.agents/skills`, which is also Pi's shared location.
- `expandSkillRoots()` widens each runtime root by one level, because dsh
  inspects only a root's immediate entries and Hermes stores
  `apple/apple-notes/SKILL.md`. Without it the whole Hermes library contributed
  zero (probe: 0 candidates for the root, 58 for the widened set).
- `src/skill-invocation.js` renders `/name` gestures for the external model. A
  native Agent gets this from dsh's model-facing skill tool pre-step hook, which
  never runs for an external runtime. The gesture grammar, the user-invocable
  filter and the `<skill_content>` block are dsh's own, so a skill behaves the
  same in both worlds. Only the prompt carries the instructions; the durable
  user message keeps exactly what the owner typed.

dsh's own preset commands (`/compact`, `/goal`, `/plan`) were deliberately not
exposed: they drive the native loop, which does not run here.

## Evidence

- Live, authenticated WebUI on the preview Host, same window and profile:
  Hermes view `skills/list` = **240** (182 dsh + 58 Hermes), native = 182, and
  the extra names are the Hermes library (`apple-notes`, `arxiv`,
  `architecture-diagram`, ...). `onlyHermes` and `onlyNative` sets were computed;
  the dsh subset matched name for name.
- Live `/` menu in a Pi-owned view listed the full catalog (user-only entries
  included, e.g. `ask-matt`, `grill-me`) next to the remaining host commands.
- `test/skill.test.js` (9 tests): gesture grammar, block order, unknown and
  model-only skills skipped, no registry → unchanged prompt, registry failure
  surfaces instead of dropping the instruction, runtime roots, one-level
  widening, scoped-plugin registration and disposal.
- `test/agent.test.js`: a Hermes submit of `/alpha and /missing do the thing`
  sends
  `/alpha and /missing do the thing\n\n<skill_content name="alpha">…` to the
  gateway while the durable `user/message` holds only the typed text, and a
  skill lookup failure sends nothing.
- `test/pi.test.js`: the same assertion at the Pi runtime seam.
- Combined installed-SDK plus authenticated-browser suite: **171/171**, zero
  skips, including the model-selector fixture that creates Hermes and Pi views
  through the real dsh selector.

## Runtime commands

The same scope layer carries the runtime's own slash commands, because the owner
of a Pi or Hermes conversation is the runtime, not dsh's loop.

- `src/runtime-commands.js` registers each catalog entry through a scoped plugin
  that declares the `commands` dependency, so these definitions shadow nothing
  outside that Agent's scope. Names dsh already provides for the Agent are left
  alone: silently replacing dsh's `/export` with the runtime's would be a
  surprise, not a feature.
- Hermes: `commands.catalog` supplies the catalog (`hermesCommands` drops its
  skill entries, which the skill menu already lists, and adds subcommand hints)
  and `slash.exec` executes one. The catalog is read at mount, when a Hermes
  view already starts its backend.
- Pi: `get_commands` supplies the catalog (`piCommands` drops `source: 'skill'`)
  and running one submits `/name args` as a prompt, which is how Pi expands its
  own commands. The catalog is read after the first turn in that view, so a
  lazily started Pi child is never spawned just to fill a menu.

Measured live in the authenticated WebUI after the change: a Hermes view lists
**98** commands (dsh's 3 plus about 95 Hermes ones such as `agents`,
`approvals`, `branch`, `compress`, `help`, `model`, `plan`), a native
conversation still lists 6, and a Pi view lists dsh's 3 until its first turn.

## Limits

- Not live-confirmed: that a real Hermes or Pi model answered a prompt carrying
  an expanded skill. The unit and agent-level tests assert the exact submitted
  prompt, and the menu is live, but the preview Host's non-model-routed views do
  not reach a backend (a plain create without a model route leaves the runtime
  `not-started`), so the round trip was not reproduced there.
- Skill resources (relative files, scripts) are not shipped to the external
  runtime; only the instruction body and the resource hint are sent. A skill
  that tells the model to read a bundled file will not find it unless the
  working directory happens to contain it.
- The catalog is read at mount time, so a skill created later in the same
  conversation appears only after the view is remounted (Host restart or a new
  conversation).
- A Hermes command that rewrites native history (for example `/compact`) leaves
  the stored fingerprint stale, so the next send asks for reconciliation exactly
  like any other native divergence.
- dsh commands and a runtime command of the same name cannot both be reachable;
  dsh keeps `export`, `feedback`, `permission`, `goal` and `plan`.
- A Pi command runs a turn, so its menu item stays pending until that turn
  settles; an unknown `/name` still reaches Pi by typing it as a message.
