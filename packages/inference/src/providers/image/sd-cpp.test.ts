import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ImageModelAuxiliaryFileSchema } from '@bendyline/gezel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MODEL_CFG_DEFAULTS,
  MODEL_SAMPLER_DEFAULTS,
  MODEL_SAMPLE_STEP_DEFAULTS,
  StableDiffusionCppProvider,
  parseSamplingProgress,
  withoutEngineDirectives,
} from './sd-cpp.js';
import { ImageEngineNotInstalledError, type ImageGenerationProgress } from './types.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Exercise the provider against an injected fetch rather than a real sd-server. */

let modelsRoot: string;

beforeEach(async () => {
  modelsRoot = await mkdtemp(join(tmpdir(), 'sd-cpp-test-'));
});

afterEach(async () => {
  await rm(modelsRoot, { recursive: true, force: true });
});

async function installModelManifest(
  id: string,
  name: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  await mkdir(join(modelsRoot, id), { recursive: true });
  await writeFile(
    join(modelsRoot, id, 'manifest.json'),
    JSON.stringify({
      id,
      name,
      approxSizeBytes: 1,
      installedAt: new Date().toISOString(),
      ...extra,
    }),
    'utf8',
  );
}

describe('StableDiffusionCppProvider.generate', () => {
  it('says the engine is not installed when nothing was configured to listen', async () => {
    // An npm install has no sd-server binary and no URL: the factory falls back
    // to the default loopback address with `configured: false`. Refusing the
    // connection there used to read as "unreachable" and reach the CLI as a 500.
    const refused: typeof fetch = async () => {
      throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    };
    const unconfigured = new StableDiffusionCppProvider({
      baseUrl: 'http://127.0.0.1:9081',
      modelsRoot,
      configured: false,
      fetchImpl: refused,
    });
    await expect(unconfigured.generate({ prompt: 'a lighthouse' })).rejects.toBeInstanceOf(
      ImageEngineNotInstalledError,
    );

    const configured = new StableDiffusionCppProvider({
      baseUrl: 'http://127.0.0.1:9081',
      modelsRoot,
      fetchImpl: refused,
    });
    await expect(configured.generate({ prompt: 'a lighthouse' })).rejects.toThrow(
      /sd-server unreachable/,
    );
  });

  it('sends an A1111 txt2img payload and decodes images[0]', async () => {
    const pngB64 = Buffer.concat([PNG_SIGNATURE, Buffer.alloc(4, 0)]).toString('base64');
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fakeFetch: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ images: [pngB64] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl: fakeFetch,
    });

    const out = await provider.generate({
      prompt: 'a compass',
      width: 256,
      height: 128,
      steps: 14,
      seed: 7,
      negativePrompt: 'ugly',
      model: 'test-model',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://fake:9081/sdapi/v1/txt2img');
    expect(calls[0]!.body).toMatchObject({
      prompt: 'a compass',
      width: 256,
      height: 128,
      steps: 14,
      seed: 7,
      negative_prompt: 'ugly',
    });
    // `test-model` isn't a known distilled/flux model → no cfg override.
    expect(calls[0]!.body.cfg_scale).toBeUndefined();
    expect(calls[0]!.body.sampler_name).toBeUndefined();
    expect(out.png.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
    expect(out.meta.seed).toBe(7);
    expect(out.meta.steps).toBe(14);
    expect(out.meta.widthPx).toBe(256);
    expect(out.meta.heightPx).toBe(128);
  });

  it.each([
    { model: 'ming-image-0.1-design-bf16', steps: 12, cfg: 1 },
    { model: 'ming-image-0.2-design-q8', steps: 12, cfg: 1 },
    { model: 'moss-image-sft-q4', steps: 50, cfg: 3 },
    { model: 'iris-3b-f32', steps: 50, cfg: 3 },
  ])('uses $model sampling defaults and preserves PNG bytes', async ({ model, steps, cfg }) => {
    const png = Buffer.concat([PNG_SIGNATURE, Buffer.from('rgba-payload')]);
    const requests: Record<string, unknown>[] = [];
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl: async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)));
        return Response.json({ images: [png.toString('base64')] });
      },
    });
    const input = { prompt: 'An illustrated cat sticker', model };
    const out = await provider.generate(input);
    expect(requests[0]).toMatchObject({
      steps,
      cfg_scale: cfg,
      sampler_name: 'Euler',
      width: 1024,
      height: 1024,
    });
    expect(out.png).toEqual(png);
    await provider.generate({ ...input, steps: 6, width: 768, height: 1024 });
    expect(requests[1]).toMatchObject({
      steps: 6,
      cfg_scale: cfg,
      sampler_name: 'Euler',
      width: 768,
      height: 1024,
    });
  });

  it.each([
    { model: 'sdxl-base-1.0', side: 1024 },
    { model: 'sdxl-lightning-4step', side: 1024 },
    { model: 'flux-2-klein-4b-q4', side: 1024 },
    { model: 'krea-2-turbo-q4', side: 1024 },
    { model: 'animagine-xl-4', side: 1024 },
    { model: 'sdxl-turbo', side: 512 },
    { model: 'sd-turbo', side: 512 },
    { model: 'sd-1.5', side: 512 },
  ])(
    'renders $model at its training size, $side px, when no size is asked',
    async ({ model, side }) => {
      const requests: Record<string, unknown>[] = [];
      const provider = new StableDiffusionCppProvider({
        baseUrl: 'http://fake:9081',
        modelsRoot,
        fetchImpl: async (_url, init) => {
          requests.push(JSON.parse(String(init?.body)));
          return Response.json({ images: [PNG_SIGNATURE.toString('base64')] });
        },
      });
      await provider.generate({ prompt: 'a lighthouse', model });
      expect(requests[0]).toMatchObject({ width: side, height: side });
    },
  );

  it('renders Animagine at its model-card guidance, CFG 5', async () => {
    const requests: Record<string, unknown>[] = [];
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl: async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)));
        return Response.json({ images: [PNG_SIGNATURE.toString('base64')] });
      },
    });
    await provider.generate({ prompt: '1girl, silver hair', model: 'animagine-xl-4' });
    expect(requests[0]).toMatchObject({ cfg_scale: 5, width: 1024, height: 1024 });
  });

  it('routes input images to img2img for a model that supports it', async () => {
    const pngB64 = Buffer.concat([PNG_SIGNATURE, Buffer.alloc(4, 0)]).toString('base64');
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fakeFetch: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ images: [pngB64] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl: fakeFetch,
    });

    const out = await provider.generate({
      prompt: 'same craftsman, no lettering',
      model: 'sd-1.5',
      seed: 7,
      inputImages: [{ data: Buffer.from('fake-png'), mimeType: 'image/png' }],
      strength: 0.6,
    });

    expect(calls[0]!.url).toBe('http://fake:9081/sdapi/v1/img2img');
    expect(calls[0]!.body.init_images).toEqual([Buffer.from('fake-png').toString('base64')]);
    expect(calls[0]!.body.denoising_strength).toBe(0.6);
    expect(out.meta.img2imgSkippedReason).toBeUndefined();
  });

  it('drops input images for a model assessed as txt2img-only and reports the skip', async () => {
    const pngB64 = Buffer.concat([PNG_SIGNATURE, Buffer.alloc(4, 0)]).toString('base64');
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fakeFetch: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ images: [pngB64] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl: fakeFetch,
    });

    const out = await provider.generate({
      prompt: 'same craftsman, no lettering',
      model: 'krea-2-turbo-q4',
      inputImages: [{ data: Buffer.from('fake-png'), mimeType: 'image/png' }],
      strength: 0.6,
    });

    expect(calls[0]!.url).toBe('http://fake:9081/sdapi/v1/txt2img');
    expect(calls[0]!.body.init_images).toBeUndefined();
    expect(calls[0]!.body.extra_images).toBeUndefined();
    expect(out.meta.img2imgSkippedReason).toMatch(/krea-2-turbo-q4/);
  });

  it('lets an explicit installed-manifest capability override the assessment map', async () => {
    await mkdir(join(modelsRoot, 'krea-2-turbo-q4'), { recursive: true });
    await writeFile(
      join(modelsRoot, 'krea-2-turbo-q4', 'manifest.json'),
      JSON.stringify({
        id: 'krea-2-turbo-q4',
        name: 'Krea 2 Turbo',
        approxSizeBytes: 1,
        installedAt: new Date().toISOString(),
        weightsKind: 'diffusion-model',
        supportsImg2Img: true,
      }),
      'utf8',
    );
    const pngB64 = Buffer.concat([PNG_SIGNATURE, Buffer.alloc(4, 0)]).toString('base64');
    const calls: Array<{ url: string }> = [];
    const fakeFetch: typeof fetch = async (url, init) => {
      calls.push({ url: String(url) });
      void init;
      return new Response(JSON.stringify({ images: [pngB64] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl: fakeFetch,
    });

    const out = await provider.generate({
      prompt: 'edit it',
      model: 'krea-2-turbo-q4',
      inputImages: [{ data: Buffer.from('fake-png'), mimeType: 'image/png' }],
    });

    expect(calls[0]!.url).toBe('http://fake:9081/sdapi/v1/img2img');
    expect(out.meta.img2imgSkippedReason).toBeUndefined();
  });

  it("sends a reference editor's sources beside the instruction, not as an init image", async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl: async (url, init) => {
        requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
        return Response.json({ images: [PNG_SIGNATURE.toString('base64')] });
      },
    });
    const source = (name: string) => ({ data: Buffer.from(name), mimeType: 'image/png' });

    const out = await provider.generate({
      prompt: 'Put the hat from the second picture on the car.',
      model: 'flux-2-klein-4b-q4',
      inputImages: [source('car'), source('hat')],
      strength: 0.6,
    });

    expect(requests[0]!.url).toBe('http://fake:9081/sdapi/v1/txt2img');
    expect(requests[0]!.body.extra_images).toEqual([
      Buffer.from('car').toString('base64'),
      Buffer.from('hat').toString('base64'),
    ]);
    expect(requests[0]!.body.init_images).toBeUndefined();
    expect(requests[0]!.body.denoising_strength).toBeUndefined();
    expect(out.meta.img2imgSkippedReason).toBeUndefined();
    expect(out.meta.settingsNotes).toBeUndefined();

    await provider.generate({
      prompt: 'Combine them.',
      model: 'flux-2-klein-4b-q4',
      inputImages: ['a', 'b', 'c', 'd'].map(source),
    });
    expect(requests[1]!.body.extra_images).toHaveLength(3);
  });

  it('notes the sources it left out when an edit carries more than the model takes', async () => {
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl: async () => Response.json({ images: [PNG_SIGNATURE.toString('base64')] }),
    });
    const out = await provider.generate({
      prompt: 'Combine them.',
      model: 'flux-2-klein-4b-q4',
      inputImages: ['a', 'b', 'c', 'd'].map((n) => ({
        data: Buffer.from(n),
        mimeType: 'image/png',
      })),
    });
    expect(out.meta.settingsNotes).toEqual([
      'Used the first 3 of 4 source pictures; flux-2-klein-4b-q4 takes 3.',
    ]);
  });

  it('renders Qwen Image Edit at its model-card guidance with the Euler sampler', async () => {
    const requests: Record<string, unknown>[] = [];
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl: async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)));
        return Response.json({ images: [PNG_SIGNATURE.toString('base64')] });
      },
    });
    await provider.generate({
      prompt: 'Make the car blue.',
      model: 'qwen-image-edit-2511-q4',
      inputImages: [{ data: Buffer.from('car'), mimeType: 'image/png' }],
    });
    expect(requests[0]).toMatchObject({
      cfg_scale: 4,
      sampler_name: 'Euler',
      steps: 20,
      extra_images: [Buffer.from('car').toString('base64')],
    });
  });

  it('refuses an edit-only model a render with nothing to edit, before asking the engine', async () => {
    await installModelManifest('qwen-image-edit-2511-q4', 'Qwen Image Edit 2511', {
      weightsKind: 'diffusion-model',
      referenceImages: { max: 3 },
      editOnly: true,
    });
    const fetchImpl = vi.fn(async () => Response.json({ images: [] }));
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl,
    });

    await expect(
      provider.generate({ prompt: 'a lighthouse', model: 'qwen-image-edit-2511-q4' }),
    ).rejects.toMatchObject({
      code: 'image_source_required',
      message: expect.stringMatching(/^Qwen Image Edit 2511 changes a picture/),
    });
    // Named or not: the only model here edits, so a fresh picture has no model.
    await expect(provider.generate({ prompt: 'a lighthouse' })).rejects.toMatchObject({
      code: 'image_source_required',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('never lets a prompt carry engine directives', async () => {
    const requests: Record<string, unknown>[] = [];
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl: async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)));
        return Response.json({ images: [PNG_SIGNATURE.toString('base64')] });
      },
    });
    await provider.generate({
      prompt:
        'a cat <sd_cpp_extra_args>{"lora":[{"path":"C:/x.pt"}]}</sd_cpp_extra_args> and <sd_cpp_<SD_CPP_EXTRA_ARGS>extra_args>{"ad_model":"y"}</ sd_cpp_extra_args >',
      negativePrompt: '<sd_cpp_extra_args>{}</sd_cpp_extra_args>blur',
      model: 'test-model',
    });
    expect(String(requests[0]!.prompt)).not.toMatch(/sd_cpp_extra_args/i);
    expect(String(requests[0]!.negative_prompt)).toBe('{}blur');
    expect(requests[0]!.lora).toEqual([]);
    expect(withoutEngineDirectives('<sd_cpp_<sd_cpp_extra_args>extra_args>')).toBe('');
  });

  it('sends renders through the engine fetch, which downloads never use', async () => {
    const downloads = vi.fn(async () => new Response('', { status: 500 }));
    const engineCalls: string[] = [];
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl: downloads,
      engineFetchImpl: async (url) => {
        engineCalls.push(String(url));
        return Response.json({ images: [PNG_SIGNATURE.toString('base64')] });
      },
    });
    await provider.generate({ prompt: 'a lamp', model: 'test-model' });
    expect(await provider.health()).toMatchObject({ status: 'ok' });
    expect(engineCalls).toEqual(['http://fake:9081/sdapi/v1/txt2img', 'http://fake:9081/']);
    expect(downloads).not.toHaveBeenCalled();
  });

  it('surfaces unreachable-server errors with a helpful message', async () => {
    const fakeFetch: typeof fetch = async () => {
      throw new Error('ECONNREFUSED');
    };
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://nothing-here:9081',
      modelsRoot,
      fetchImpl: fakeFetch,
    });
    await expect(provider.generate({ prompt: 'x' })).rejects.toThrow(/sd-server unreachable/);
  });

  it('surfaces non-2xx responses with the status line', async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response('model not loaded', { status: 500, statusText: 'Internal Server Error' });
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl: fakeFetch,
    });
    await expect(provider.generate({ prompt: 'x' })).rejects.toThrow(/500.*model not loaded/);
  });

  it('uses distilled model defaults when callers omit steps', async () => {
    await mkdir(join(modelsRoot, 'sdxl-lightning-4step'), { recursive: true });
    await writeFile(
      join(modelsRoot, 'sdxl-lightning-4step', 'manifest.json'),
      JSON.stringify({
        id: 'sdxl-lightning-4step',
        name: 'SDXL Lightning',
        approxSizeBytes: 1,
        installedAt: new Date().toISOString(),
      }),
      'utf8',
    );
    const pngB64 = Buffer.concat([PNG_SIGNATURE, Buffer.alloc(4, 0)]).toString('base64');
    const calls: Array<{ body: unknown }> = [];
    const fakeFetch: typeof fetch = async (_url, init) => {
      calls.push({ body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ images: [pngB64] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl: fakeFetch,
    });

    const out = await provider.generate({ prompt: 'a pet shop logo', seed: 42 });

    // sdxl-lightning-4step → 4 distilled steps + CFG 1 (known distilled model).
    expect(calls[0]!.body).toMatchObject({ steps: 4, cfg_scale: 1 });
    expect(out.meta.model).toBe('sdxl-lightning-4step');
    expect(out.meta.steps).toBe(4);
  });

  it('forwards sd-server load, sampling and decode progress as distinct phases', async () => {
    const pngB64 = Buffer.concat([PNG_SIGNATURE, Buffer.alloc(4, 0)]).toString('base64');
    let logListener: ((line: string) => void) | undefined;
    const fakeSupervisor = {
      withRequest: <T>(run: () => Promise<T>) => run(),
      currentBaseUrl: () => undefined,
      ensureRunning: async () => ({
        command: 'sd-server',
        args: [],
        baseUrl: 'http://127.0.0.1:9090',
      }),
      markUsed: () => {},
      stop: async () => {},
      subscribeLogLines: (fn: (line: string) => void) => {
        logListener = fn;
        return () => {
          logListener = undefined;
        };
      },
    };
    const fakeFetch: typeof fetch = async () => {
      // Simulate two sd-server progress lines arriving while the
      // diffusion loop is running, then resolve with the final image.
      // Weights load lazily inside the first request after a launch.
      logListener?.('[sd-server]   |#########          | 49/298 - 435.57MB/s');
      logListener?.('[sd-server]   |==>                | 1/20 - 18.20s/it');
      logListener?.('[sd-server]   |======>            | 7/20 - 18.04s/it');
      logListener?.('[sd-server]   |==================>| 20/20 - 18.01s/it');
      // The VAE's weights load just before decoding; that is not a step back.
      logListener?.('[sd-server]   |##################| 251/251 - 812.81MB/s');
      // The tiled VAE decode prints a bar of its own after sampling.
      logListener?.('[sd-server]   |=>                 | 1/49 - 4.16s/it');
      return new Response(JSON.stringify({ images: [pngB64] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://127.0.0.1:9090',
      modelsRoot,
      fetchImpl: fakeFetch,
      supervisor: fakeSupervisor as never,
    });
    const events: ImageGenerationProgress[] = [];
    await provider.generate({
      prompt: 'a compass',
      onProgress: (p) => events.push(p),
    });
    expect(events).toEqual([
      { phase: 'loading_model', step: 0, totalSteps: 0 },
      { phase: 'loading_model', step: 49, totalSteps: 298 },
      { phase: 'sampling', step: 1, totalSteps: 20, secondsPerStep: 18.2 },
      { phase: 'sampling', step: 7, totalSteps: 20, secondsPerStep: 18.04 },
      { phase: 'sampling', step: 20, totalSteps: 20, secondsPerStep: 18.01 },
      { phase: 'decoding', step: 1, totalSteps: 49, secondsPerStep: 4.16 },
    ]);
    // Listener must be released once generate resolves so a future
    // generate's listener doesn't pile up alongside this one.
    expect(logListener).toBeUndefined();
  });

  it('holds the GPU lease until supervised generation finishes', async () => {
    const pngB64 = Buffer.concat([PNG_SIGNATURE, Buffer.alloc(4, 0)]).toString('base64');
    const release = vi.fn();
    const fakeArbiter = {
      registerEvictor: vi.fn(),
      acquireLease: vi.fn(async () => release),
    };
    const fakeSupervisor = {
      withRequest: <T>(run: () => Promise<T>) => run(),
      currentBaseUrl: () => undefined,
      ensureRunning: async () => ({
        command: 'sd-server',
        args: [],
        baseUrl: 'http://127.0.0.1:9090',
      }),
      markUsed: vi.fn(),
      stop: async () => {},
      subscribeLogLines: () => () => {},
    };
    const fakeFetch: typeof fetch = async () => {
      expect(release).not.toHaveBeenCalled();
      return new Response(JSON.stringify({ images: [pngB64] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://127.0.0.1:9090',
      modelsRoot,
      fetchImpl: fakeFetch,
      supervisor: fakeSupervisor as never,
      arbiter: fakeArbiter as never,
    });

    await provider.generate({ prompt: 'a compass' });

    expect(fakeArbiter.registerEvictor).toHaveBeenCalledWith('image', expect.any(Function));
    expect(fakeArbiter.acquireLease).toHaveBeenCalledWith('image');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('switches launch model + restarts the server when a request targets a different model', async () => {
    const pngB64 = Buffer.concat([PNG_SIGNATURE, Buffer.alloc(4, 0)]).toString('base64');
    const launchState = { modelId: 'flux-2-klein-4b-q4' as string | undefined };
    const stop = vi.fn(async () => {});
    const calls: Array<{ body: Record<string, unknown> }> = [];
    const fakeSupervisor = {
      withRequest: <T>(run: () => Promise<T>) => run(),
      currentBaseUrl: () => undefined,
      ensureRunning: async () => ({
        command: 'sd-server',
        args: [],
        baseUrl: 'http://127.0.0.1:9090',
      }),
      markUsed: () => {},
      stop,
      subscribeLogLines: () => () => {},
    };
    const fakeFetch: typeof fetch = async (_url, init) => {
      calls.push({ body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ images: [pngB64] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://127.0.0.1:9090',
      modelsRoot,
      fetchImpl: fakeFetch,
      supervisor: fakeSupervisor as never,
      launchState,
    });

    await provider.generate({ prompt: 'a fox', model: 'krea-2-turbo-q4' });

    // The shared holder now points at the requested model, and the
    // running server was stopped so the next ensureRunning relaunches it.
    expect(launchState.modelId).toBe('krea-2-turbo-q4');
    expect(stop).toHaveBeenCalledTimes(1);
    // krea-2-turbo-q4 is a known distilled/flux model → CFG forced to 1.
    expect(calls[0]!.body.cfg_scale).toBe(1);
  });

  it('does not restart the server when the request model matches the loaded model', async () => {
    const pngB64 = Buffer.concat([PNG_SIGNATURE, Buffer.alloc(4, 0)]).toString('base64');
    const launchState = { modelId: 'krea-2-turbo-q4' as string | undefined };
    const stop = vi.fn(async () => {});
    const fakeSupervisor = {
      withRequest: <T>(run: () => Promise<T>) => run(),
      currentBaseUrl: () => undefined,
      ensureRunning: async () => ({
        command: 'sd-server',
        args: [],
        baseUrl: 'http://127.0.0.1:9090',
      }),
      markUsed: () => {},
      stop,
      subscribeLogLines: () => () => {},
    };
    const fakeFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ images: [pngB64] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://127.0.0.1:9090',
      modelsRoot,
      fetchImpl: fakeFetch,
      supervisor: fakeSupervisor as never,
      launchState,
    });

    await provider.generate({ prompt: 'a fox', model: 'krea-2-turbo-q4' });

    expect(stop).not.toHaveBeenCalled();
    expect(launchState.modelId).toBe('krea-2-turbo-q4');
  });
});

describe('StableDiffusionCppProvider default model', () => {
  async function installModel(id: string, name: string) {
    await mkdir(join(modelsRoot, id), { recursive: true });
    await writeFile(
      join(modelsRoot, id, 'manifest.json'),
      JSON.stringify({
        id,
        name,
        approxSizeBytes: 1,
        installedAt: new Date().toISOString(),
      }),
      'utf8',
    );
  }

  function okFetch(): typeof fetch {
    const pngB64 = Buffer.concat([PNG_SIGNATURE, Buffer.alloc(4, 0)]).toString('base64');
    return async () =>
      new Response(JSON.stringify({ images: [pngB64] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
  }

  it('falls back to the first installed model when nothing is configured', async () => {
    await installModel('bbb-model', 'Bbb');
    await installModel('zzz-model', 'Zzz');
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl: okFetch(),
    });

    const out = await provider.generate({ prompt: 'x' });
    expect(out.meta.model).toBe('bbb-model');
  });

  it('uses the configured default for a request that names no model', async () => {
    await installModel('bbb-model', 'Bbb');
    await installModel('zzz-model', 'Zzz');
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl: okFetch(),
      defaultModelId: 'zzz-model',
    });

    const out = await provider.generate({ prompt: 'x' });
    expect(out.meta.model).toBe('zzz-model');
  });

  it('still lets a per-request model win over the configured default', async () => {
    await installModel('bbb-model', 'Bbb');
    await installModel('zzz-model', 'Zzz');
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl: okFetch(),
      defaultModelId: 'zzz-model',
    });

    const out = await provider.generate({ prompt: 'x', model: 'bbb-model' });
    expect(out.meta.model).toBe('bbb-model');
  });

  it('falls back when the configured default is no longer installed', async () => {
    await installModel('bbb-model', 'Bbb');
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl: okFetch(),
      defaultModelId: 'deleted-model',
    });

    const out = await provider.generate({ prompt: 'x' });
    expect(out.meta.model).toBe('bbb-model');
  });

  it('draws a fresh picture with a model that draws, even when an edit-only one is configured', async () => {
    await installModelManifest('qwen-image-edit-2511-q4', 'Aaa Image Edit', { editOnly: true });
    await installModel('sdxl-base-1.0', 'SDXL');
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl: okFetch(),
      defaultModelId: 'qwen-image-edit-2511-q4',
    });

    expect(await provider.resolveDefaultModelId()).toBe('sdxl-base-1.0');
    const out = await provider.generate({ prompt: 'x' });
    expect(out.meta.model).toBe('sdxl-base-1.0');
  });

  it('edits with a model that can when the request names none', async () => {
    await installModel('sdxl-base-1.0', 'Bbb SDXL');
    await installModel('flux-2-klein-4b-q4', 'Zzz Klein');
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl: okFetch(),
      defaultModelId: 'sdxl-base-1.0',
    });

    const out = await provider.generate({
      prompt: 'make it blue',
      inputImages: [{ data: Buffer.from('car'), mimeType: 'image/png' }],
    });
    expect(out.meta.model).toBe('flux-2-klein-4b-q4');
  });

  it('lists how each installed model edits', async () => {
    await installModel('flux-2-klein-4b-q4', 'Klein');
    await installModelManifest('qwen-image-edit-2511-q4', 'Qwen Edit', {
      referenceImages: { max: 3 },
      editOnly: true,
    });
    await installModel('krea-2-turbo-q4', 'Krea');
    await installModel('sd-1.5', 'SD 1.5');
    const provider = new StableDiffusionCppProvider({ baseUrl: 'http://fake', modelsRoot });

    const byId = new Map((await provider.listInstalledModels()).map((m) => [m.id, m]));
    expect(byId.get('flux-2-klein-4b-q4')).toMatchObject({
      editMode: 'reference',
      maxSourceImages: 3,
    });
    expect(byId.get('flux-2-klein-4b-q4')?.editOnly).toBeUndefined();
    expect(byId.get('qwen-image-edit-2511-q4')).toMatchObject({
      editMode: 'reference',
      editOnly: true,
    });
    expect(byId.get('krea-2-turbo-q4')?.editMode).toBeUndefined();
    expect(byId.get('sd-1.5')).toMatchObject({ editMode: 'img2img', maxSourceImages: 1 });
  });
});

