import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type { ReactNode } from "react";

import ObservatoryFramingCard from "./ObservatoryFramingCard";
import ObservatoryTargetsCard from "./ObservatoryTargetsCard";

/** Renders an observatory fence (framing card or target picker), loaded only when one appears. */
export default function ObservatoryChatBlock(props: {
  readonly language: string;
  readonly code: string;
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly fallback: ReactNode;
}) {
  const { language, ...rest } = props;
  return language === "t3-targets" ? (
    <ObservatoryTargetsCard {...rest} />
  ) : (
    <ObservatoryFramingCard {...rest} />
  );
}
