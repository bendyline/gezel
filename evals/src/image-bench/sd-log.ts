/**
 * Read stable-diffusion.cpp's own account of each generation from the
 * daemon log: where the time went (text encoding, sampling, decoding, weight
 * loading) and how much memory its parameters hold. The engine prints these
 * at info level, and the daemon mirrors every sd-server line with a
 * `[sd-server]` prefix.
 *
 * Two log shapes. Engines up to master-1050 announce each render with
 * `generate_image WxH`, time its phases as `… completed, taking Xs`, and
 * total the weights in one `total params memory size` line. From the DGL
 * rework (master-1116) a render is a DGL program: phases read
 * `encode_prompt|sample|vae_decode completed in X s`, it ends with
 * `DGL execution completed in X s`, prints no size, and each component's
 * weights get their own `<Component> weights: N MiB` line.
 */

export interface SdGeneration {
  /** Printed only by engines before the DGL rework. */
  width?: number;
  height?: number;
  /** `get_learned_condition` — the text encoder. */
  textEncodeSeconds?: number;
  samplingSeconds?: number;
  decodeSeconds?: number;
  totalSeconds?: number;
  /** Weight loads during this generation; the first one after launch loads everything. */
  tensorLoadSeconds: number;
}

export interface SdServerLog {
  /**
   * Weights held, in MiB: `total params memory size` on older engines, the
   * sum of the per-component `weights:` lines on newer ones.
   */
  paramsMiB?: number;
  paramsVramMiB?: number;
  paramsRamMiB?: number;
  components: Record<string, number>;
  generations: SdGeneration[];
  /** Model loads: each one prints its weights once. */
  loads: number;
  /** `[W]` and `[E]` lines, deduplicated, in first-seen order. */
  warnings: string[];
  errors: string[];
  /** Engine choices worth recording beside a result: flash attention, auto-fit, backend. */
  notes: string[];
}

const NUM = String.raw`([\d.]+)`;

/** The per-component weight lines of a DGL-era engine, in the old line's names. */
const COMPONENT_NAMES: Record<string, string> = {
  'Diffusion model': 'diffusion_model',
  'Conditioner model': 'text_encoders',
  VAE: 'vae',
};

/** A DGL-era render's first line: its weight load, prompt encoding or sampling. */
const DGL_RENDER_OPENER =
  /^\[I\] (?:loading \d+\/\d+ tensors from |encode_prompt completed in |sampling started:)/;

export function parseSdServerLog(lines: readonly string[]): SdServerLog {
  const out: SdServerLog = {
    components: {},
    generations: [],
    loads: 0,
    warnings: [],
    errors: [],
    notes: [],
  };
  const seen = new Set<string>();
  let current: SdGeneration | undefined;
  for (const raw of lines) {
    const at = raw.indexOf('[sd-server]');
    const line = (at >= 0 ? raw.slice(at + '[sd-server]'.length) : raw).trim();
    const body = line.replace(/\s+---\s+\S+:\d+\s*$/, '');

    const params = body.match(
      new RegExp(`total params memory size = ${NUM}MB \\(VRAM ${NUM}MB, RAM ${NUM}MB\\): (.*)$`),
    );
    if (params) {
      out.paramsMiB = Number(params[1]);
      out.paramsVramMiB = Number(params[2]);
      out.paramsRamMiB = Number(params[3]);
      for (const part of (params[4] ?? '').split(',')) {
        const m = part.trim().match(new RegExp(`^(\\w+) ${NUM}MB`));
        if (m?.[1]) out.components[m[1]] = Number(m[2]);
      }
      out.loads += 1;
      continue;
    }
    const weights = body.match(new RegExp(`^\\[I\\] ([A-Za-z][\\w ]*?) weights: ${NUM} MiB$`));
    if (weights?.[1]) {
      const name = COMPONENT_NAMES[weights[1]] ?? weights[1].toLowerCase().replace(/\s+/g, '_');
      if (name === 'diffusion_model') out.loads += 1;
      out.components[name] = Number(weights[2]);
      out.paramsMiB = Object.values(out.components).reduce((a, b) => a + b, 0);
      continue;
    }
    const start = body.match(/\bgenerate_image (\d+)x(\d+)$/);
    if (start) {
      current = { width: Number(start[1]), height: Number(start[2]), tensorLoadSeconds: 0 };
      out.generations.push(current);
      continue;
    }
    // master-1050 writes `2.46s`; the DGL era writes `2.46 s`, and `146.19 ms` under a second.
    const timed = (pattern: string) => {
      const m = body.match(new RegExp(`${pattern}${NUM} ?(ms|s)\\b`));
      return m ? String(m[2] === 'ms' ? Number(m[1]) / 1000 : Number(m[1])) : undefined;
    };
    if (!current && DGL_RENDER_OPENER.test(body)) {
      current = { tensorLoadSeconds: 0 };
      out.generations.push(current);
    }
    if (current) {
      const te = timed('(?:get_learned_condition completed, taking|encode_prompt completed in) ');
      if (te) current.textEncodeSeconds = Number(te);
      const sampling = timed('(?:sampling completed, taking|sample completed in) ');
      if (sampling) current.samplingSeconds = Number(sampling);
      const decode = timed('(?:decode_first_stage completed, taking|vae_decode completed in) ');
      if (decode) current.decodeSeconds = Number(decode);
      const load = timed('loading tensors completed, taking ');
      if (load) current.tensorLoadSeconds += Number(load);
      const total = timed('(?:generate_image|DGL execution) completed in ');
      if (total) {
        current.totalSeconds = Number(total);
        current = undefined;
      }
    }
    const level = body.match(/^\[([WE])\]\s*(.*)$/);
    if (level?.[2] && !seen.has(level[2])) {
      seen.add(level[2]);
      (level[1] === 'E' ? out.errors : out.warnings).push(level[2]);
    }
    if (/flash attention|auto-fit|direct auto|params backend/i.test(body)) {
      const note = body.replace(/^\[[IWED]\]\s*/, '');
      if (!seen.has(`note:${note}`)) {
        seen.add(`note:${note}`);
        out.notes.push(note);
      }
    }
  }
  return out;
}
