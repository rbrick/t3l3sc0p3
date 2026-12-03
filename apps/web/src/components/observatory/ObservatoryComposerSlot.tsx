import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { lazy, Suspense } from "react";

const ObservatoryComposerTargets = lazy(() =>
  import("./ObservatoryComposerTargets").then((module) => ({
    default: module.ObservatoryComposerTargets,
  })),
);

/** The composer's target picker button, loaded apart from the composer's own bundle. */
export function ObservatoryComposerSlot(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
}) {
  return (
    <Suspense fallback={null}>
      <ObservatoryComposerTargets {...props} />
    </Suspense>
  );
}
