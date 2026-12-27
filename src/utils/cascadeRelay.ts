import type { SharedFileMeta, TransferProgressState } from '../types/mesh.ts';

export interface CascadeWaveStep {
  wave: number;
  activeHubs: number;
  newlyCovered: number;
  cumulativeCovered: number;
  label: string;
}

export interface CascadeWavePlan {
  totalStudents: number;
  directWifiLimit: number;
  wavesNeeded: number;
  relaysNeededForWave2: number;
  maxCapacityInTwoWaves: number;
  steps: CascadeWaveStep[];
}

/**
 * Computes a multi-wave P2P Relay Cascade plan to bypass the 8–12 client Wi-Fi radio limit
 * without needing a router or personal hotspot passwords:
 * - Wave 1: Primary Hub serves up to `directWifiLimit` students (with WebRTC BitTorrent swarm).
 * - Wave 2+: Finished students flip into temporary Ephemeral Relay Hubs, multiplying capacity by (1 + limit) per wave!
 */
export function computeCascadeWavePlan(
  rawTotalStudents: number,
  rawDirectWifiLimit = 8
): CascadeWavePlan {
  const totalStudents = Math.max(1, Math.min(500, Math.round(rawTotalStudents)));
  const directWifiLimit = Math.max(2, Math.min(32, Math.round(rawDirectWifiLimit)));

  const steps: CascadeWaveStep[] = [];
  let cumulative = 0;
  let wave = 1;
  let availableHubs = 1;

  while (cumulative < totalStudents && wave <= 5) {
    const remaining = totalStudents - cumulative;
    // Only spin up as many Relay Hubs as needed for this wave
    const hubsToUse = Math.min(availableHubs, Math.ceil(remaining / directWifiLimit));
    const waveCapacity = hubsToUse * directWifiLimit;
    const newlyCovered = Math.min(remaining, waveCapacity);
    cumulative += newlyCovered;

    steps.push({
      wave,
      activeHubs: hubsToUse,
      newlyCovered,
      cumulativeCovered: cumulative,
      label:
        wave === 1
          ? `Vague 1 : Hub principal → ${newlyCovered} élève(s)`
          : `Vague ${wave} : ${hubsToUse} élève(s) Relais → +${newlyCovered} élève(s) (${cumulative}/${totalStudents})`,
    });

    // Every student who already finished can act as a Relay Hub in the next wave (plus the Primary Hub)
    availableHubs = 1 + cumulative;
    wave += 1;
  }

  const remainingAfterWave1 = Math.max(0, totalStudents - directWifiLimit);
  const relaysNeededForWave2 =
    remainingAfterWave1 > 0 ? Math.min(directWifiLimit, Math.ceil(remainingAfterWave1 / directWifiLimit)) : 0;

  return {
    totalStudents,
    directWifiLimit,
    wavesNeeded: steps.length,
    relaysNeededForWave2,
    maxCapacityInTwoWaves: directWifiLimit + directWifiLimit * directWifiLimit,
    steps,
  };
}

export function isTransferRelayReady(
  file: SharedFileMeta,
  progress: TransferProgressState | undefined
): boolean {
  if (!progress) return false;
  if (progress.status !== 'completed' && progress.status !== 'seeding') return false;
  return file.size > 0;
}

export type RelayNetworkMode = 'same_wifi' | 'ephemeral_wifi';

export function buildRelayHubName(studentName: string, wave = 2): string {
  const clean = studentName.trim().slice(0, 28) || 'Élève';
  const clampedWave = Math.max(2, Math.min(5, Math.round(wave)));
  return `Relais Vague ${clampedWave} — ${clean}`;
}

export function requiresHotspotCreationForRelay(mode: RelayNetworkMode): boolean {
  return mode === 'ephemeral_wifi';
}

