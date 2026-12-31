# AGENTS.md

these are not strict rules, use best.

## style

- use a single tab indentation. LF end.
const $ = id => document.getElementById(id);
- avoid deep nesting of braces { } and long if-else; flatten with early returns, helper functions, or flat data tables.
- avoid duplication of code.
- avoid allocations in the hot path (per-frame loop, sim, render): no new {}, [], object literals, closures, or string concat in the frame loop; reuse preallocated buffers / typed arrays / scratch objects; allocate once at setup, mutate in place per frame.
- comments say why and decisions only. what-code-does belongs in names.
- 0-2 comments per function is normal. 3+ usually means names or structure are wrong — rename or restructure, don't comment.
- no banners, no commented-out code, no TODOs in code — that goes to plan or findings instead.

good:
	// 2x step: halves samples, still >60fps (plan 0.3, log 11-02)
not good:
	// fixed increment i
	// loop over items

- no legacy support, no old versions, no outdated browsers, no leftovers and no over protecting from unreal edge cases. we need clean architecture.

good:
obj.action(obj.data)
obj.data.action()

not good:
getObj().data().action()

## runtime

- no internet links: vendor any lib as a local js file.

## files

- every source file starts with a 1-2 line header:
	// owns: input handling and rebinding
	// edit for: key maps, bind changes
- relevance is decided from head -12. never read a full file just to learn what it is.

- keep this map updated when ownership changes:
main.js — owns boot/wiring, file bars, clipboard actions, status line, key bindings. edit for toolbar buttons, open/save flow with pasted paths, next-gap jump, keyboard shortcuts.
llm-ui.js — owns the LLM panel, the walk panel controls and the system prompt drawer. edit for server picker, prompt fields, log rendering, walk buttons and policy selects.
gui-test.js — owns the GUI test fixture, the in-app browser checks and the hidden-until-filled results panel. edit for test text, new checks, panel visibility.
core.js — owns pure text logic (browser + Node). edit for sentence spans, clipboard format, paste rules, selections, wrap estimation, line/word diff, change navigation, pasted-path cleanup, untranslated-row search, text matching.
store.js — owns shared state, localStorage settings, file-API client and link migration. edit for settings schema, saved positions, link and project requests.
editor.js — owns virtualized paired renderer, native cell editing and scrolling. edit for row heights, caret navigation, scroll-to-top restore, center-copy buttons, row undo buttons by the left gutter, link drag presses, history markers, search highlight painting.
links.js — owns accepted-translation string pairs, derived inert/linked/failed state, severity, remote-pair picker. edit for link button states, severity colours, picker candidates, link lifetime.
link-file.js — owns Node-only link companion naming, legacy sidecar path, pruning/migration and plain-text pair format. edit for path identity, validation and serialization.
project-file.js — owns Node-only project companion naming, snapshot validation, cursor merge and its JSON format. edit for what a project save carries.
project.js — owns the browser project file: its two buttons, the snapshot it writes, what a load restores. edit for snapshot fields, restore order, Ctrl+S.
walk-cli.js — owns the headless dump/apply/prune line walk for scripted agents (Node only). edit for CLI flags, the answers-file contract, resume hint, in-place writes and the project refresh.
selection.js — owns same-pane text ranges, pointer/keyboard selection and native clipboard. edit for hit testing, selection editing and auto-scroll.
search.js — owns in-panel search: the Ctrl+F bar, last-interacted panel choice and next/prev match jumps. edit for search keys, match navigation, count display.
llm.js — owns LLM client, prompt/response formatting and request log. edit for server list, probe/chat calls and prompt templates.
agent.js — owns the line walk: window building, answer contract, applied ops, accepted-pair linking, cursor and run state. edit for walk policy, parsing, start/stop.
edits.js — owns the line-edit op log behind per-line undo/redo. edit for op recording, coalescing, position validation, revert/redo.
server.js — owns Node stdlib static serving, file API and local LLM proxy. edit for endpoints, pasted-path resolution to the root, project read/write, atomic writes.
git.js — owns Node-only Git subprocesses, bounded repository discovery and revision records. edit for Git commands, path conversion and commit/init behavior.
history.js — owns browser Git history controls, per-session cache and diff recomputation. edit for revision selectors, change navigation, diff inspector, save, and the one-button dated commit.
style.css — owns all presentation. edit for layout and row/gutter/center styling.
run.py — owns cross-platform double-click launcher. edit for Node discovery, startup, browser opening and process cleanup.
tests/ — node --test pure-logic, walk, edits, path, project and LLM proxy tests; dom-*.test.js load the real page in jsdom through dom-harness.js and skip themselves unless `npm i --no-save jsdom` was run (stubbed links come from links-stub.js).
experiments/ — node measurement scripts.
- new code goes to its owner, never appended "because the file is already there". no owner exists -> new file + header + map entry.
- Keep files under ~600 lines where practical. Go beyond that only with a reason
- moves are pure moves: contiguous ranges, snap to enclosing declarations, no behavior change.
- refactor or dedup mixed into a move = defect. separate plan, record the idea as a finding.