describe('StableDiffusionCppProvider.pullModel', () => {
  it('downloads, verifies sha256, persists the manifest', async () => {
    const weights = Buffer.from('fake-weights-data');
    const sha = createHash('sha256').update(weights).digest('hex');
    const fakeFetch: typeof fetch = async () =>
      new Response(weights, {
        status: 200,
        headers: { 'Content-Length': String(weights.length) },
      });
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake',
      modelsRoot,
      fetchImpl: fakeFetch,
    });

    const events: Array<{ type: string }> = [];
    for await (const e of provider.pullModel('tiny', {
      downloadUrl: 'https://example.invalid/path/weights.gguf',
      sha256: sha,
      approxSizeBytes: weights.length,
      name: 'Tiny Model',
      weightsKind: 'checkpoint',
      auxiliaryFiles: [],
    })) {
      events.push(e);
    }
    expect(events.at(-1)?.type).toBe('done');
    expect(events.some((e) => e.type === 'progress')).toBe(true);
    expect(events.every((e) => e.type !== 'error')).toBe(true);

    const installed = await provider.listInstalledModels();
    expect(installed).toHaveLength(1);
    expect(installed[0]!.id).toBe('tiny');
    expect(installed[0]!.name).toBe('Tiny Model');

    // Weights landed at the expected path with the correct bytes.
    const saved = await readFile(join(modelsRoot, 'tiny', 'weights.gguf'));
    expect(saved.equals(weights)).toBe(true);

    const manifest = JSON.parse(await readFile(join(modelsRoot, 'tiny', 'manifest.json'), 'utf8'));
    expect(manifest.weightsKind).toBe('checkpoint');
    expect(manifest.auxiliaryFiles).toEqual([]);
  });

  it('rejects when sha256 does not match', async () => {
    const weights = Buffer.from('real-bytes');
    const fakeFetch: typeof fetch = async () => new Response(weights, { status: 200 });
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake',
      modelsRoot,
      fetchImpl: fakeFetch,
    });

    const events: Array<{ type: string; error?: string }> = [];
    for await (const e of provider.pullModel('bad', {
      downloadUrl: 'https://example.invalid/w.gguf',
      sha256: 'a'.repeat(64),
      approxSizeBytes: weights.length,
      name: 'Bad',
      weightsKind: 'checkpoint',
      auxiliaryFiles: [],
    })) {
      events.push(e);
    }
    expect(events.some((e) => e.type === 'error' && /sha256 mismatch/.test(e.error ?? ''))).toBe(
      true,
    );
    expect(await provider.listInstalledModels()).toHaveLength(0);
  });

  it('downloads diffusion-model + auxiliary files and aggregates progress', async () => {
    const unet = Buffer.from('fake-flux-unet');
    const vae = Buffer.from('fake-vae-bytes');
    const clipL = Buffer.from('fake-clip-l');
    const t5xxl = Buffer.from('fake-t5xxl');
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

    const responseFor: Record<string, Buffer> = {
      'https://hf.invalid/flux/unet.gguf': unet,
      'https://hf.invalid/flux/ae.safetensors': vae,
      'https://hf.invalid/flux/clip_l.safetensors': clipL,
      'https://hf.invalid/flux/t5xxl.safetensors': t5xxl,
    };
    const fetched: string[] = [];
    const fakeFetch: typeof fetch = async (url) => {
      const u = String(url);
      fetched.push(u);
      const body = responseFor[u];
      if (!body) return new Response('not found', { status: 404 });
      return new Response(body, {
        status: 200,
        headers: { 'Content-Length': String(body.length) },
      });
    };

    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake',
      modelsRoot,
      fetchImpl: fakeFetch,
    });

    const totalBytes = unet.length + vae.length + clipL.length + t5xxl.length;
    const events: Array<{ type: string; bytesWritten?: number; totalBytes?: number }> = [];
    for await (const e of provider.pullModel('flux', {
      downloadUrl: 'https://hf.invalid/flux/unet.gguf',
      sha256: sha(unet),
      approxSizeBytes: unet.length,
      name: 'FLUX',
      weightsKind: 'diffusion-model',
      auxiliaryFiles: [
        {
          role: 'vae',
          downloadUrl: 'https://hf.invalid/flux/ae.safetensors',
          sha256: sha(vae),
          approxSizeBytes: vae.length,
        },
        {
          role: 'clip_l',
          downloadUrl: 'https://hf.invalid/flux/clip_l.safetensors',
          sha256: sha(clipL),
          approxSizeBytes: clipL.length,
        },
        {
          role: 't5xxl',
          downloadUrl: 'https://hf.invalid/flux/t5xxl.safetensors',
          sha256: sha(t5xxl),
          approxSizeBytes: t5xxl.length,
        },
      ],
    })) {
      events.push(e);
    }

    expect(events.at(-1)?.type).toBe('done');
    expect(events.every((e) => e.type !== 'error')).toBe(true);
    expect(fetched).toHaveLength(4);

    // Aux files all use deterministic role-based filenames.
    expect((await readFile(join(modelsRoot, 'flux', 'unet.gguf'))).equals(unet)).toBe(true);
    expect((await readFile(join(modelsRoot, 'flux', 'vae.safetensors'))).equals(vae)).toBe(true);
    expect((await readFile(join(modelsRoot, 'flux', 'clip_l.safetensors'))).equals(clipL)).toBe(
      true,
    );
    expect((await readFile(join(modelsRoot, 'flux', 't5xxl.safetensors'))).equals(t5xxl)).toBe(
      true,
    );

    const manifest = JSON.parse(await readFile(join(modelsRoot, 'flux', 'manifest.json'), 'utf8'));
    expect(manifest.weightsKind).toBe('diffusion-model');
    expect(manifest.weightsFilename).toBe('unet.gguf');
    expect(manifest.auxiliaryFiles).toEqual([
      { role: 'vae', filename: 'vae.safetensors' },
      { role: 'clip_l', filename: 'clip_l.safetensors' },
      { role: 't5xxl', filename: 't5xxl.safetensors' },
    ]);
    expect(manifest.approxSizeBytes).toBe(totalBytes);

    // The terminal progress event covers the entire pull.
    const finalProgress = [...events].reverse().find((e) => e.type === 'progress');
    expect(finalProgress?.bytesWritten).toBe(totalBytes);
    expect(finalProgress?.totalBytes).toBe(totalBytes);
  });

  it('handles FLUX.2-style `llm` auxiliary role (Qwen3 / Mistral encoder)', async () => {
    // FLUX.2 Klein 4B drops the FLUX.1 T5+CLIP pair for a single LLM
    // text encoder (Qwen3-4B). The aux role `llm` flows through the
    // same pull pipeline as vae/clip_l/t5xxl; this test locks in that
    // the install writes a deterministic `llm.gguf`-ish filename and
    // the local manifest records `role: 'llm'` for the launcher to
    // re-emit as `--llm`.
    const unet = Buffer.from('fake-flux2-unet');
    const vae = Buffer.from('fake-flux2-vae');
    const llm = Buffer.from('fake-qwen3-encoder');
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

    const responseFor: Record<string, Buffer> = {
      'https://hf.invalid/flux2/unet.gguf': unet,
      'https://hf.invalid/flux2/vae.safetensors': vae,
      'https://hf.invalid/flux2/qwen3-4b.gguf': llm,
    };
    const fakeFetch: typeof fetch = async (url) => {
      const u = String(url);
      const body = responseFor[u];
      if (!body) return new Response('not found', { status: 404 });
      return new Response(body, {
        status: 200,
        headers: { 'Content-Length': String(body.length) },
      });
    };

    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake',
      modelsRoot,
      fetchImpl: fakeFetch,
    });

    const events: Array<{ type: string }> = [];
    for await (const e of provider.pullModel('flux-2-klein', {
      downloadUrl: 'https://hf.invalid/flux2/unet.gguf',
      sha256: sha(unet),
      approxSizeBytes: unet.length,
      name: 'FLUX.2 Klein 4B',
      weightsKind: 'diffusion-model',
      auxiliaryFiles: [
        {
          role: 'vae',
          downloadUrl: 'https://hf.invalid/flux2/vae.safetensors',
          sha256: sha(vae),
          approxSizeBytes: vae.length,
        },
        {
          role: 'llm',
          downloadUrl: 'https://hf.invalid/flux2/qwen3-4b.gguf',
          sha256: sha(llm),
          approxSizeBytes: llm.length,
        },
      ],
    })) {
      events.push(e);
    }

    expect(events.at(-1)?.type).toBe('done');
    expect(events.every((e) => e.type !== 'error')).toBe(true);

    // The local manifest preserves the `llm` role so the launcher
    // re-emits `--llm <path>` when sd-server is next spawned.
    const manifest = JSON.parse(
      await readFile(join(modelsRoot, 'flux-2-klein', 'manifest.json'), 'utf8'),
    );
    expect(manifest.auxiliaryFiles).toEqual([
      { role: 'vae', filename: 'vae.safetensors' },
      { role: 'llm', filename: 'llm.gguf' },
    ]);
  });

  it("persists an editing model's capability and its vision encoder", async () => {
    const unet = Buffer.from('fake-qwen-edit');
    const llm = Buffer.from('fake-qwen25-vl');
    const vision = Buffer.from('fake-mmproj');
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    const responseFor: Record<string, Buffer> = {
      'https://hf.invalid/qwen/edit.gguf': unet,
      'https://hf.invalid/qwen/vl.gguf': llm,
      'https://hf.invalid/qwen/mmproj-F16.gguf': vision,
    };
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake',
      modelsRoot,
      fetchImpl: async (url) => {
        const body = responseFor[String(url)];
        return body
          ? new Response(body, { status: 200, headers: { 'Content-Length': String(body.length) } })
          : new Response('not found', { status: 404 });
      },
    });

    for await (const e of provider.pullModel('qwen-image-edit-2511-q4', {
      downloadUrl: 'https://hf.invalid/qwen/edit.gguf',
      sha256: sha(unet),
      approxSizeBytes: unet.length,
      name: 'Qwen Image Edit 2511',
      weightsKind: 'diffusion-model',
      supportsImg2Img: false,
      referenceImages: { max: 3 },
      editOnly: true,
      auxiliaryFiles: [
        {
          role: 'llm',
          downloadUrl: 'https://hf.invalid/qwen/vl.gguf',
          sha256: sha(llm),
          approxSizeBytes: llm.length,
        },
        {
          role: 'llm_vision',
          downloadUrl: 'https://hf.invalid/qwen/mmproj-F16.gguf',
          sha256: sha(vision),
          approxSizeBytes: vision.length,
        },
      ],
    })) {
      expect(e.type).not.toBe('error');
    }

    const manifest = JSON.parse(
      await readFile(join(modelsRoot, 'qwen-image-edit-2511-q4', 'manifest.json'), 'utf8'),
    );
    expect(manifest).toMatchObject({ referenceImages: { max: 3 }, editOnly: true });
    expect(manifest.auxiliaryFiles).toEqual([
      { role: 'llm', filename: 'llm.gguf' },
      { role: 'llm_vision', filename: 'llm_vision.gguf' },
    ]);
  });

  it('downloads and persists an external JSON tokenizer alongside model weights', async () => {
    const weights = Buffer.from('ming-image-weights');
    const tokenizer = Buffer.from('{"version":"1.0","model":{"type":"BPE"}}');
    const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake',
      modelsRoot,
      fetchImpl: async (url) => {
        const bytes = String(url).endsWith('.json') ? tokenizer : weights;
        return new Response(bytes, { headers: { 'Content-Length': String(bytes.length) } });
      },
    });
    const auxiliary = ImageModelAuxiliaryFileSchema.parse({
      role: 'tokenizer',
      downloadUrl: 'https://hf.invalid/ming/mllm/tokenizer.json',
      sha256: sha(tokenizer),
      approxSizeBytes: tokenizer.length,
    });
    const events = [];
    for await (const event of provider.pullModel('ming-test', {
      name: 'Ming test',
      weightsKind: 'diffusion-model',
      downloadUrl: 'https://hf.invalid/ming/weights.safetensors',
      sha256: sha(weights),
      approxSizeBytes: weights.length,
      auxiliaryFiles: [auxiliary],
    }))
      events.push(event);
    expect(events.some((event) => event.type === 'error')).toBe(false);
    const installed = JSON.parse(
      await readFile(join(modelsRoot, 'ming-test/manifest.json'), 'utf8'),
    );
    expect(installed.auxiliaryFiles).toEqual([{ role: 'tokenizer', filename: 'tokenizer.json' }]);
    expect(installed.fileSha256['tokenizer.json']).toBe(sha(tokenizer));
    expect(await readFile(join(modelsRoot, 'ming-test/tokenizer.json'))).toEqual(tokenizer);
  });

  it('aborts the pull if an auxiliary file fails sha256 and leaves no .partial', async () => {
    const unet = Buffer.from('good-unet');
    const vae = Buffer.from('vae-bytes');
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

    const fakeFetch: typeof fetch = async (url) => {
      const u = String(url);
      const body = u.endsWith('unet.gguf') ? unet : vae;
      return new Response(body, {
        status: 200,
        headers: { 'Content-Length': String(body.length) },
      });
    };

    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake',
      modelsRoot,
      fetchImpl: fakeFetch,
    });

    const events: Array<{ type: string; error?: string }> = [];
    for await (const e of provider.pullModel('flux-bad', {
      downloadUrl: 'https://hf.invalid/flux/unet.gguf',
      sha256: sha(unet),
      approxSizeBytes: unet.length,
      name: 'FLUX (bad aux)',
      weightsKind: 'diffusion-model',
      auxiliaryFiles: [
        {
          role: 'vae',
          downloadUrl: 'https://hf.invalid/flux/ae.safetensors',
          sha256: 'b'.repeat(64),
          approxSizeBytes: vae.length,
        },
      ],
    })) {
      events.push(e);
    }
    expect(
      events.some((e) => e.type === 'error' && /vae:.*sha256 mismatch/.test(e.error ?? '')),
    ).toBe(true);

    // No manifest should have landed — listInstalledModels skips dirs without one.
    expect(await provider.listInstalledModels()).toHaveLength(0);
    // The bad aux file's .partial must be cleaned up.
    const { readdir } = await import('node:fs/promises');
    const dirEntries = await readdir(join(modelsRoot, 'flux-bad')).catch(() => []);
    expect(dirEntries.every((f) => !f.endsWith('.partial'))).toBe(true);
  });
});

