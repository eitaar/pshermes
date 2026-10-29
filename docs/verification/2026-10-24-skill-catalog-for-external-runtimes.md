# Skill catalog, `/name` invocation and runtime commands for owned conversations

Date: 2026-10-24
Tracking: #7 (Pi-owned chat) and #4 (Hermes-owned chat); this surface work is
separate from #8's unknown-outcome recovery.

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
  same in both worlds. The durable human message keeps exactly what the owner
  typed; the actual injected blocks are recorded separately as native
  `skill-invocation` context messages (see the preview correction below).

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
  `<skill_content name="alpha">…\n\nand /missing do the thing` to the gateway
  while the durable human message holds only the typed text, and a skill lookup
  failure sends nothing.
- `test/pi.test.js`: the same assertion at the Pi runtime seam.
- Combined installed-SDK plus authenticated-browser suite: **171/171**, zero
  skips, including the model-selector fixture that creates Hermes and Pi views
  through the real dsh selector.

## Runtime commands

The same scope layer carries the runtime's own slash commands, because the owner
of a Pi or Hermes conversation is the runtime, not dsh's loop.

- `src/runtime-commands.js` registers each catalog entry through a scoped plugin
  that declares the `commands` dependency, so these definitions shadow nothing
  outside that Agent's scope. Names reserved by dsh are namespaced, for example
  `/hermes-export` and `/hermes-model`, while execution still uses the native
  command name.
- Hermes: `commands.catalog` supplies the catalog (`hermesCommands` drops its
  skill entries, which the skill menu already lists, and adds subcommand hints)
  and `slash.exec` executes one. The catalog is read at mount, when a Hermes
  view already starts its backend.
- Pi: `get_commands` supplies the catalog (`piCommands` drops `source: 'skill'`)
  and running one submits `/name args` as a prompt, which is how Pi expands its
  own commands. The active view's settings read refreshes the catalog once Pi
  is ready, without requiring a first model turn. Restoring inactive views does
  not eagerly start every Pi child.

The initial registry-only probe counted **98** Hermes commands and 6 native dsh
commands. That was not evidence of usable menus or execution results: the user
subsequently reported missing Hermes candidates and invisible Pi output.

### Command delivery correction

- Reproduced Hermes's failure in the real menu: the browser logged
  `ui-commands: contribution /model collides with a host command`. dsh's stock
  `/model` and `/file` are client contributions, absent from `commands/list`;
  checking only the Host catalog missed them. Namespace collisions with both
  client contributions and Host definitions, then map the alias back to the
  original native name for execution.
- Every runtime command declares an input hint, including `[arguments]` when
  native metadata has none. Otherwise dsh does not claim argument-bearing
  input such as `/ponytail status` as a command.
- Pi's transport previously discarded all non-dialog `extension_ui_request`
  records. It now forwards them. During command execution, native `notify`,
  status, widget and editor-text output, plus visible custom-message text, are
  returned through dsh's `command/done` text instead of the fabricated
  `/<name> finished` message. ANSI terminal controls are removed; retained
  command text is bounded to 100,000 characters. Custom messages with
  `display: false` stay hidden.
- Error notifications and `extension_error` events become command error
  results. A handled command that failed while leaving Pi verifiably idle
  clears its pending marker; the next command remains usable. Transport loss
  still retains unknown-outcome state and is never automatically retried.
- Commands now hold the same Agent busy/cancellation boundary as prompts.
  Late catalog responses cannot register commands after teardown.

Real WebUI checks, using newly created verification conversations and no model
inference or delegation:

| Runtime | Action | Observed result |
| --- | --- | --- |
| Hermes | Type `/status`, pick the candidate, submit | Candidate visible; command card contains `Hermes TUI Status`, exact native session and model information |
| Pi | `/ponytail status` | Command card contains `Ponytail: current full • default full` |
| Pi | `/subagents-guide too many` | Native argument rejection shown as an error card (`Usage: /subagents-guide [topic]`); no child launched |
| Pi | `/ponytail status` after the error | A second successful result in the same view |

The test `owned command menus execute Hermes status and retain Pi native output
and errors` in `test/client-browser.test.js` drives these same interactions,
asserts the exact selected session, and tests visible results rather than only
catalog counts. Focused regressions were first observed failing on the
collision and discarded notifications. The combined installed-SDK plus
real-browser suite now passes **187/187**, zero skips. LSP probing returned no
usable result, so no LSP-clean claim is made.

