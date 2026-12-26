# findings / pitfalls / skills

- Size each textarea to its own side height, not the paired row height: stretching to row height makes empty/short cells look like tall rows after Enter, and a scrollHeight correction measured against row height can silently clip a side whose wrap estimate undercounts. (0.1 fix)
- Sentence copy must read the live caret (`selectionStart` of the focused cell), not only a cached offset updated via `selectionchange` — the cache lags focus/render races and picks the wrong segment. (0.1 fix)

- Classic (non-module) scripts share one global lexical scope: a top-level `const TS` in two files is a SyntaxError that kills the later file. Declare shared globals once in the first-loaded file; `node --check` per file cannot catch this — a DOM smoke load can. (0.1)

- Chrome reserves Ctrl+1..3 for tab switching and they cannot be intercepted there; bind Alt+1..3 (via `event.code`, since Alt changes `event.key`) and duplicate the actions as toolbar buttons. (0.1)
- A canvas word-wrap estimate can mispredict CSS wrap (tabs, space runs): correct visible rows once against the real textarea `scrollHeight` and rebuild the row prefix, instead of trusting the estimator everywhere. (0.1)
- `navigator.clipboard.readText()` throws NotAllowedError without permission in many contexts; a modal paste dialog is the reliable fallback for paste-back flows. (0.1)
- A native Range across a paired grid includes the opposite pane because of DOM order; separate per-side text containers preserve alignment while keeping selection local. Positioned line cells need explicit newline markers for native selection boundaries. Pin only range endpoints during virtualization and copy from logical offsets, since native `Selection.toString()` cannot include unmounted rows. (0.1)
- LLM discovery should count only a successful JSON `/models` response as an LLM; a root HTTP 200 can be an unrelated web app. Normalize CRLF before matching `## left data:` / `## right data:` headers. (LLM-api-call)
