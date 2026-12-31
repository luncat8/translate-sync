agent friendly and agent-like system that will walk line by line and translate/update existing translation.

1. make it works. user press button, system work, show in log and update translation.

2. user set approve (link) mark. async to agent work.

3. important agent should solve causes if text has some gaps (multiple lines) in translation - should cause insert new but not replace old as 'wrong translation'. So need to push some context more then 1 line. maybe 1 previous and 1 next.

4. as server keep kv cache, good to keep system prompt part unchanged.

5. ability to start system from any line, stop.

6. by default disable thinking or set low depends on model capabilities and if api allow this.

llm should decide is source need correction - if yes - process it, then proceed to translation if it need to be created or updated
---

decisions after review:

- walk loop in the browser (agent.js); reload ends the run, cursor restored from settings.
- v1: one request per row, sequential, no parallel/batch — easiest to test and to read in the log.
- rejected answer: setting, default stop (inspect); skip+log and retry stay available.
- undo/redo per line, not a run snapshot: edits.js records every line splice, so a row, a step
  or the whole run can be undone and redone.


