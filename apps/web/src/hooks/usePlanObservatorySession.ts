import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId } from "@t3tools/contracts";

import { readProjects } from "../state/entities";
import { useNewThreadHandler } from "./useHandleNewThread";
import { useScratchProject } from "./useScratchProject";

const PLAN_SESSION_PROMPT =
  "Plan an imaging session for tonight on this rig. First check rig status, connected equipment, and filters, then ask me what target(s) I want to image or suggest good options for tonight, build a sequence with startup and teardown steps matching this rig's devices, and wait for my approval before loading or starting it.";

/** Starts a new chat thread on the rig's host seeded with a session-planning starter prompt. */
export function usePlanObservatorySession() {
  const handleNewThread = useNewThreadHandler();
  const { scratchWorkspaceRootFor, openScratchProject } = useScratchProject();

  return async (environmentId: EnvironmentId) => {
    const projects = readProjects().filter(
      (project) => project.environmentId === environmentId && project.archivedAt == null,
    );
    const scratchRoot = scratchWorkspaceRootFor(environmentId);
    const targetProject =
      projects.find((project) => isScratchProject(project, scratchRoot)) ??
      projects[0] ??
      (await openScratchProject(environmentId));
    if (targetProject === null) return null;
    return await handleNewThread(scopeProjectRef(targetProject.environmentId, targetProject.id), {
      prompt: PLAN_SESSION_PROMPT,
    });
  };
}
