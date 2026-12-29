# OpenRouter fixtures

Entries copied from OpenRouter's public model lists on 2026-12-29, with fields
Gezel does not read removed. No key was used to fetch them and none is in here.

| File | List |
|---|---|
| `models.json` | `GET /api/v1/models` |
| `images.json` | `GET /api/v1/images/models` |
| `speech.json` | `GET /api/v1/audio/speech/models` |
| `stt.json` | `GET /api/v1/audio/transcriptions/models` |

The chat streams in `testing/fake-openrouter.ts` are written from OpenRouter's
documentation. `scripts/check-openrouter.mjs` checks them against the real
service.
