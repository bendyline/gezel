import { type ProjectConnectorBinding, createLogger } from '@bendyline/gezel';
import type { Context } from 'hono';
import { KeptLocalData, sourceNames } from '../connectors/kept-local.js';
import { cameraAllowsCloud, cameraBindingForFile } from '../connectors/live/camera/frame-access.js';
import { isOwnerCaller } from './auth.js';
import type { ServiceContext } from './context.js';
import { callerSessionId, keptLocalFileRefusal } from './kept-local-gate.js';

/**
 * Whether this caller may see where a photo was taken. A photo's coordinates
 * say where someone lives: the person's own app and a gezel session on an
 * on-device model see them; a session on a cloud model does not, and neither
 * does any narrower principal whose model Gezel cannot see.
 */
export async function callerMaySeeLocation(ctx: ServiceContext, c: Context): Promise<boolean> {
  const auth = c.get('auth');
  if (auth?.scopes.includes('session') && auth.appId.startsWith('session:')) {
    // Ollama by its address, a model server by its restriction switch.
    return ctx.chat.sessionRunsOnThisComputer(auth.appId.slice('session:'.length));
  }
  return isOwnerCaller(c);
}

const log = createLogger('kept-local');

type CameraProject = { id: string; connectors?: ProjectConnectorBinding[] };

/**
 * Whether `file`, the absolute path a route is about to open, is a camera
 * keyframe whose pictures must stay on this computer. Everything outside a
 * camera's corpus, and a camera that lets cloud AI see its pictures, is not.
 */
export async function cameraKeepsFileLocal(
  ctx: ServiceContext,
  project: CameraProject,
  file: string,
): Promise<boolean> {
  const binding = await cameraBindingForFile(
    project,
    ctx.store.projectArtifactsDir(project.id),
    file,
  );
  return !!binding && !cameraAllowsCloud(binding);
}

/**
 * Whether this caller may read the pixels of `file`, the absolute path a
 * route is about to open. A camera's keyframes reach the person's own app
 * and on-device sessions; a cloud-model session only when the camera allows
 * it. Every route that opens an artifact image for a caller asks this, the
 * image tools included: a render or an edit of a keyframe carries its pixels.
 */
export async function callerMaySeeFilePixels(
  ctx: ServiceContext,
  c: Context,
  project: CameraProject,
  file: string,
): Promise<boolean> {
  if (!(await cameraKeepsFileLocal(ctx, project, file))) return true;
  return callerMaySeeLocation(ctx, c);
}

export const CAMERA_PIXELS_WITHHELD =
  "This camera's pictures stay on this computer: only gezels running on an on-device model may see them. Read the event record's description instead.";

export const CAMERA_PIXELS_CLOUD_ENGINE =
  "This camera's pictures stay on this computer, so they can't be sent to a cloud image engine. Pick an on-device image model, or turn on Let cloud AI see these pictures for this camera.";

export const CAMERA_PIXELS_PAIRED_ENGINE =
  "This camera's pictures stay on this computer, so they can't be sent to another computer's image engine. Pick an image model on this computer, or turn on Let cloud AI see these pictures for this camera.";

export const CAMERA_PIXELS_PAIRED_VIDEO_ENGINE =
  "This camera's pictures stay on this computer, so they can't be sent to another computer's video engine. Pick a video model on this computer, or turn on Let cloud AI see these pictures for this camera.";

/**
 * A picture from a connection whose data stays on models here goes to an
 * engine here, whoever asks, like a camera's keyframe.
 */
async function keptLocalInputRefusal(
  ctx: ServiceContext,
  c: Context,
  projectId: string,
  path: string,
  file: string | null,
  engine: 'this-computer' | 'paired' | 'cloud',
): Promise<string | null> {
  if (engine === 'this-computer') return keptLocalFileRefusal(ctx, c, projectId, path, file);
  const data = new KeptLocalData(ctx.store);
  const sources = await data.sourcesFor(projectId, await data.areas(projectId), path, file);
  if (sources.length === 0) return null;
  const names = sourceNames(sources);
  return `${names} stays on this computer, so this picture can't be sent to ${engine === 'cloud' ? 'a cloud' : "another computer's"} image engine. Pick a model on this computer, or turn on "Let cloud AI read this" for ${names} under the project's Connections.`;
}

/**
 * Whether a recording or a text to speak must be handled by the engine on this
 * computer, whichever one the person picked: it comes from a conversation or a
 * file whose data stays here, or from a caller that is neither the person nor
 * a gezel and so may not spend the person's credit.
 */
export async function speechStaysHere(
  ctx: ServiceContext,
  c: Context,
  from: SpeechSource,
): Promise<boolean> {
  const caller = callerSessionId(c);
  if (!caller && !isOwnerCaller(c)) return true;
  try {
    return await speechSourceStaysHere(ctx, caller, from);
  } catch (err) {
    log.warn(`could not check whether speech may leave this computer, so it stays: ${String(err)}`);
    return true;
  }
}

interface SpeechSource {
  projectId: string;
  sessionId?: string | undefined;
  artifactPath?: string;
}

async function speechSourceStaysHere(
  ctx: ServiceContext,
  caller: string | null,
  from: SpeechSource,
): Promise<boolean> {
  for (const sessionId of new Set([caller, from.sessionId])) {
    if (sessionId && (await ctx.chat.keptLocalSources(sessionId)).length > 0) return true;
  }
  if (!from.artifactPath) return false;
  const project = await ctx.store.getProject(from.projectId).catch(() => null);
  if (!project) return false;
  const file = await ctx.store
    .resolveProjectArtifactReadPath(from.projectId, from.artifactPath)
    .catch(() => null);
  const data = new KeptLocalData(ctx.store);
  const areas = await data.areas(from.projectId);
  if ((await data.sourcesFor(from.projectId, areas, from.artifactPath, file)).length > 0) {
    return true;
  }
  return file ? cameraKeepsFileLocal(ctx, project, file) : false;
}

/**
 * Why a picture input must not reach the engine about to use it, or null.
 * A camera keyframe whose pictures stay on this computer may go to an engine
 * here, for a caller allowed to see it (the result goes back to the caller),
 * and never to a paired server or a cloud model. Image editing and
 * image-to-video both ask this. Base64 inputs carry no path, so only the
 * routes that hand out a keyframe's bytes guard them.
 */
export async function cameraInputWithheld(
  ctx: ServiceContext,
  c: Context,
  projectId: string,
  inputs: ReadonlyArray<{ artifactPath: string } | { data: string }>,
  engine: 'this-computer' | 'paired' | 'cloud',
  medium: 'image' | 'video',
): Promise<string | null> {
  const project = await ctx.store.getProject(projectId).catch(() => null);
  if (!project) return null;
  for (const entry of inputs) {
    if (!('artifactPath' in entry)) continue;
    const stripped = entry.artifactPath.replace(/^artifacts\//, '');
    const file = await ctx.store.resolveProjectArtifactReadPath(projectId, stripped);
    const keptLocal = await keptLocalInputRefusal(ctx, c, projectId, stripped, file, engine);
    if (keptLocal) return keptLocal;
    if (!file || !(await cameraKeepsFileLocal(ctx, project, file))) continue;
    if (engine === 'cloud') return CAMERA_PIXELS_CLOUD_ENGINE;
    if (engine === 'paired') {
      return medium === 'video' ? CAMERA_PIXELS_PAIRED_VIDEO_ENGINE : CAMERA_PIXELS_PAIRED_ENGINE;
    }
    if (!(await callerMaySeeFilePixels(ctx, c, project, file))) return CAMERA_PIXELS_WITHHELD;
  }
  return null;
}
