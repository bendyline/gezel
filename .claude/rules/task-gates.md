---
paths:
  - "packages/service/src/tasks/**"
  - "packages/service/src/chat/*{gate,fanout,step,deliverable,handoff}*.ts"
  - "packages/service/src/chat/manager.ts"
  - "packages/core/src/{checks,tasks}/**"
  - "packages/script-stdlib/**"
---

Before changing gates, fanout, step sessions or craftbook steps, read `docs/engineering/task-gates.md`, unless you already have in this session. It holds rules from past failures that the code does not show.