describe('StableDiffusionCppProvider LoRAs', () => {
  let loraRoot: string;

  beforeEach(async () => {
    loraRoot = await mkdtemp(join(tmpdir(), 'sd-cpp-lora-test-'));
  });

  afterEach(async () => {
    await rm(loraRoot, { recursive: true, force: true });
  });

  const loraRoots = () => ({ writableRoot: loraRoot, readOnlyRoots: [] });

  async function installLora(id: string, manifest: Record<string, unknown>) {
    await mkdir(join(loraRoot, id), { recursive: true });
    await writeFile(
      join(loraRoot, id, 'manifest.json'),
      JSON.stringify({
        id,
        filename: 'lora.safetensors',
        approxSizeBytes: 10,
        installedAt: '2026-10-31T00:00:00.000Z',
        strength: 1,
        ...manifest,
      }),
    );
  }

  /** A fake engine that lists `listed` and records every request. */
  function engine(listed: string[]) {
    const calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      const u = String(url);
      calls.push({ url: u, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (u.endsWith('/sdapi/v1/loras')) {
        return Response.json(listed.map((path) => ({ name: path, path })));
      }
      return Response.json({ images: [PNG_SIGNATURE.toString('base64')] });
    };
    return { calls, fetchImpl };
  }

  it('lists the engine LoRAs, then renders with the recipe from the install', async () => {
    await installLora('qwen-image-edit-2511-lightning-4step', {
      name: 'Fast mode',
      purpose: 'speed',
      baseModels: ['qwen-image-edit-2511-q4'],
      render: { steps: 4, cfg: 1, sampler: 'euler', scheduler: 'simple' },
    });
    await installLora('qwen-image-edit-2511-anime', {
      name: 'Anime',
      purpose: 'style',
      strength: 0.9,
      baseModels: ['qwen-image-edit-2511-q4'],
      prompt: { prefix: 'Transform into anime.' },
      render: { steps: 30 },
    });
    const { calls, fetchImpl } = engine([
      'qwen-image-edit-2511-lightning-4step/lora.safetensors',
      'qwen-image-edit-2511-anime/lora.safetensors',
    ]);
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      loraRoots: loraRoots(),
      fetchImpl,
    });

    const out = await provider.generate({
      prompt: 'make the car blue',
      model: 'qwen-image-edit-2511-q4',
      inputImages: [{ data: Buffer.from('car'), mimeType: 'image/png' }],
      loras: [{ id: 'qwen-image-edit-2511-lightning-4step' }, { id: 'qwen-image-edit-2511-anime' }],
    });

    expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
      '/sdapi/v1/loras',
      '/sdapi/v1/txt2img',
    ]);
    // The speed LoRA's recipe wins over the style's.
    expect(calls[1]!.body).toMatchObject({
      prompt: 'Transform into anime. make the car blue',
      steps: 4,
      cfg_scale: 1,
      sampler_name: 'euler',
      scheduler: 'simple',
      lora: [
        { path: 'qwen-image-edit-2511-lightning-4step/lora.safetensors', multiplier: 1 },
        { path: 'qwen-image-edit-2511-anime/lora.safetensors', multiplier: 0.9 },
      ],
    });
    expect(out.meta.loras).toEqual([
      { id: 'qwen-image-edit-2511-lightning-4step', name: 'Fast mode' },
      { id: 'qwen-image-edit-2511-anime', name: 'Anime' },
    ]);
    expect(out.meta.steps).toBe(4);
  });

  it('leaves out a LoRA that does not fit, is not installed, or the engine cannot see', async () => {
    await installLora('krea-softwatercolor', {
      name: 'Soft watercolor',
      purpose: 'style',
      baseModels: ['krea-2-turbo-q4'],
    });
    await installLora('klein-pixel-art', {
      name: 'Pixel art',
      purpose: 'style',
      baseModels: ['flux-2-klein-4b-q4'],
    });
    const { calls, fetchImpl } = engine([]);
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      loraRoots: loraRoots(),
      fetchImpl,
    });

    const out = await provider.generate({
      prompt: 'a lighthouse',
      model: 'flux-2-klein-4b-q4',
      loras: [{ id: 'krea-softwatercolor' }, { id: 'missing-style' }, { id: 'klein-pixel-art' }],
    });

    const render = calls.find((c) => c.url.endsWith('/txt2img'))!;
    expect(render.body!.lora).toEqual([]);
    expect(render.body!.prompt).toBe('a lighthouse');
    expect(out.meta.loras).toBeUndefined();
    expect(out.meta.settingsNotes).toEqual([
      'Soft watercolor does not fit flux-2-klein-4b-q4, so it was left out.',
      'missing-style is not installed here, so the picture was drawn without it.',
      'The image engine could not load Pixel art, so it was left out.',
    ]);
  });

  it("renders on the model's own settings when the engine drops its fast mode", async () => {
    await installLora('qwen-image-edit-2511-lightning-4step', {
      name: 'Fast mode',
      purpose: 'speed',
      baseModels: ['qwen-image-edit-2511-q4'],
      render: { steps: 4, cfg: 1, sampler: 'euler', scheduler: 'simple' },
    });
    await installLora('qwen-image-edit-2511-anime', {
      name: 'Anime',
      purpose: 'style',
      baseModels: ['qwen-image-edit-2511-q4'],
      render: { steps: 30 },
    });
    // The engine sees the style but not the fast mode.
    const { calls, fetchImpl } = engine(['qwen-image-edit-2511-anime/lora.safetensors']);
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      loraRoots: loraRoots(),
      fetchImpl,
    });

    const out = await provider.generate({
      prompt: 'make the car blue',
      model: 'qwen-image-edit-2511-q4',
      inputImages: [{ data: Buffer.from('car'), mimeType: 'image/png' }],
      loras: [{ id: 'qwen-image-edit-2511-lightning-4step' }, { id: 'qwen-image-edit-2511-anime' }],
    });

    const render = calls.find((c) => c.url.endsWith('/txt2img'))!;
    // The style still applies, and its recipe with it; the dropped fast
    // mode's 4 steps, CFG 1, sampler and scheduler do not.
    expect(render.body).toMatchObject({
      steps: 30,
      cfg_scale: MODEL_CFG_DEFAULTS.get('qwen-image-edit-2511-q4'),
      lora: [{ path: 'qwen-image-edit-2511-anime/lora.safetensors', multiplier: 1 }],
    });
    expect(render.body!.sampler_name).toBe(MODEL_SAMPLER_DEFAULTS.get('qwen-image-edit-2511-q4'));
    expect(render.body).not.toHaveProperty('scheduler');
    expect(out.meta.steps).toBe(30);
    expect(out.meta.loras).toEqual([{ id: 'qwen-image-edit-2511-anime', name: 'Anime' }]);
    expect(out.meta.settingsNotes).toEqual([
      'The image engine could not load Fast mode, so it was left out.',
    ]);

    // With nothing applied, the model's own steps and CFG stand.
    const bare = engine([]);
    const out2 = await new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      loraRoots: loraRoots(),
      fetchImpl: bare.fetchImpl,
    }).generate({
      prompt: 'make the car blue',
      model: 'qwen-image-edit-2511-q4',
      inputImages: [{ data: Buffer.from('car'), mimeType: 'image/png' }],
      loras: [{ id: 'qwen-image-edit-2511-lightning-4step' }],
    });
    expect(bare.calls.find((c) => c.url.endsWith('/txt2img'))!.body).toMatchObject({
      steps: MODEL_SAMPLE_STEP_DEFAULTS.get('qwen-image-edit-2511-q4'),
      cfg_scale: MODEL_CFG_DEFAULTS.get('qwen-image-edit-2511-q4'),
      lora: [],
    });
    expect(out2.meta.steps).toBe(MODEL_SAMPLE_STEP_DEFAULTS.get('qwen-image-edit-2511-q4'));
    expect(out2.meta.settingsNotes).toEqual([
      'The image engine could not load Fast mode, so it was left out.',
    ]);
  });

  it('draws without LoRAs on an engine that takes none, and says so', async () => {
    const { calls, fetchImpl } = engine([]);
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      fetchImpl,
    });
    const out = await provider.generate({
      prompt: 'a lighthouse',
      model: 'flux-2-klein-4b-q4',
      loras: [{ id: 'klein-pixel-art' }],
    });
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(['/sdapi/v1/txt2img']);
    expect(out.meta.settingsNotes).toEqual(['This image engine takes no styles or fast mode.']);
  });

  it('lists each model with the installed LoRAs that fit it', async () => {
    await mkdir(join(modelsRoot, 'flux-2-klein-4b-q4'), { recursive: true });
    await writeFile(
      join(modelsRoot, 'flux-2-klein-4b-q4', 'manifest.json'),
      JSON.stringify({
        id: 'flux-2-klein-4b-q4',
        name: 'Klein',
        approxSizeBytes: 1,
        installedAt: '2026-10-31T00:00:00.000Z',
      }),
    );
    await installLora('klein-pixel-art', {
      name: 'Pixel art',
      purpose: 'style',
      baseModels: ['flux-2-klein-4b-q4'],
    });
    await installLora('krea-softwatercolor', {
      name: 'Soft watercolor',
      purpose: 'style',
      baseModels: ['krea-2-turbo-q4'],
    });
    // A manifest that points outside its folder is not a LoRA.
    await installLora('bad-path', {
      name: 'Bad',
      purpose: 'style',
      baseModels: ['flux-2-klein-4b-q4'],
      filename: '../../x.safetensors',
    });
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake:9081',
      modelsRoot,
      loraRoots: loraRoots(),
    });
    const [klein] = await provider.listInstalledModels();
    expect(klein!.loras).toEqual([{ id: 'klein-pixel-art', name: 'Pixel art', purpose: 'style' }]);
  });

  it('installs a LoRA beside its recipe, and refuses anything but safetensors', async () => {
    const weights = Buffer.from('fake-lora-weights');
    const sha = createHash('sha256').update(weights).digest('hex');
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://fake',
      modelsRoot,
      loraRoots: loraRoots(),
      fetchImpl: async () =>
        new Response(weights, {
          status: 200,
          headers: { 'Content-Length': String(weights.length) },
        }),
    });
    const spec = {
      sha256: sha,
      approxSizeBytes: weights.length,
      name: 'Fast mode',
      baseModels: ['qwen-image-edit-2511-q4'],
      purpose: 'speed' as const,
      strength: 1,
      render: { steps: 4, cfg: 1 },
    };

    const events: string[] = [];
    for await (const e of provider.pullLora('qwen-lightning', {
      ...spec,
      downloadUrl:
        'https://hf.invalid/x/Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors',
    })) {
      events.push(e.type);
    }
    expect(events.at(-1)).toBe('done');
    expect(events).not.toContain('error');
    const manifest = JSON.parse(
      await readFile(join(loraRoot, 'qwen-lightning', 'manifest.json'), 'utf8'),
    );
    // A short fixed name keeps a deep home under Windows' path limit.
    expect(
      (await readFile(join(loraRoot, 'qwen-lightning', 'lora.safetensors'))).equals(weights),
    ).toBe(true);
    expect(manifest).toMatchObject({
      filename: 'lora.safetensors',
      purpose: 'speed',
      baseModels: ['qwen-image-edit-2511-q4'],
      render: { steps: 4, cfg: 1 },
    });
    expect(await provider.listLoras()).toMatchObject([{ id: 'qwen-lightning', steps: 4 }]);

    const refused: Array<{ type: string; error?: string }> = [];
    for await (const e of provider.pullLora('pickle', {
      ...spec,
      downloadUrl: 'https://hf.invalid/x/style.pt',
    })) {
      refused.push(e);
    }
    expect(refused[0]).toMatchObject({ type: 'error' });

    await provider.deleteLora('qwen-lightning');
    expect(await provider.listLoras()).toEqual([]);
  });
});

