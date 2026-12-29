#!/usr/bin/env node
/**
 * Upload a directory of release assets to a draft GitHub release, and prove
 * the draft holds exactly what SHA256SUMS lists.
 *
 * action-gh-release sends every file at once and never retries. On v1.26362.118
 * one of 17 uploads stalled, GitHub closed it for inactivity, and the release
 * failed after nearly two hours of builds and checks. The draft was left with a
 * `starter` placeholder where the Windows x64 installer should have been.
 *
 * So this sends one file at a time, drops a connection that goes quiet or
 * crawls, and retries only that file. Every attempt starts from what the draft holds now:
 * an asset that already matches its checksum is kept, and anything else under
 * that name is deleted first. That makes a re-run of the job a resume.
 *
 * Usage: node scripts/upload-release-assets.mjs --release-id <id> <directory>
 * Reads GH_TOKEN and GITHUB_REPOSITORY from the environment.
 */
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, readdirSync, statSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { basename, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const MANIFEST = 'SHA256SUMS';
/** Also covers the wait for GitHub's answer after the last byte. */
const INACTIVITY_MS = 2 * 60 * 1000;
/**
 * The largest installer normally takes a minute or two. This keeps an upload
 * that crawls without ever going quiet from using up the whole job.
 */
const ATTEMPT_MS = 10 * 60 * 1000;
const RETRY_DELAYS_MS = [5_000, 15_000, 45_000, 90_000];

/** A failure that another attempt cannot fix. */
class PermanentError extends Error {}

/**
 * The files to publish with the checksum each must have. Throws when the
 * directory and its manifest disagree, because the manifest is what users
 * verify their download against.
 */
export function planAssets(directory) {
  const manifest = readFileSync(join(directory, MANIFEST));
  const digests = new Map();
  for (const line of manifest.toString('utf8').split('\n')) {
    const match = /^([0-9a-f]{64}) [ *](.+?)\r?$/.exec(line);
    if (match) digests.set(match[2], match[1]);
  }
  digests.set(MANIFEST, createHash('sha256').update(manifest).digest('hex'));

  const names = readdirSync(directory).sort();
  const unlisted = names.filter((name) => !digests.has(name));
  const absent = [...digests.keys()].filter((name) => !names.includes(name));
  if (unlisted.length > 0) throw new Error(`not listed in ${MANIFEST}: ${unlisted.join(', ')}`);
  if (absent.length > 0) throw new Error(`listed in ${MANIFEST} but absent: ${absent.join(', ')}`);

  return names.map((name) => {
    const path = join(directory, name);
    return { name, path, size: statSync(path).size, digest: `sha256:${digests.get(name)}` };
  });
}

/** Why an asset on the release is not the file we meant to publish, or null when it is. */
export function assetProblem(asset, expected) {
  if (!asset) return 'is missing';
  if (asset.state !== 'uploaded') return `was left incomplete (state: ${asset.state})`;
  if (asset.size !== expected.size) return `is ${asset.size} bytes, expected ${expected.size}`;
  if (asset.digest !== expected.digest) {
    return `has checksum ${asset.digest ?? '(none reported)'}, expected ${expected.digest}`;
  }
  return null;
}

/**
 * One HTTP request. node:http rather than fetch, whose fixed five-minute
 * timeouts cannot tell a slow upload from a dead one; a socket timeout is
 * reset by every byte that moves.
 */
function send(method, url, { token, inactivityMs, attemptMs, asset }) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const request = (target.protocol === 'http:' ? http : https).request(
      target,
      {
        method,
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'user-agent': 'release-asset-uploader',
          'x-github-api-version': '2022-11-28',
          ...(asset && {
            'content-type': 'application/octet-stream',
            'content-length': asset.size,
          }),
        },
      },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => {
          resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString('utf8') });
          request.destroy();
        });
      },
    );
    request.on('error', reject);
    const deadline = setTimeout(
      () => request.destroy(new Error(`not finished after ${Math.round(attemptMs / 1000)} s`)),
      attemptMs,
    );
    request.on('close', () => clearTimeout(deadline));
    request.setTimeout(inactivityMs, () =>
      request.destroy(new Error(`no progress for ${Math.round(inactivityMs / 1000)} s`)),
    );
    if (!asset) {
      request.end();
      return;
    }
    const file = createReadStream(asset.path, { highWaterMark: 1024 * 1024 });
    file.on('error', (error) => request.destroy(error));
    request.on('close', () => file.destroy());
    file.pipe(request);
  });
}