- findings-pitfalls.md — notes and pitfalls for LLM agents.
- skills/ — write if found a good way to do something.
- archive/ — implemented plans, worklogs.

## plans

- plan*.md is NOT the implementation log. final plan = standalone design artifact, written as if implemented today: no references to chat, to what was tried, or to what was done. usable for a fork or reimplementation.
- plan numbers (0.1, gui.1) identify subjects, not version or execution order. ok to continue old numbers by subject and implement in any useful order.
- drafts (0.1.x-draft.md) — human thoughts about goals and design. user prompts may be stored as drafts to keep a reference of the global task.

## worklogs

- worklog = index + evidence, not a diary. it has two future readers: the agent bisecting a regression into this change, and whoever forks or reimplements.
- worklog is named after its plan: archive/0.1.0-plan.md -> archive/0.1.0-worklog.md.
- entry <= 15 lines:
	plan id
	changed: file + nature (move/feature/fix), one line each
	validation: what ran, result, key numbers
	decisions and why — the only part anyone rereads
	pitfalls: one line here, full note in findings
	next step suggestion
- never record: plan restatement, attempt narrative, code walkthrough. git already has the diff.
- placement of process text:
	archive/ — how it was done
	findings — reusable lessons
	README — how to run only, <=10 lines, changes only when run instructions change
	in-game help / tooltips — written as if the product shipped today
- dev-process text anywhere else (README, in-game help, UI, tooltips) = defect.
- "we added a button to sum a and b" never exists outside archive/.

## experiments

- experiments/ — node measurement scripts.
- logs are machine format: fixed keys, fixed units, one line per metric.
	fps_pre=58 fps_post=61 step=2x plan=0.3
	a log a human must parse is a defect.
- comparison = a ~15-line node script: diff two logs by key, flag |delta| > 5%. conclusion (1 sentence + numbers) -> findings, raw stays in logs.
- keep only runs that produced a decision. prune the rest when the plan closes.

## Validation

Scope = blast radius of the change. Never "run everything to be safe".

| Level | What | When | Cost |
|---|---|---|---|
| L0 | `node --check` on changed scripts | Every edit batch | Seconds |
| L1 | Targeted smoke of the touched area (e.g. `dom_smoke`) | After a behavior change or a code move | Short |
| L2 | Full suite + manual pass list | Plan completion, handoff, or shared/boot files touched | Long |

- Leaf file touched: run L1 at most.
- Shared or boot file touched (`index.html`, script load order, global namespace, composer, event bus): run L2.
- A previous stage's validation still stands until something it covers changes. Do not rerun to feel safe.
- Batch checks at checkpoints. Never run per file inside one move. Running the full suite is wasted CPU.
- Manual pass list (look, sound, feel, interaction) lives in the plan.
- commit must be logical change that passes L0 and L1 on its own (keeps `git bisect` reliable).

## workflow

- start work with review of the previous task: it was done by another agent and you can find a better way or real issues.
- fix in place, one line in your own worklog. no test reruns: previous stage already validated it, rerun only your fix itself.
- review next step plan. improve it if have a concrete reason, then implement.
- write `archive/*-worklog.md`
- separate planning from implementation: commit plans and drafts to github separate from implementation and worklogs. no PR, push to gh.

after commit:
- if user can visually inspect: ask is change looks as expected
- suggest continue work or stop

if user select or ask to stop: end the job with a next step suggestion (prompt to next agent).

## sandbox

- git push returns "Invalid username or token" is ok, no need to investigate or report - i will apply manually

## current workstream

[rewritten each phase, never accumulated. only constraints that matter right now. delete lines that stopped mattering.]

e.g. splitting ui.js per plan 0.4: dom_smoke after each move, benches at end only.
e.g. experiment loader derives scripts from index.html and runs them in one VM context.

if something is not clear or you have better idea than draft - ask user with few variants, do not guess what user mean.


## housekeeping

- this file is editable law: a rule that produced a bad outcome gets fixed in place, never worked around.
- prune dead rules when a plan closes.
