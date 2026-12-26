agent friendly and agent-like system that will walk line by line and translate/update existing translation.

1. make it works. user press button, system work, show in log and update translation.

2. user set approve (link) mark. async to agent work.

3. important agent should solve causes if text has some gaps (multiple lines) in translation - should cause insert new but not replace old as 'wrong translation'. So need to push some context more then 1 line. maybe 1 previous and 1 next.

4. as server keep kv cache, good to keep system prompt part unchanged.

5. ability to start system from any line, stop.

6. by default disable thinking or set low depends on model capabilities and if api allow this.
