# translate-sync

Split-screen translation editor: two files side by side, lines always aligned.

Run: double-click `run.py`, or run `python3 run.py` (`py run.py` on Windows). It starts the server and opens http://localhost:5173/ (options: `PORT`, `TS_ROOT`, `NODE_BIN`).
Type or paste a path per side (a full `"C:\...\translate-sync\draft\a.txt"` from either OS is trimmed to the server root) and Open; Ctrl+1/Alt+1 copy line, Ctrl+2/Alt+2 copy sentence, Ctrl+3/Alt+3 paste back, Ctrl+G next row without a translation.
Ctrl+S (or Save project) writes the session beside the source as `<source>.sync` — both paths, line position, walk cursor, and only the settings changed from their defaults; accepted links are referenced by path (the pairs stay in `<right>.links`); Load project opens that file and puts the saved line at the top of the view. Commit is one button: the first click opens the note row and the button becomes "Commit now"; the next click commits with the date as the message (a typed note is appended to it), and the row closes.
Accepted links are saved as plain text in a companion beside the right file (`<right>.links`); saving prunes pairs no longer in either file and deletes the companion when none remain. Headless walk without a browser/LLM server: `node walk-cli.js dump|apply|prune <source> <target>` — `dump` says which row to answer next, `apply --answers <file> --accept-all --write` links what it wrote and refreshes `<source>.sync`, so the editor resumes where the script stopped (plans 0.7, 0.8).
