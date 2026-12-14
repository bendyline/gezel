import { IMPORTED_CHAT_MODEL_ID_PREFIX, LOCAL_FILE_CHAT_MODEL_ID_PREFIX } from './manifest.js';

/** Whether `id` names a chat model someone added from outside the catalog. */
export function isImportedChatModelId(id: string): boolean {
  return (
    id.startsWith(IMPORTED_CHAT_MODEL_ID_PREFIX) || id.startsWith(LOCAL_FILE_CHAT_MODEL_ID_PREFIX)
  );
}

/**
 * The downloaded model chats use when no model is chosen: the first listed
 * that the catalog carries, else the first listed. `listed` is an engine's
 * model listing in its own order, the order `gezel model list` prints.
 *
 * One rule for every reader. The local engine started on the first listed
 * model, the machine engine on the newest install, and `gezel model list`
 * marked the first listed "in use". A new CLI home on a computer with the
 * desktop app answered with a Qwen 2.5 7B imported from Hugging Face while the
 * listing named Qwen 3.5 2B (2026-12-13 npm ship audit). An import is the
 * person's experiment, so it is used only when nothing else is downloaded.
 */
export function unpinnedChatModel<T extends { id: string }>(listed: readonly T[]): T | undefined {
  return listed.find((model) => !isImportedChatModelId(model.id)) ?? listed[0];
}
