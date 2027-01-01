import assert from 'node:assert/strict';
import { test } from 'node:test';
import { telemetryProblem } from './check-onnx-telemetry.mjs';

const CALL = 'disableOnnxRuntimeTelemetry();\n';

test('a static import is refused even beside the call', () => {
  for (const line of [
    "import * as ort from 'onnxruntime-node';\n",
    "import {\n  pipeline,\n} from '@huggingface/transformers';\n",
    "import 'onnxruntime-node';\n",
    "export { Tensor } from 'onnxruntime-node';\n",
  ]) {
    assert.match(telemetryProblem(line + CALL) ?? '', /statically/, line);
  }
});

test('a load without the call is refused, and one after it passes', () => {
  for (const load of ["require('onnxruntime-node')", "await import('kokoro-js')"]) {
    assert.match(telemetryProblem(`const ort = ${load};\n`) ?? '', /without calling/, load);
    assert.equal(telemetryProblem(`${CALL}const ort = ${load};\n`), null, load);
  }
});

test('types, comments and unrelated imports are not loads', () => {
  for (const source of [
    "import type { Tensor } from 'onnxruntime-node';\n",
    "/** import * as ort from 'onnxruntime-node'; */\n",
    "import { join } from 'node:path';\nconst name = 'onnxruntime-node';\n",
  ]) {
    assert.equal(telemetryProblem(source), null, source);
  }
});
