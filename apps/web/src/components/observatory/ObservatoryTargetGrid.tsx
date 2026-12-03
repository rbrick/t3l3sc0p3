import { T, useGT, useMessages, Var } from "gt-react";
import { CrosshairIcon, MessageSquarePlusIcon } from "lucide-react";

import { Button } from "../ui/button";
import {
  previewAspect,
  TARGET_KIND_LABELS,
  targetPreviewUrl,
  type FieldSize,
  type TargetSummary,
} from "./observatoryTargets.logic";

/** Target cards with a sky preview at the rig's framing, for picking what to image. */
export function ObservatoryTargetGrid({
  targets,
  fov,
  onFrame,
  onImage,
}: {
  readonly targets: ReadonlyArray<TargetSummary>;
  readonly fov: FieldSize | undefined;
  readonly onFrame?: ((target: TargetSummary) => void) | undefined;
  readonly onImage?: ((target: TargetSummary) => void) | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const aspect = previewAspect(fov);

  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] gap-2">
      {targets.map((target) => {
        const fit =
          target.fill === undefined
            ? null
            : target.fill < 0.15
              ? gt`Small in frame`
              : target.fill > 1.4
                ? gt`Mosaic`
                : null;
        return (
          <li
            key={target.id}
            className="overflow-hidden rounded-md border border-border/60 bg-card/40 text-xs"
          >
            <img
              src={targetPreviewUrl(target, fov)}
              alt={target.name ?? target.id}
              loading="lazy"
              decoding="async"
              style={{ aspectRatio: aspect }}
              className="w-full bg-black object-cover"
            />
            <div className="grid gap-1 p-2">
              <div className="min-w-0">
                <p className="truncate font-medium text-sm">{target.name ?? target.id}</p>
                <p className="truncate text-muted-foreground">
                  {target.name ? `${target.id} · ` : ""}
                  {resolve(TARGET_KIND_LABELS[target.kind])}
                </p>
              </div>
              <p className="text-muted-foreground tabular-nums">
                <T>
                  <Var>{Math.round(target.altitudeDeg)}</Var>° up ·{" "}
                  <Var>{target.hoursUp.toFixed(1)}</Var> h left · <Var>{target.sizeArcmin}</Var>′
                </T>
                {fit ? ` · ${fit}` : null}
              </p>
              {onFrame || onImage ? (
                <div className="flex flex-wrap gap-1">
                  {onFrame ? (
                    <Button size="xs" variant="outline" onClick={() => onFrame(target)}>
                      <CrosshairIcon className="size-3" />
                      <T>Frame</T>
                    </Button>
                  ) : null}
                  {onImage ? (
                    <Button size="xs" variant="ghost-muted" onClick={() => onImage(target)}>
                      <MessageSquarePlusIcon className="size-3" />
                      <T>Image this</T>
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