describe('parseSamplingProgress', () => {
  it('extracts step, total, and seconds-per-step from sd-server progress lines', () => {
    expect(parseSamplingProgress('  |==>                       | 1/20 - 18.20s/it')).toEqual({
      step: 1,
      totalSteps: 20,
      secondsPerStep: 18.2,
    });
    expect(parseSamplingProgress('[sd-server]   |======> | 7/20 - 18.04s/it')).toEqual({
      step: 7,
      totalSteps: 20,
      secondsPerStep: 18.04,
    });
  });

  it('reads the iterations-per-second form fast steps print', () => {
    expect(parseSamplingProgress('[sd-server]   |====>        | 2/25 - 8.00it/s\x1b[K')).toEqual({
      step: 2,
      totalSteps: 25,
      secondsPerStep: 0.125,
    });
  });

  it('ignores the weight-loading bar', () => {
    expect(parseSamplingProgress('  |#######        | 195/298 - 4.32GB/s')).toBeNull();
    expect(parseSamplingProgress('  |##             | 8/196 - 2.93MB/s')).toBeNull();
  });

  it('returns null for unrelated log noise', () => {
    expect(
      parseSamplingProgress('[INFO ] stable-diffusion.cpp:2842 - sampling using Euler A'),
    ).toBeNull();
    expect(
      parseSamplingProgress('denoiser.hpp:499 - get_sigmas with discrete scheduler'),
    ).toBeNull();
    expect(parseSamplingProgress('')).toBeNull();
  });
});

