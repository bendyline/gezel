---
paths:
  - "packages/service/src/{security,safety,sandbox,secrets,grants,accounts}/**"
  - "packages/service/src/http/*{auth,guard,gate,scope}*.ts"
  - "packages/service/src/providers/{anthropic-cli,codex-cli}/**"
  - "packages/service/src/providers/agent-cli-env.ts"
  - "packages/core/src/security/**"
---

Before changing auth, sandboxing or credentials, read `docs/engineering/security-rules.md`, unless you already have in this session. It holds rules from past failures that the code does not show.
