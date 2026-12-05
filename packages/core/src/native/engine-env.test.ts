import { describe, expect, it } from 'vitest';
import {
  isInheritedEngineSetting,
  nativeEngineEnv,
  withoutInheritedEngineSettings,
} from './engine-env.js';

describe('native engine env', () => {
  it('drops every inherited llama.cpp setting, in any case', () => {
    const env = withoutInheritedEngineSettings({
      LLAMA_ARG_TOOLS: 'all',
      LLAMA_ARG_HOST: '0.0.0.0',
      LLAMA_SERVER_ROUTER_PORT: '8080',
      LLAMA_SERVER_CHILD_MODE: 'download',
      LLAMA_API_KEY: 'inherited-key',
      llama_arg_tools: 'all',
      PATH: '/usr/bin',
    });
    expect(env).toEqual({ PATH: '/usr/bin' });
  });

  it("keeps Gezel's own and ggml's variables", () => {
    for (const name of [
      'GEZEL_LLAMA_SERVER_BIN',
      'GGML_CUDA_DISABLE_GRAPHS',
      'HIP_VISIBLE_DEVICES',
    ]) {
      expect(isInheritedEngineSetting(name)).toBe(false);
    }
  });

  it('lets the launch set what it chooses, over anything inherited', () => {
    const env = nativeEngineEnv(
      { LLAMA_API_KEY: 'launch-key', PATH: '/engine/bin' },
      { LLAMA_API_KEY: 'inherited-key', LLAMA_ARG_TOOLS: 'all', HOME: '/home/a', PATH: '/usr/bin' },
    );
    expect(env).toEqual({ HOME: '/home/a', LLAMA_API_KEY: 'launch-key', PATH: '/engine/bin' });
  });
});
