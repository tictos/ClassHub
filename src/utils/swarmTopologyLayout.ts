import type { PeerPresence, SwarmTelemetry, TargetOS } from '../types/mesh.ts';

export const HUB_NODE_ID = '__hub__';
export const ACTIVE_HTTP_LINK_TTL_MS = 3_800;
export const ACTIVE_LINK_TTL_MS = 6_000;

export function shouldShowTopologyView(options: {
  isNativeApp: boolean;
  clientOs: TargetOS;
}): boolean {
  if (options.isNativeApp) return false;
  if (options.clientOs === 'android' || options.clientOs === 'ios') return false;
  return true;
}

export interface TopologyNodePosition {
  peer: PeerPresence;
  x: number;
  y: number;
  radius: number;
  ring: 'inner' | 'outer';
  labelX: number;
  labelY: number;
  label: string;
}

export interface TopologyActiveLink {
  fromPeerId: string;
  toPeerId: string;
  transport: 'http' | 'p2p';
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  ctrlX: number;
  ctrlY: number;
  ageRatio: number; // 0 = brand new, 1 = about to expire
}

export interface SwarmTopologyLayout {
  width: number;
  height: number;
  cx: number;
  cy: number;
  hubRadius: number;
  ringRadii: number[];
  nodes: TopologyNodePosition[];
  links: TopologyActiveLink[];
}

