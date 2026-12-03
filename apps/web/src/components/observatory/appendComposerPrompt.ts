import type { ScopedThreadRef } from "@t3tools/contracts";

import { useComposerDraftStore } from "../../composerDraftStore";

/** Adds text to a chat's message box for the user to send, after anything already there. */
export const appendComposerPrompt = (threadRef: ScopedThreadRef, text: string) => {
  const store = useComposerDraftStore.getState();
  const existing = store.getComposerDraft(threadRef)?.prompt ?? "";
  store.setPrompt(threadRef, existing.trim() === "" ? text : `${existing.trimEnd()}\n\n${text}`);
};
