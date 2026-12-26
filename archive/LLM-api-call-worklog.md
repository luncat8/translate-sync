# LLM API call worklog

plan: draft/LLM-api-call.md
changed:
- run.py: cross-platform double-click launcher; starts Node, opens the browser, and cleans up the child process.
- server.js/llm.js/main.js/index.html/style.css: resilient local discovery, automatic server/model selection, rescans, and custom local URL probing.
- core.js/tests: CRLF-safe clipboard/response parsing plus LLM probe/chat integration coverage.
validation: L0 syntax checks pass; full `node --test tests/*.test.js` 22/22; DOM smoke 4/4 (startup select, offline rescan, custom probe, send/parse/paste/log); launcher start/stop and file-API smoke pass.
decisions: scan at startup and whenever LLM mode is enabled; require a successful JSON `/models` response; prefer the first available server with models, then the saved available server or any available server; custom URLs remain local HTTP only.
pitfalls: a generic HTTP root is not proof of an LLM; Windows CRLF responses need normalization before header parsing.
next: manual check with a real LM Studio/llama.cpp server and the Windows double-click launcher.