function truncateLabel(name: string, maxChars: number): string {
  const clean = name.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1))}…`;
}

function computeCurvedControlPoint(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  cx: number,
  cy: number
): { ctrlX: number; ctrlY: number } {
  const midX = (fromX + toX) / 2;
  const midY = (fromY + toY) / 2;
  // Push quadratic control point radially away from the central HUB so Peer<->Peer arcs never cross the HUB badge
  const dx = midX - cx;
  const dy = midY - cy;
  const dist = Math.hypot(dx, dy);
  if (dist < 1) {
    const perpX = -(toY - fromY);
    const perpY = toX - fromX;
    const len = Math.max(1, Math.hypot(perpX, perpY));
    return {
      ctrlX: midX + (perpX / len) * 34,
      ctrlY: midY + (perpY / len) * 34,
    };
  }
  const push = Math.max(24, Math.min(48, Math.hypot(toX - fromX, toY - fromY) * 0.22));
  return {
    ctrlX: midX + (dx / dist) * push,
    ctrlY: midY + (dy / dist) * push,
  };
}

/**
 * Pure, deterministic topology layout calculator for SwarmVisualizer.
 * Guarantees:
 * - Safe padding so neither nodes nor text labels clip outside canvas edges
 * - Deterministic sorting by peerId so peers never jump randomly on telemetry ticks
 * - Automatic dual concentric rings when > 12 peers are connected
 * - Support for both Hub->Peer ('http') transfers and Peer<->Peer ('p2p') curved arcs
 * - Filtering of self-links, orphan links, and expired links
 */
export function computeSwarmTopologyLayout(
  peers: PeerPresence[],
  activeLinks: SwarmTelemetry['activeLinks'],
  rawWidth: number,
  rawHeight: number,
  nowMs = Date.now()
): SwarmTopologyLayout {
  const width = Math.max(280, Math.round(rawWidth));
  const height = Math.max(220, Math.round(rawHeight));
  const cx = width / 2;
  const cy = height / 2;
  const hubRadius = width < 420 ? 19 : 23;

  // Generous edge margins keep all peer circles and labels completely inside the canvas
  const marginX = Math.min(76, Math.max(52, width * 0.1));
  const marginY = 44;
  const maxRx = Math.max(54, cx - marginX);
  const maxRy = Math.max(54, cy - marginY);
  const outerRadius = Math.min(maxRx, maxRy);

  const nonHostPeers = peers
    .filter((p) => p.role !== 'host')
    .slice()
    .sort((a, b) => a.peerId.localeCompare(b.peerId));

  const useDualRing = nonHostPeers.length > 12;
  const innerCount = useDualRing ? Math.min(10, Math.floor(nonHostPeers.length * 0.42)) : nonHostPeers.length;
  const outerCount = useDualRing ? nonHostPeers.length - innerCount : 0;

  const innerRadius = useDualRing ? Math.max(hubRadius + 36, outerRadius * 0.56) : outerRadius;
  const ringRadii = useDualRing ? [innerRadius, outerRadius] : [outerRadius];

  const nodes: TopologyNodePosition[] = [];
  const positionById = new Map<string, TopologyNodePosition>();

  nonHostPeers.forEach((peer, idx) => {
    const isInner = !useDualRing || idx < innerCount;
    const ringIndex = isInner ? idx : idx - innerCount;
    const ringTotal = isInner ? Math.max(1, innerCount) : Math.max(1, outerCount);
    const radiusDist = isInner ? innerRadius : outerRadius;
    const angleOffset = !isInner ? Math.PI / ringTotal : 0;
    const angle = (ringIndex / ringTotal) * Math.PI * 2 - Math.PI / 2 + angleOffset;

    const x = cx + Math.cos(angle) * radiusDist;
    const y = cy + Math.sin(angle) * radiusDist;
    const isSeeding = peer.seedingChunksCount > 0;
    const nodeRadius = useDualRing ? (isSeeding ? 9.5 : 7.5) : isSeeding ? 12 : 9.5;

    const placeAbove = Math.sin(angle) < -0.55;
    const rawLabelY = placeAbove ? y - nodeRadius - 10 : y + nodeRadius + 13;
    const labelY = Math.max(15, Math.min(height - 12, rawLabelY));
    const labelX = Math.max(46, Math.min(width - 46, x));

    const maxChars = useDualRing ? 10 : 14;
    const node: TopologyNodePosition = {
      peer,
      x,
      y,
      radius: nodeRadius,
      ring: isInner ? 'inner' : 'outer',
      labelX,
      labelY,
      label: truncateLabel(peer.displayName, maxChars),
    };
    nodes.push(node);
    positionById.set(peer.peerId, node);
  });

  const links: TopologyActiveLink[] = [];
  const seenPairs = new Set<string>();

  for (const link of activeLinks) {
    if (!link.fromPeerId || !link.toPeerId || link.fromPeerId === link.toPeerId) continue;

    const isFromHub = link.fromPeerId === HUB_NODE_ID;
    const transport: 'http' | 'p2p' =
      link.transport === 'http' || isFromHub ? 'http' : 'p2p';
    const ttl = transport === 'http' ? ACTIVE_HTTP_LINK_TTL_MS : ACTIVE_LINK_TTL_MS;
    const age = nowMs - link.updatedAt;
    if (age > ttl) continue;

    const to = positionById.get(link.toPeerId);
    if (!to) continue;

    const from = isFromHub ? null : positionById.get(link.fromPeerId);
    if (!isFromHub && !from) continue;

    const dedupeKey = `${link.fromPeerId}->${link.toPeerId}:${transport}`;
    if (seenPairs.has(dedupeKey)) continue;
    seenPairs.add(dedupeKey);

    const fromX = isFromHub ? cx : from!.x;
    const fromY = isFromHub ? cy : from!.y;
    const ctrl = isFromHub
      ? { ctrlX: (fromX + to.x) / 2, ctrlY: (fromY + to.y) / 2 }
      : computeCurvedControlPoint(fromX, fromY, to.x, to.y, cx, cy);

    links.push({
      fromPeerId: link.fromPeerId,
      toPeerId: link.toPeerId,
      transport,
      fromX,
      fromY,
      toX: to.x,
      toY: to.y,
      ctrlX: ctrl.ctrlX,
      ctrlY: ctrl.ctrlY,
      ageRatio: Math.max(0, Math.min(1, age / ttl)),
    });
  }

  return {
    width,
    height,
    cx,
    cy,
    hubRadius,
    ringRadii,
    nodes,
    links,
  };
}

