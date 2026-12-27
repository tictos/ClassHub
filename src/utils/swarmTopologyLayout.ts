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

export interface DirectionalPeerCard {
  peer: PeerPresence;
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  subtitle: string;
  isReceivingHttp: boolean;
  isTransferringP2P: boolean;
  isSeeding: boolean;
  isSleeping: boolean;
  isTeacher: boolean;
}

export interface DirectionalFlowPath {
  id: string;
  kind: 'broadcast' | 'publish' | 'p2p';
  d: string;
  active: boolean;
  fromPeerId: string;
  toPeerId: string;
}

export interface DirectionalTopologyLayout {
  width: number;
  height: number;
  hubRect: {
    x: number;
    y: number;
    width: number;
    height: number;
    cx: number;
    cy: number;
  };
  hubLabel: string;
  hasRemoteTeachers: boolean;
  overflowCount: number;
  peerCards: DirectionalPeerCard[];
  broadcastPaths: DirectionalFlowPath[];
  publishPaths: DirectionalFlowPath[];
  p2pPaths: DirectionalFlowPath[];
}

/**
 * Pure deterministic layout for the left-to-right directional SVG topology view.
 * - Left: Local Hub card (cobalt + optional amber role badge when hosted by a teacher/initiator)
 * - Right: Up to 6 connected participant cards stacked cleanly (overflow summarized cleanly)
 * - Flows:
 *   1. broadcast (cobalt): Hub Local -> Peer (HTTP / course distribution)
 *   2. publish (amber): Remote Teacher -> Hub Local (resource publishing, NOT homework collection)
 *   3. p2p (emerald): Peer <-> Peer (direct WebRTC swarm / relay assistance)
 */
