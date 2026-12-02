import {
  encodeRemoteRigTarget,
  resolveNinaInstances,
  type EnvironmentId,
  type ServerConfig,
} from "@t3tools/contracts";

export interface MobileObservatoryRig {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly instanceId?: string | undefined;
  readonly label: string;
  readonly shortLabel: string;
  readonly kind: "nina" | "remote";
}

export function mobileObservatoryRigKey(
  environmentId: EnvironmentId,
  instanceId?: string | undefined,
): string {
  const trimmed = instanceId?.trim();
  return trimmed !== undefined && trimmed !== "" && trimmed !== "default"
    ? `${environmentId}::${trimmed}`
    : environmentId;
}

export function resolveMobileObservatoryRigs(
  configs: ReadonlyMap<EnvironmentId, ServerConfig>,
): ReadonlyArray<MobileObservatoryRig> {
  const rigs: Array<MobileObservatoryRig> = [];
  for (const [environmentId, config] of configs) {
    const observatory = config.settings.observatory;
    const environmentLabel = config.environment.label;
    const ninaInstances = resolveNinaInstances(observatory);
    const remoteRigs = observatory.remoteRigs;
    const totalCount = ninaInstances.length + remoteRigs.length;

    for (const instance of ninaInstances) {
      const isLegacyDefault = observatory.nina.instances.length === 0;
      const instanceId = isLegacyDefault ? undefined : instance.id;
      const showInstanceName = totalCount > 1 || !isLegacyDefault;
      rigs.push({
        key: mobileObservatoryRigKey(environmentId, instanceId),
        environmentId,
        ...(instanceId === undefined ? {} : { instanceId }),
        label: showInstanceName ? `${environmentLabel} · ${instance.name}` : environmentLabel,
        shortLabel: showInstanceName ? instance.name : environmentLabel,
        kind: "nina",
      });
    }

    for (const remote of remoteRigs) {
      const instanceId = encodeRemoteRigTarget(remote.id);
      rigs.push({
        key: mobileObservatoryRigKey(environmentId, instanceId),
        environmentId,
        instanceId,
        label: `${environmentLabel} · ${remote.name}`,
        shortLabel: remote.name,
        kind: "remote",
      });
    }
  }
  return rigs;
}
