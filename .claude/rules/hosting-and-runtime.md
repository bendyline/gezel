---
paths:
  - "packages/app/src/{supervisor,autostart,updater,uninstaller}/**"
  - "packages/app/src/*.ts"
  - "packages/app/scripts/**"
  - "packages/app/electron-builder*.yml"
  - "packages/service/src/bin/**"
  - "docker/**"
---

Before changing how the daemon starts, runs and restarts, read `docs/engineering/hosting-and-runtime.md`, unless you already have in this session. It holds rules from past failures that the code does not show.