export function computeDirectionalTopologyLayout(
  peers: PeerPresence[],
  activeLinks: SwarmTelemetry['activeLinks'],
  osLabelFn: (os: TargetOS) => string,
  nowMs = Date.now(),
  maxVisiblePeers = 6
): DirectionalTopologyLayout {
  const hostPeer = peers.find((p) => p.role === 'host');
  const hubLabel = hostPeer ? truncateLabel(hostPeer.displayName, 22) : 'Hub Local';

  // Sort deterministically: active peers first (teachers before students), then sleeping peers last
  const nonHostPeers = peers
    .filter((p) => p.role !== 'host')
    .slice()
    .sort((a, b) => {
      const aSleep = a.connectionState === 'sleeping' ? 1 : 0;
      const bSleep = b.connectionState === 'sleeping' ? 1 : 0;
      if (aSleep !== bSleep) return aSleep - bSleep;
      if (a.role === 'teacher' && b.role !== 'teacher') return -1;
      if (b.role === 'teacher' && a.role !== 'teacher') return 1;
      if (a.seedingChunksCount !== b.seedingChunksCount) {
        return b.seedingChunksCount - a.seedingChunksCount;
      }
      return a.peerId.localeCompare(b.peerId);
    });

  const visiblePeers = nonHostPeers.slice(0, maxVisiblePeers);
  const overflowCount = Math.max(0, nonHostPeers.length - visiblePeers.length);

  const width = 960;
  const cardW = 228;
  const cardH = 54;
  const gapY = visiblePeers.length >= 5 ? 26 : 32;
  const topBottomPad = overflowCount > 0 ? 44 : 36;
  const stackHeight =
    visiblePeers.length > 0
      ? visiblePeers.length * cardH + (visiblePeers.length - 1) * gapY
      : 0;
  const height = Math.max(320, stackHeight + topBottomPad * 2 + (overflowCount > 0 ? 30 : 0));

  const hubW = 228;
  const hubH = 128;
  const hubX = 86;
  const hubY = Math.round((height - hubH) / 2);
  const hubRect = {
    x: hubX,
    y: hubY,
    width: hubW,
    height: hubH,
    cx: hubX + hubW / 2,
    cy: hubY + hubH / 2,
  };

  // Fresh active links map
  const freshLinks = activeLinks.filter((link) => {
    if (!link.fromPeerId || !link.toPeerId || link.fromPeerId === link.toPeerId) return false;
    const isHttp = link.transport === 'http' || link.fromPeerId === HUB_NODE_ID;
    const ttl = isHttp ? ACTIVE_HTTP_LINK_TTL_MS : ACTIVE_LINK_TTL_MS;
    return nowMs - link.updatedAt <= ttl;
  });

  const activeHttpReceivers = new Set<string>();
  const activeP2PPairs: Array<{ from: string; to: string }> = [];
  const activeP2PPeers = new Set<string>();
  const seenP2P = new Set<string>();

  for (const link of freshLinks) {
    const isHttp = link.transport === 'http' || link.fromPeerId === HUB_NODE_ID;
    if (isHttp) {
      activeHttpReceivers.add(link.toPeerId);
    } else {
      activeP2PPeers.add(link.fromPeerId);
      activeP2PPeers.add(link.toPeerId);
      const pairKey = [link.fromPeerId, link.toPeerId].sort().join('<->');
      if (!seenP2P.has(pairKey)) {
        seenP2P.add(pairKey);
        activeP2PPairs.push({ from: link.fromPeerId, to: link.toPeerId });
      }
    }
  }

  const stackStartY =
    visiblePeers.length > 0
      ? Math.round((height - stackHeight - (overflowCount > 0 ? 28 : 0)) / 2)
      : 0;
  const peerX = 638;

  const peerCards: DirectionalPeerCard[] = visiblePeers.map((peer, idx) => {
    const y = stackStartY + idx * (cardH + gapY);
    const isSleeping = peer.connectionState === 'sleeping';
    const isTeacher = peer.role === 'teacher';
    const isSeeding = !isSleeping && peer.seedingChunksCount > 0;
    const isReceivingHttp = !isSleeping && activeHttpReceivers.has(peer.peerId);
    const isTransferringP2P = !isSleeping && activeP2PPeers.has(peer.peerId);

    const status = isSleeping
      ? 'En veille'
      : isTeacher
        ? 'Professeur'
        : isTransferringP2P
          ? 'Relais P2P actif'
          : isReceivingHttp
            ? 'Téléchargement…'
            : isSeeding
              ? 'Relais P2P'
              : 'Connecté';

    return {
      peer,
      x: peerX,
      y,
      width: cardW,
      height: cardH,
      label: truncateLabel(peer.displayName, 22),
      subtitle: `${osLabelFn(peer.os)} · ${status}`,
      isReceivingHttp,
      isTransferringP2P,
      isSeeding,
      isSleeping,
      isTeacher,
    };
  });

  const cardById = new Map<string, DirectionalPeerCard>();
  for (const card of peerCards) {
    cardById.set(card.peer.peerId, card);
  }

  const hubRightX = hubRect.x + hubRect.width + 6;
  const broadcastPaths: DirectionalFlowPath[] = [];
  const publishPaths: DirectionalFlowPath[] = [];

  peerCards.forEach((card, idx) => {
    const total = Math.max(1, peerCards.length);
    const anchorRatio = total === 1 ? 0.5 : 0.18 + (idx / (total - 1)) * 0.64;
    const startY = hubRect.y + hubRect.height * anchorRatio;
    const endX = card.x - 6;
    const midY = card.y + card.height / 2;
    const ctrlX = Math.round((hubRightX + endX) / 2);
    const isActiveTeacher = card.isTeacher && !card.isSleeping;

    // Cobalt flow: Hub Local -> Peer (bow slightly upward when paired with Teacher publish curve)
    const bcastStartY = Math.round(isActiveTeacher ? Math.max(hubRect.y + 18, startY - 10) : startY);
    const bcastEndY = Math.round(isActiveTeacher ? card.y + 16 : midY);
    const bcastCtrlY = Math.round(
      isActiveTeacher
        ? Math.min(bcastStartY, bcastEndY) - 24
        : (bcastStartY + bcastEndY) / 2 + (bcastEndY - hubRect.cy) * -0.14
    );

    broadcastPaths.push({
      id: `bcast-${card.peer.peerId}`,
      kind: 'broadcast',
      d: `M ${hubRightX} ${bcastStartY} Q ${ctrlX} ${bcastCtrlY} ${endX} ${bcastEndY}`,
      active: card.isReceivingHttp,
      fromPeerId: HUB_NODE_ID,
      toPeerId: card.peer.peerId,
    });

    // Amber flow: Remote Teacher -> Hub Local (distinct lower arc so arrows never overlap)
    if (isActiveTeacher) {
      const pubStartY = Math.round(card.y + card.height - 15);
      const pubEndY = Math.round(Math.min(hubRect.y + hubRect.height - 18, startY + 18));
      const pubCtrlY = Math.round(Math.max(pubStartY, pubEndY) + 22);
      publishPaths.push({
        id: `pub-${card.peer.peerId}`,
        kind: 'publish',
        d: `M ${endX} ${pubStartY} Q ${ctrlX} ${pubCtrlY} ${hubRightX} ${pubEndY}`,
        active: true,
        fromPeerId: card.peer.peerId,
        toPeerId: HUB_NODE_ID,
      });
    }
  });

  // Emerald bidirectional P2P links (real active transfers first, plus calm adjacent guides for connected students)
  const p2pPaths: DirectionalFlowPath[] = [];
  for (const pair of activeP2PPairs) {
    const a = cardById.get(pair.from);
    const b = cardById.get(pair.to);
    if (!a || !b) continue;
    const top = a.y <= b.y ? a : b;
    const bot = a.y <= b.y ? b : a;
    const isAdjacent = Math.abs(peerCards.indexOf(top) - peerCards.indexOf(bot)) === 1;
    if (isAdjacent) {
      const cx = Math.round(top.x + top.width / 2);
      p2pPaths.push({
        id: `p2p-${top.peer.peerId}-${bot.peer.peerId}`,
        kind: 'p2p',
        d: `M ${cx} ${top.y + top.height + 6} L ${cx} ${bot.y - 6}`,
        active: true,
        fromPeerId: pair.from,
        toPeerId: pair.to,
      });
    } else {
      const startX = top.x + top.width + 6;
      const startY = Math.round(top.y + top.height / 2);
      const endY = Math.round(bot.y + bot.height / 2);
      const arcX = Math.min(width - 18, startX + 42);
      p2pPaths.push({
        id: `p2p-${top.peer.peerId}-${bot.peer.peerId}`,
        kind: 'p2p',
        d: `M ${startX} ${startY} Q ${arcX} ${Math.round((startY + endY) / 2)} ${startX} ${endY}`,
        active: true,
        fromPeerId: pair.from,
        toPeerId: pair.to,
      });
    }
  }

  // When no live P2P transfer is active right now, show subtle adjacent guides between non-sleeping student cards
  // so users can visually understand the P2P direction in "Entraide P2P" mode without faking traffic
  if (p2pPaths.length === 0) {
    const studentCards = peerCards.filter((c) => !c.isTeacher && !c.isSleeping);
    for (let i = 0; i < studentCards.length - 1; i++) {
      const top = studentCards[i];
      const bot = studentCards[i + 1];
      const isDirectNeighbor = peerCards.indexOf(bot) - peerCards.indexOf(top) === 1;
      if (!isDirectNeighbor) continue;
      const cx = Math.round(top.x + top.width / 2);
      p2pPaths.push({
        id: `p2p-guide-${top.peer.peerId}-${bot.peer.peerId}`,
        kind: 'p2p',
        d: `M ${cx} ${top.y + top.height + 6} L ${cx} ${bot.y - 6}`,
        active: false,
        fromPeerId: top.peer.peerId,
        toPeerId: bot.peer.peerId,
      });
    }
  }

  return {
    width,
    height,
    hubRect,
    hubLabel,
    hasRemoteTeachers: peerCards.some((c) => c.isTeacher && !c.isSleeping),
    overflowCount,
    peerCards,
    broadcastPaths,
    publishPaths,
    p2pPaths,
  };
}


