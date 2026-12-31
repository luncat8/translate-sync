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

## 5 — first translate run on draft/example1, the agent answering as the LLM
changed:
- draft/example1/source.txt: 8 minimal typo fixes (рукушками→ракушками, оправится→оправиться, имеющим→имеющих, соведями→соседями, компание/нех/тах, молится→молиться, отпуски→отпуска, хотя хотя→хотя бы) plus the commas those lines missed (data)
- draft/example1/target-en.txt: 16 English rows, one per source row, markup and `class` attributes preserved (data)
validation: the real page booted in jsdom against `server.js`, both files opened through the file bars, `chkSendLLM` + `chkFixSource` on, `TS.llm.chat` stubbed with the answers written by me; 16/16 requests pasted and validated, both sides saved through the file API (source 4706 B, target 2953 B), rows stay 1:1 and the target keeps the unfinished last row.
decisions: the one-shot prompt (`#llmPrompt`) is the only channel that returns fixed sources — `llm.buildPrompt({fixSource:true})` asks for a minimal left fix and the walk contract is right-side only; so the typo fixes went through the one-shot flow. Each answer omitted `## left data:` on the 8 rows that needed no fix, which is the documented shape.
pitfalls: an open click and the boot restore both call `openSide` and its awaits can land after later edits — a driver must wait for the status change, not for an `Opened` substring (finding).
next step: ask whether the batch walk should gain a `left data:` channel so typo fixes ride the walk too.

## 6 — the one-shot instruction moves into a drawer as well
changed:
- index.html: `#llmPrompt` inside the collapsed `<details id="llmPromptDrawer">`, so the LLM panel shows only its toolbar row and the drawer line (feature)
- style.css: `#llmPrompt`/`#walkPrompt` share one rule; the duplicated block is gone (dedup)
- tests/static.test.js: both prompt fields sit inside drawers that start closed (test)
validation: `node --test "tests/*.test.js"` 181/181; `node --check` n/a (markup and styles only).

## 7 — the walk decides whether the source needs a fix, then translates
changed:
- agent.js: the answer contract gains an optional `left:` block — the fixed consumed source rows; `parseAnswer` reads it, `validateAnswer` requires as many lines as `consumed`, `leftFix` treats an echoed block as the no-fix decision; `stepOnce` splices the source before the right side, records the op for `revertRun`, links the fixed text, logs `source fixed`, and `flushSave` writes the source when a step fixed it (feature)
- agent.js: `DEFAULT_SYSTEM` asks for the source decision first (typo/broken word/missing comma only, never rewording a correct line), `maxTokensFor` reserves room for the left echo (prompt)
- walk-cli.js: `apply` splices left fixes, links the fixed text, writes the source file on `--write` and shows `[source result]` in a dry run; `dump` spells the left rule out in the answers-file contract (feature)
- tests/agent.test.js, tests/walk-cli.test.js, tests/dom-walk.test.js: parse/validate/no-fix cases, CLI dry-run and write, browser run with a source fix plus its revert (test)
validation: `node --test "tests/*.test.js"` 184/184; the browser test shows the fixed source saved to `l.txt`, in the buffer and gone again after `revertRun`.
decisions: the left block is a fix, not a rewrite — the prompt forbids touching a correct row, and an echoed block is accepted as "no fix" instead of being rejected, so a chatty model cannot stall a run. Left fixes ride the same step-op log as the right side, so one revert undoes both panes.
next step: run the walk on draft/example1 as the LLM, source fixes included.

## 8 — the same example walked, source fixes included
changed:
- draft/example1/target-en.txt.links: 15 accepted pairs, the fixed source text mapped to its English row (data)
- draft/example1/source.txt.sync: project companion written by the run — paths, view line 16, cursor 16/16 (data)
validation: `node walk-cli.js apply draft/example1/source.txt draft/example1/target-en.txt --answers <file> --write --accept-all` answered as the model: `done 15, linked 0, blank 1, source fixed 8`, wrote target (16 lines) and source (16 lines). The result is byte-identical to the one-shot run of section 5 (`cmp` clean on both files), and a second `apply` with an empty answers file walks nothing: `done 0, linked 15, blank 1` with `[resume] nothing left`.
decisions: the target file was pre-filled with one empty row per source row before the walk, so the blank paragraph row keeps its place — with a 0-byte target the walk inserts from scratch and the target ends up one row short of the source, which the paired editor reads as a one-row drift.
pitfalls: blank-on-both-sides rows are skipped deterministically and do not consume a right row, so a target that has no rows at all loses the blank separators (finding goes to findings-pitfalls-skills.md).