describe('StableDiffusionCppProvider — cancel, queue and capacity', () => {
  const pngB64 = () => Buffer.concat([PNG_SIGNATURE, Buffer.alloc(4, 0)]).toString('base64');

  function fakeEngine() {
    let logListener: ((line: string) => void) | undefined;
    const supervisor = {
      withRequest: <T>(run: () => Promise<T>, signal?: AbortSignal) => {
        signal?.throwIfAborted();
        return run();
      },
      currentBaseUrl: () => 'http://127.0.0.1:9090',
      ensureRunning: async () => ({
        command: 'sd-server',
        args: [],
        baseUrl: 'http://127.0.0.1:9090',
      }),
      markUsed: () => {},
      stop: vi.fn(async () => {}),
      subscribeLogLines: (fn: (line: string) => void) => {
        logListener = fn;
        return () => {
          logListener = undefined;
        };
      },
    };
    return { supervisor, log: (line: string) => logListener?.(line) };
  }

  /** A fetch whose renders finish only when the test says so, honoring the request signal. */
  function gatedFetch() {
    const pending: Array<{ resolve: () => void; prompt: string }> = [];
    const started: string[] = [];
    const fetchImpl: typeof fetch = (_url, init) =>
      new Promise<Response>((resolve, reject) => {
        const prompt = String(JSON.parse(String(init?.body)).prompt);
        started.push(prompt);
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
          once: true,
        });
        pending.push({
          prompt,
          resolve: () =>
            resolve(
              new Response(JSON.stringify({ images: [pngB64()] }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
            ),
        });
      });
    return { fetchImpl, pending, started };
  }

  it('stops the engine when a running render is cancelled', async () => {
    const engine = fakeEngine();
    const gate = gatedFetch();
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://127.0.0.1:9090',
      modelsRoot,
      fetchImpl: gate.fetchImpl,
      supervisor: engine.supervisor as never,
    });
    const controller = new AbortController();
    const render = provider.generate({ prompt: 'a lighthouse', signal: controller.signal });
    await vi.waitFor(() => expect(gate.started).toEqual(['a lighthouse']));
    controller.abort();
    await expect(render).rejects.toMatchObject({ code: 'image_generation_cancelled' });
    expect(engine.supervisor.stop).toHaveBeenCalled();
  });

  it('renders one image at a time and lets a queued caller leave without touching the engine', async () => {
    const engine = fakeEngine();
    const gate = gatedFetch();
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://127.0.0.1:9090',
      modelsRoot,
      fetchImpl: gate.fetchImpl,
      supervisor: engine.supervisor as never,
    });
    const first = provider.generate({ prompt: 'first' });
    await vi.waitFor(() => expect(gate.started).toEqual(['first']));

    const leaving = new AbortController();
    const secondEvents: ImageGenerationProgress[] = [];
    const second = provider.generate({
      prompt: 'second',
      signal: leaving.signal,
      onProgress: (p) => secondEvents.push(p),
    });
    const third = provider.generate({ prompt: 'third' });
    await vi.waitFor(() => expect(secondEvents[0]).toMatchObject({ phase: 'queued' }));

    leaving.abort();
    await expect(second).rejects.toMatchObject({ code: 'image_generation_cancelled' });
    // The third caller still waits for the first render, not for the one that left.
    expect(gate.started).toEqual(['first']);
    expect(engine.supervisor.stop).not.toHaveBeenCalled();

    gate.pending[0]!.resolve();
    await first;
    await vi.waitFor(() => expect(gate.started).toEqual(['first', 'third']));
    gate.pending[1]!.resolve();
    await expect(third).resolves.toMatchObject({ meta: { durationMs: expect.any(Number) } });
  });

  it('reports a graphics-memory shortfall as a capacity error and stops the engine', async () => {
    const engine = fakeEngine();
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://127.0.0.1:9090',
      modelsRoot,
      fetchImpl: async () => {
        engine.log(
          '[sd-server] [W] model manager cannot make enough memory available on Vulkan1: need 4847.50 MB device / 4335.50 MB budget, available 2951.48 MB device',
        );
        return new Response(JSON.stringify({ error: 'generate_image returned no results' }), {
          status: 500,
        });
      },
      supervisor: engine.supervisor as never,
    });
    await expect(provider.generate({ prompt: 'a chart' })).rejects.toMatchObject({
      code: 'image_capacity',
      message: expect.stringContaining('cannot make enough memory available'),
    });
    expect(engine.supervisor.stop).toHaveBeenCalled();
  });

  it('keeps an unexplained engine failure as a plain error', async () => {
    const engine = fakeEngine();
    const provider = new StableDiffusionCppProvider({
      baseUrl: 'http://127.0.0.1:9090',
      modelsRoot,
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: 'generate_image returned no results' }), {
          status: 500,
        }),
      supervisor: engine.supervisor as never,
    });
    await expect(provider.generate({ prompt: 'a chart' })).rejects.toThrow(
      /sd-server returned 500/,
    );
    expect(engine.supervisor.stop).not.toHaveBeenCalled();
  });
});
