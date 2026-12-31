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
next step: GUI test results panel only when available.