async function call(method, url, options, accepted) {
  const { status, text } = await send(method, url, options);
  if (accepted.includes(status)) return text ? JSON.parse(text) : null;
  const message = `${method} ${new URL(url).pathname} returned ${status}: ${text.slice(0, 500)}`;
  throw [401, 403, 404].includes(status) ? new PermanentError(message) : new Error(message);
}

async function withRetries(label, delays, attempt) {
  for (let tries = 0; ; tries++) {
    try {
      return await attempt();
    } catch (error) {
      if (error instanceof PermanentError || tries >= delays.length) {
        throw new Error(`${label} failed after ${tries + 1} attempt(s): ${error.message}`, {
          cause: error,
        });
      }
      console.log(
        `::warning::${label} failed (${error.message}); retrying in ${delays[tries] / 1000} s`,
      );
      await sleep(delays[tries]);
    }
  }
}

/** Upload every file in `directory` to the draft, then check the draft as a whole. */
export async function uploadReleaseAssets({
  directory,
  releaseId,
  repository,
  token,
  apiUrl = 'https://api.github.com',
  inactivityMs = INACTIVITY_MS,
  attemptMs = ATTEMPT_MS,
  retryDelaysMs = RETRY_DELAYS_MS,
}) {
  const options = { token, inactivityMs, attemptMs };
  const releases = `${apiUrl}/repos/${repository}/releases`;
  const planned = planAssets(directory);

  const release = await withRetries('Reading the release', retryDelaysMs, () =>
    call('GET', `${releases}/${releaseId}`, options, [200]),
  );
  if (release.draft !== true) {
    throw new Error(`${release.tag_name} is already published; refusing to replace its assets`);
  }
  const uploadUrl = release.upload_url.replace(/\{.*\}$/, '');

  // The release object leaves out `starter` placeholders; only this endpoint lists them.
  const listAssets = async () => {
    const assets = await call(
      'GET',
      `${releases}/${releaseId}/assets?per_page=100`,
      options,
      [200],
    );
    return new Map(assets.map((asset) => [asset.name, asset]));
  };

  for (const asset of planned) {
    await withRetries(`Uploading ${asset.name}`, retryDelaysMs, async () => {
      const existing = (await listAssets()).get(asset.name);
      if (!assetProblem(existing, asset)) {
        console.log(`Already uploaded: ${asset.name}`);
        return;
      }
      if (existing) {
        await call('DELETE', `${releases}/assets/${existing.id}`, options, [204, 404]);
      }
      const started = Date.now();
      await call(
        'POST',
        `${uploadUrl}?name=${encodeURIComponent(asset.name)}`,
        { ...options, asset },
        [201],
      );
      const seconds = Math.round((Date.now() - started) / 1000);
      console.log(
        `Uploaded ${asset.name} (${Math.round(asset.size / 1024 / 1024)} MiB, ${seconds} s)`,
      );
      const problem = assetProblem((await listAssets()).get(asset.name), asset);
      if (problem) throw new Error(`the uploaded file ${problem}`);
    });
  }

  await withRetries('Checking the finished draft', retryDelaysMs, async () => {
    const assets = await listAssets();
    const problems = planned.flatMap((asset) => {
      const problem = assetProblem(assets.get(asset.name), asset);
      return problem ? [`${asset.name} ${problem}`] : [];
    });
    if (problems.length > 0) throw new Error(problems.join('; '));
  });
  console.log(`All ${planned.length} assets on ${release.tag_name} match ${MANIFEST}.`);
}

async function main() {
  const [flag, releaseId, directory] = process.argv.slice(2);
  const { GH_TOKEN: token, GITHUB_REPOSITORY: repository, GITHUB_API_URL: apiUrl } = process.env;
  if (flag !== '--release-id' || !/^\d+$/.test(releaseId ?? '') || !directory) {
    console.error('usage: upload-release-assets.mjs --release-id <id> <directory>');
    process.exit(2);
  }
  if (!token || !repository) {
    console.error('GH_TOKEN and GITHUB_REPOSITORY must be set');
    process.exit(2);
  }
  try {
    await uploadReleaseAssets({ directory, releaseId, repository, token, apiUrl });
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exit(1);
  }
}

if (process.argv[1]?.endsWith(basename(import.meta.url))) await main();
