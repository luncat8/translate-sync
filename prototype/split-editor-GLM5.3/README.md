# Split Editor

Dual-pane plain-text editor with line-synced scrolling, sentence-level copy/paste
between the two sides, and per-file git history — plain HTML/CSS/JS, no build step,
no dependencies, no CDN.

## Run (full features: real files + git)

    python3 server.py            # http://127.0.0.1:8765
    python3 server.py 3000 0.0.0.0   # custom port / listen on LAN (careful: file+git API)

Requirements: Python 3 (stdlib only) and `git` on PATH for the history/commit features.
The server binds 127.0.0.1 by default, so only your machine can reach it.

## Run (standalone, no server)

Open `index.html` directly (file://). The editor works in browser-storage mode:
files are imported via the Open button, content is saved to localStorage, and a
Download button appears. Git features are hidden — that is the "if git available"
behavior.

## Using it

- Open... in each pane header loads a file for that side (left / right).
- Scrolling is synced line-by-line between the panes (top line stays the same);
  each pane is scrolled to ITS OWN wrap-aware offset of that line, so panes whose
  copies wrap differently still line up.
  "discrete scroll by lines" snaps scrolling to whole lines.
  "wrap long lines" is on by default; gutter numbers stay aligned with wrapped lines.
- Selected line = the line with the caret. Its number is highlighted in BOTH panes.
  If the selected line scrolls above the view, the top visible line is highlighted.
  When the selection moves, the OTHER pane also brings the same logical line into
  view — positioned with its own wrapped heights, so a long soft-wrapped line
  counts as several visual rows (a line that wraps to N rows is N rows tall there,
  possibly a different N than in the first pane).
- Selected sentence = the dot-separated segment of the selected line containing the
  caret (empty segments are skipped). E.g. `1.2|22` -> `222`, and the matching
  sentence on the other pane (same index on the synced line) is highlighted too.
- Ctrl+1 — copy both panes' selected LINE. Ctrl+2 — copy both panes' selected
  SENTENCE. Clipboard format:

        ## left data:
        222
        ## right data:
        c

- Ctrl+3 — paste: replaces the text at the previous copy position
  (left data replaces the left range, right data the right range).
  A sentence range includes its trailing dot, so with left `1.222`, right `b.c.d`,
  clipboard `## left data:\n## right data:\nc2` the result is left `1.` and
  right `b.c2d` (exactly the example from the task description).
- Save — writes the file to disk (standalone mode: browser storage).
- Commit — commits ONLY this file to git; if the folder has no repo yet it runs
  `git init` first; unsaved changes are saved automatically before committing.
- History dropdown (per pane, above the editor) — versions of that file from git.
  Selecting one shows it read-only and highlights the lines that differ from the
  current buffer (red = line not present in current); the status bar counts lines
  that only exist in the current version.
- GUI test panel (bottom) — fill contents, set the cursor, run Ctrl+1/2/3, inspect
  the clipboard and results. "Run example test" executes the example from the task
  description end-to-end and asserts every step (12 checks). "Run wrap-sync test"
  checks the wrap-aware selected-line sync, the reveal in the other pane, discrete
  scroll alignment with different wrap heights, the virtualized rendering (only the
  visible window is in the DOM) and the incremental edit measurement (24 checks).

## Persistence

localStorage keeps: last opened files (paths in server mode, contents in standalone
mode), wrap/discrete settings, GUI-test panel visibility, scroll positions and
caret positions per pane.

## Technology choices (why)

- Vanilla JS in one page, no framework, no bundler — the requirement was
  "html js. no build"; zero runtime dependencies, works offline, easy to audit.
- Editors are real `<textarea>`s: free caret, selection, IME, accessibility.
  A transparent overlay div with identical metrics (same font/width/wrap rules)
  renders the highlights (selected line/sentence, diff) — but only for the VISIBLE
  window plus the selected line (pooled DOM nodes), never the whole text.
- Wrap-aware line model, updated incrementally: per-line wrapped heights are
  measured lazily with an offscreen mirror div (batched into a single layout),
  with a canvas measureText pre-filter so only lines that can actually wrap are
  measured; typing re-measures only the edited lines (common prefix/suffix), and
  line tops come from cum[] prefix sums. Scroll sync, gutter positioning, the
  selected-line highlight and the wrap-aware reveal all use those sums, so a
  soft-wrapped line always counts as its real number of visual rows.
- git: browsers cannot run the git CLI, so an optional stdlib-only Python helper
  server provides file IO + `git log/show/commit` (auto `git init`). Without it
  the app degrades gracefully ("if git available").
- Rejected alternatives: Monaco/CodeMirror (heavy, CDN dependency, hard to bend
  to the custom line/sentence semantics), Electron (build + packaging), contenteditable
  (caret/IME pain), isomorphic-git in-browser (virtual FS, not your real repo).

## Notes / limits

- Large files are fine: only the visible window is rendered and typing re-measures
  just the edited lines; full re-measurement happens only on open / resize / wrap
  toggle (canvas pre-filter + one batched mirror layout for wrapping lines).
- If the browser reserves Ctrl+1/2/3 (rare), use the buttons in the GUI test panel.
- Clipboard: the app tries the async Clipboard API first and falls back to an
  internal clipboard shown in the test panel ("Use as clipboard" makes Ctrl+3
  read the panel text deterministically — handy when the browser denies clipboard
  read).
- `git show` uses the current path, so renamed files show history until the rename
  only in `git log` (--follow), not in version loading.
