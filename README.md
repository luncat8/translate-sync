# translate-sync

Split-screen translation editor: two files side by side, lines always aligned.

Run: double-click `run.py`, or run `python3 run.py` (`py run.py` on Windows). It starts the server and opens http://localhost:5173/ (options: `PORT`, `TS_ROOT`, `NODE_BIN`).
Type a path per side and Open; Ctrl+1/Alt+1 copy line, Ctrl+2/Alt+2 copy sentence, Ctrl+3/Alt+3 paste back.
Accepted links are saved as plain text in `.translate-sync-links/` at the workspace root, one file per ordered file pair.
