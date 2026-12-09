# Model server fixtures

One folder per server type ("flavor"). `flavors.test` fails when a flavor in
`flavors.ts` has no `models.json` here, so a new flavor arrives with a real reply.

| Flavor | Files | Source |
|---|---|---|
| `generic`, `llama-cpp` | `models.json` | Recorded 2026-12-06 from a gateway in front of llama-server b12973 (address and key removed) |
| `llama-cpp` | `models-llama-server.json` | Recorded 2026-12-08 from llama-server b12977 itself, started without a vision projector (`architecture.input_modalities: ["text"]`) |
| `lm-studio` | `models.json`, `api-v1-models.json`, `api-v0-models.json` | Written from LM Studio's docs (lmstudio.ai/docs/developer, REST endpoints) and a 0.4.16 server log in its bug tracker, 2026-12-06. `loaded_context_length` is not in the docs; real servers send it. Not yet recorded from a running LM Studio |
| `vllm` | `models.json`, `overflow.json`, `tool-calling-off.json` | Written from vLLM v0.34.0's source (`ModelCard`, `renderers/params.py`, `error_response.py`, `online_renderer.py`), 2026-12-06. Not yet recorded from a running vLLM |

Replace a written fixture with a recording when one is available.
