# ui drawer, link drag and walk testing

## 1 — undo buttons by the left line numbers
changed:
- editor.js: undo/redo buttons moved out of `.center` into `.rowUndo` beside the left gutter; `FIXED_W` and pane offsets updated for the symmetric 44px side columns (feature)
- style.css: `.row` grid gains the undo column; `.pane.left`/`.pane.right` offsets follow (feature)
- gui-test.js: check asserts undo/redo sit in `.rowUndo` and not in `.center` (test)
validation: `node --check` clean; 13/14 GUI checks pass in jsdom (caret-highlight check needs real layout geometry), 18/18 targeted tests pass; decisions: keep 44px spacer before the right gutter so the center column stays at exact 50%.
next step: link button drag-set.
