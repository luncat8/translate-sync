# ui drawer, link drag and walk testing

## 1 — undo buttons by the left line numbers
changed:
- editor.js: undo/redo buttons moved out of `.center` into `.rowUndo` beside the left gutter; `FIXED_W` and pane offsets updated for the symmetric 44px side columns (feature)
- style.css: `.row` grid gains the undo column; `.pane.left`/`.pane.right` offsets follow (feature)
- gui-test.js: check asserts undo/redo sit in `.rowUndo` and not in `.center` (test)
validation: `node --check` clean; 13/14 GUI checks pass in jsdom (caret-highlight check needs real layout geometry), 18/18 targeted tests pass; decisions: keep 44px spacer before the right gutter so the center column stays at exact 50%.

## 2 — link button on press, drag sets instead of toggling
changed:
- links.js: new `set(index, linked, shift)` applies one target state (idempotent, no per-row toggle); `toggle` now decides once and delegates to it, so a click on a conflicting pair still opens the picker (feature)
- editor.js: `linkPressStart/Move/End` + `linkRowAt` — pointerdown applies the first row's state, pointermove over `.linkBtn`/`.center` of any row sets it to that state, and the click that follows a release is swallowed so the press is not undone (feature)
- gui-test.js: drag check (press, drag to link, drag to unlink, untouched rows stay put) (test)
- tests/links.test.js: `set` is idempotent and Shift links a conflicting row (test)
validation: `node --check` clean; `node --test "tests/*.test.js"` 179/179; GUI checks pass (the caret-highlight one needs real layout rects).
next step: the system prompt input field moves to a drawer.

## 3 — GUI test results cost no space until available
changed:
- index.html: `#testPanel` starts `hidden`; gui-test.js clears the old lines at the start of a run and reveals the panel open only when the run produced results (feature)
- tests/dom-gui.test.js: boot asserts hidden and empty, a run asserts visible and filled (test)
- AGENTS.md: ownership line of gui-test.js follows the panel (doc)
validation: `node --check` clean; `node --test "tests/*.test.js"` 180/180 including the new dom test.
decisions: stale lines from a previous run are dropped when a run starts instead of standing in for results that do not exist yet.
next step: the system prompt input field moves to a drawer.

## 4 — the walk system prompt lives in a drawer
changed:
- index.html: `#walkPrompt` moved inside the collapsed `<details id="walkPromptDrawer">`; the open walk panel keeps only its toolbar, the drawer line and the log (feature)
- style.css: `.promptDrawer` summary and textarea styling (feature)
- llm-ui.js: `labelWalkPrompt()` writes "System prompt (default|custom)" on the closed summary, refreshed by `syncSettings` and on input (feature)
- tests/static.test.js: the prompt sits inside a drawer that starts closed (test)
- AGENTS.md: map lines for llm-ui.js and editor.js (doc)
validation: `node --check` clean; `node --test "tests/*.test.js"` 181/181; jsdom boot shows the drawer closed, the field bound, the value persisted to `settings.agentPrompt`, and the label switching both ways.
decisions: `#llmPrompt` stays in the open LLM panel — it is the one-shot instruction, not a system prompt; the walk prompt is the one `walk-cli.js dump` prints as `[walk system prompt]`. The drawer leaves the DEFAULT_SYSTEM contract alone (empty field = default, so the cached system prompt stays stable).
next step: run the walk on draft/example1 acting as the LLM.