## Invocation corrections after the original catalog delivery

The original catalog counts and unit-level prompt assertions did not establish
that a real `/name` turn worked. Owner reports exposed two adapter defects:

- `64f1e84`: reading the undeclared `workingDirectory` service threw before
  submit. The caller now supplies the existing Session cwd. Resolved gestures
  are removed from the runtime text, with instruction blocks first, so Pi does
  not consume the leading slash as one of its own commands.
- `deef2c4`: looking up skills under `agent.ctx` missed the Agent's skill layer.
  Lookups now use the actual owning Agent, as dsh's registry expects. A bare
  `/grill-me` was then verified in a real Pi native transcript with the injected
  `<skill_content name="grill-me">` block.

The separate bare-chip send/caret observations in the dsh composer are not proof
that these adapter defects were absent. Automatic `superpowers` skill content
was confirmed by the owner to come from jev-skill-router; it is not an injection
failure or an unresolved wrong-skill diagnosis.

## Clickable skill preview correction

Delivery state: implemented and verified in the local preview; the preview
context-recording changes are still uncommitted at this documentation checkpoint.
`origin/main` includes the invocation corrections through `deef2c4`, not this
new sent-chat decoration yet.

Composer skill chips already opened `SKILL.md` through dsh's native sidebar in
both runtimes. Sent messages stayed plain text: native Chat decorates only names
confirmed by a following `skill-invocation` context, not arbitrary slash tokens
or today's catalog. The adapter had sent the instructions to the runtime without
recording that context in its cached display log.

Both runtimes now append the actual injected block as a separate `user/message`
with source `{kind: 'skill-invocation', name, form: 'instructions'}`, after the
unchanged human message and before the first assistant step. The native skill
chip then uses the catalog's path and the standard read-only file preview;
filesystem access checks are unchanged. Inspection sends no model prompt.

Verification on the local preview:

- The Hermes and Pi runtime regressions first failed (one human message but no
  skill context), then passed with the native source, exact injected content,
  append surface operation and ordering assertions.
- New browser regression picks a filesystem skill in each fresh owned composer,
  clicks the chip, switches the stock viewer to Plain text and compares its
  first 500 characters with the actual local file. Neither view acquires a
  human message or model turn.
- Real `/caveman Reply with exactly SKILLPREVIEWOK. Do not run tools.` turns:
  Pi `session-pshermes-pi-39f6f869-779b-4819-95b4-802ff7221f1b` and Hermes
  `session-pshermes-hermes-70e0d314-18b0-4cb2-ab60-542f5e1b302c` both rendered
  a clickable skill in the sent bubble. Each opened the native preview at the
  session-scoped address of `~/.agents/skills/caveman/SKILL.md`, also after
  reloading the page.
- Prior transcript rows without invocation evidence remain unchanged; this is
  not a migration or proof of earlier injection.
- Combined installed-SDK and authenticated-browser suite: **202/203 pass**,
  zero failures, one skipped opt-in isolated Pi-question fixture. Browser
  helpers now wait for a genuinely new ID even when creating the same runtime
  twice, and poll cold Pi readiness through short RPCs rather than one eval
  longer than the browser CLI socket timeout. Syntax and diff checks pass;
  active LSP probes timed out on all six changed JavaScript files, so LSP
  cleanliness is unconfirmed.

## Limits

- The live expanded-skill turns above establish injection and clickable display,
  not general model adherence to arbitrary skill instructions.
- Skill resources (relative files, scripts) are not shipped to the external
  runtime; only the instruction body and resource hint are sent. On this local
  machine a runtime may read the hinted absolute directory through its own
  tools and permissions; remote resource availability is not established.
- The catalog is read at mount time, so a skill created later in the same
  conversation appears only after the view is remounted (Host restart or a new
  conversation).
- A Hermes command that rewrites native history (for example `/compact`) leaves
  the stored fingerprint stale, so the next send asks for reconciliation exactly
  like any other native divergence.
- Existing dsh Host commands are not removed by namespacing. Runtime commands
  with conflicting names are reachable through their `hermes-` / `pi-` alias.
- Pi interactive TUI-only controls such as `ctx.ui.custom()` are not available
  over RPC. A handled command returning no text explicitly reports that limit;
  this does not implement its terminal interface. Built-in interactive commands
  absent from `get_commands` have not been added here.
- Notifications emitted after command settlement are not collected into that
  command's result. Persistent/live status widgets outside command execution
  are not a full reproduction of Pi's terminal UI.
