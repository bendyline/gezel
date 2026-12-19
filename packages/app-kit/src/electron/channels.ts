/** IPC channel names, shared by both sides of the bridge. */
export const DEFAULT_CHANNEL_PREFIX = 'gezel-ai';

/** A channel prefix: letters, digits, dashes, dots and colons. */
const PREFIX = /^[A-Za-z][A-Za-z0-9:.-]{0,47}$/u;

/** Request ids the preload mints and main scopes to the renderer that sent them. */
export const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/u;

export function aiChannels(prefix: string = DEFAULT_CHANNEL_PREFIX) {
  if (!PREFIX.test(prefix)) throw new Error(`Invalid AI channel prefix: ${prefix}`);
  return {
    providerInstalled: `${prefix}:providerInstalled`,
    status: `${prefix}:status`,
    statusEvent: `${prefix}:status:event`,
    getPreferences: `${prefix}:getPreferences`,
    setPreferences: `${prefix}:setPreferences`,
    connect: `${prefix}:connect`,
    disconnect: `${prefix}:disconnect`,
    models: `${prefix}:models`,
    availableModels: `${prefix}:availableModels`,
    installStart: `${prefix}:modelInstall:start`,
    installCancel: `${prefix}:modelInstall:cancel`,
    installEvent: `${prefix}:modelInstall:event`,
    libraryList: `${prefix}:library:list`,
    libraryAdd: `${prefix}:library:add`,
    libraryCancel: `${prefix}:library:cancel`,
    libraryRemove: `${prefix}:library:remove`,
    libraryEvent: `${prefix}:library:event`,
    knowledgeState: `${prefix}:knowledge:state`,
    knowledgeUpdate: `${prefix}:knowledge:update`,
    knowledgeFind: `${prefix}:knowledge:find`,
    knowledgeSearch: `${prefix}:knowledge:search`,
    knowledgeRead: `${prefix}:knowledge:read`,
    chatStart: `${prefix}:chat:start`,
    chatCancel: `${prefix}:chat:cancel`,
    chatEvent: `${prefix}:chat:event`,
    turnStart: `${prefix}:turn:start`,
    turnCancel: `${prefix}:turn:cancel`,
    turnEvent: `${prefix}:turn:event`,
    turnToolCall: `${prefix}:turn:tool-call`,
    turnToolCancel: `${prefix}:turn:tool-cancel`,
    turnToolResult: `${prefix}:turn:tool-result`,
  } as const;
}

export type AiChannels = ReturnType<typeof aiChannels>;
