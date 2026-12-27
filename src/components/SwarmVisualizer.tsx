import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Network } from 'lucide-react';
import type { SwarmTelemetry } from '../types/mesh.ts';
import { formatBytes } from '../utils/formatters.ts';
import { getOSLabel } from '../utils/osDetect.ts';
import { computeSwarmTopologyLayout } from '../utils/swarmTopologyLayout.ts';

interface SwarmVisualizerProps {
  telemetry: SwarmTelemetry;
  isDark: boolean;
  showKpiStrip?: boolean;
  showDevicesTable?: boolean;
  showTopologyCanvas?: boolean;
  compact?: boolean;
  title?: string;
  currentPeerId?: string;
}

/**
 * Shortens an SVG line segment or quadratic curve end so arrowheads stop right at the edge
 * of the target peer circle rather than hiding underneath it.
 */
function trimEndpointToward(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  trimStart: number,
  trimEnd: number
): { x1: number; y1: number; x2: number; y2: number } {
  const dx = toX - fromX;
  const dy = toY - fromY;
  const len = Math.max(1, Math.hypot(dx, dy));
  const ux = dx / len;
  const uy = dy / len;
  return {
    x1: fromX + ux * Math.min(trimStart, len * 0.4),
    y1: fromY + uy * Math.min(trimStart, len * 0.4),
    x2: toX - ux * Math.min(trimEnd, len * 0.4),
    y2: toY - uy * Math.min(trimEnd, len * 0.4),
  };
}

export const SwarmVisualizer: React.FC<SwarmVisualizerProps> = ({
  telemetry,
  isDark,
  showKpiStrip = true,
  showDevicesTable = true,
  showTopologyCanvas = true,
  compact = false,
  title = 'Topologie de l’essaim P2P',
  currentPeerId,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [canvasSize, setCanvasSize] = useState<{ width: number; height: number }>({
    width: compact ? 640 : 820,
    height: compact ? 290 : 370,
  });
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Keep topology width responsive to desktop containers without awkward side voids
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width >= 260) {
        setCanvasSize({
          width: Math.round(rect.width),
          height: compact ? 290 : 370,
        });
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [compact]);

  // Tick local clock while active links exist so expired pulses vanish smoothly right at TTL
  useEffect(() => {
    setNowMs(Date.now());
    if (telemetry.activeLinks.length === 0) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [telemetry.activeLinks]);

  const layout = useMemo(
    () =>
      computeSwarmTopologyLayout(
        telemetry.peers,
        telemetry.activeLinks,
        canvasSize.width,
        canvasSize.height,
        nowMs
      ),
    [telemetry.peers, telemetry.activeLinks, canvasSize.width, canvasSize.height, nowMs]
  );

  const nonHostPeers = useMemo(
    () => telemetry.peers.filter((p) => p.role !== 'host'),
    [telemetry.peers]
  );
  const activePeersCount = nonHostPeers.filter((p) => p.connectionState !== 'sleeping').length;
  const sleepingPeersCount = nonHostPeers.length - activePeersCount;
  const totalTransferred = telemetry.bytesServedByHost + telemetry.bytesSharedByPeers;

  const activeHttpLinks = layout.links.filter((l) => l.transport === 'http');
  const activeP2PLinks = layout.links.filter((l) => l.transport === 'p2p');
  const isTransferring = layout.links.length > 0;
  const hostPeer = telemetry.peers.find((p) => p.role === 'host');
  const hostSleeping = hostPeer?.connectionState === 'sleeping';

  const nodeRadiusByPeerId = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of layout.nodes) {
      map.set(n.peer.peerId, n.radius);
    }
    return map;
  }, [layout.nodes]);

  const palette = isDark
    ? {
        canvasBg: '#080E1D',
        ringStroke: '#1E293B',
        spokeActive: '#2A406A',
        spokeSleeping: '#475569',
        hubFill: hostSleeping ? '#1F2937' : '#10244E',
        hubStroke: hostSleeping ? '#F59E0B' : '#3B82F6',
        hubText: '#FFFFFF',
        hubSub: '#9CB0D4',
        httpStroke: '#60A5FA',
        p2pStroke: '#34D399',
        studentFill: '#0E243B',
        studentStroke: '#60A5FA',
        seedFill: '#0B2921',
        seedStroke: '#34D399',
        teacherFill: '#291D0B',
        teacherStroke: '#F59E0B',
        sleepFill: '#141B2B',
        sleepStroke: '#94A3B8',
        label: '#E2E8F0',
        labelSleep: '#94A3B8',
        selfRing: '#F59E0B',
        dotOnline: '#34D399',
        dotSleep: '#F59E0B',
        emptyText: '#94A3B8',
      }
    : {
        canvasBg: '#F8FAFC',
        ringStroke: '#CBD5E1',
        spokeActive: '#CBD5E1',
        spokeSleeping: '#94A3B8',
        hubFill: hostSleeping ? '#FEF3C7' : '#EFF6FF',
        hubStroke: hostSleeping ? '#D97706' : '#2563EB',
        hubText: '#0F172A',
        hubSub: '#475569',
        httpStroke: '#2563EB',
        p2pStroke: '#059669',
        studentFill: '#EFF6FF',
        studentStroke: '#3B82F6',
        seedFill: '#ECFDF5',
        seedStroke: '#10B981',
        teacherFill: '#FFFBEB',
        teacherStroke: '#D97706',
        sleepFill: '#F1F5F9',
        sleepStroke: '#94A3B8',
        label: '#0F172A',
        labelSleep: '#64748B',
        selfRing: '#D97706',
        dotOnline: '#10B981',
        dotSleep: '#D97706',
        emptyText: '#64748B',
      };

  const markerSuffix = isDark ? 'dark' : 'light';
  const showActiveMotion = !prefersReducedMotion;

  return (
    <div className="space-y-6">
      {/* KPI Bandwidth Savings Strip */}
      {showKpiStrip && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <div className="rounded-2xl border cm-card-emerald p-4">
            <div className="text-xs font-bold text-emerald-700 dark:text-[#34d399]">
              Appareils
            </div>
            <div className="mt-1 text-2xl font-extrabold font-mono tabular-nums text-slate-950 dark:text-white">
              {telemetry.totalPeers}
            </div>
            <div className="mt-0.5 text-xs text-slate-600 dark:text-[#96b8ab] tabular-nums">
              {telemetry.studentCount} élève(s) · {telemetry.teacherCount} prof.
            </div>
          </div>

          <div className="rounded-2xl border cm-card-blue p-4">
            <div className="text-xs font-bold text-blue-700 dark:text-[#6ea8ff]">
              Via Hôte
            </div>
            <div className="mt-1 text-2xl font-extrabold font-mono tabular-nums text-blue-700 dark:text-white">
              {formatBytes(telemetry.bytesServedByHost)}
            </div>
            <div className="mt-0.5 text-xs text-slate-600 dark:text-[#9cb0d4]">
              Source principale
            </div>
          </div>

          <div className="rounded-2xl border cm-card-emerald p-4">
            <div className="text-xs font-bold text-emerald-700 dark:text-[#34d399]">
              Partagé entre pairs
            </div>
            <div className="mt-1 text-2xl font-extrabold font-mono tabular-nums text-emerald-700 dark:text-[#34d399]">
              {formatBytes(telemetry.bytesSharedByPeers)}
            </div>
            <div className="mt-0.5 text-xs text-slate-600 dark:text-[#96b8ab] tabular-nums">
              {telemetry.activeP2PLinks} lien(s) actif(s)
            </div>
          </div>

          <div className="rounded-2xl border cm-card-amber p-4">
            <div className="text-xs font-bold text-amber-700 dark:text-[#fbbf24]">
              Wi-Fi économisé
            </div>
            <div className="mt-1 text-2xl font-extrabold font-mono tabular-nums text-amber-700 dark:text-[#fbbf24]">
              {telemetry.bandwidthSavedPercent} %
            </div>
            <div className="mt-0.5 text-xs text-slate-600 dark:text-[#d9be93] tabular-nums">
              {formatBytes(totalTransferred)} au total
            </div>
          </div>
        </div>
      )}

      {/* Radial Orbital Hub-and-Spoke Topology (Desktop) */}
      {showTopologyCanvas && (
        <div
          data-testid="swarm-topology-card"
          className="hidden md:flex flex-col gap-4 rounded-2xl border cm-card-blue p-5 sm:p-6 overflow-hidden"
        >
          {/* Header & Real-time Status Summary */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5 min-w-0">
              <Network
                className="w-5 h-5 text-emerald-600 dark:text-[#34d399] shrink-0"
                aria-hidden="true"
              />
              <h3 className="text-base sm:text-lg font-bold text-slate-950 dark:text-white">
                {title}
              </h3>
              <span className="inline-flex items-center rounded-full bg-emerald-100 text-emerald-900 dark:bg-[#25A475] dark:text-[#002114] px-2.5 py-0.5 text-[11px] font-bold">
                100% Local
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs font-semibold tabular-nums">
              <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-[#34d399]">
                <span className="h-2 w-2 rounded-full bg-emerald-500" aria-hidden="true" />
                {activePeersCount} actif(s)
              </span>
              {sleepingPeersCount > 0 && (
                <span className="inline-flex items-center gap-1.5 text-amber-700 dark:text-[#fbbf24]">
                  <span className="h-2 w-2 rounded-full bg-amber-500" aria-hidden="true" />
                  {sleepingPeersCount} en veille
                </span>
              )}
              {activeHttpLinks.length > 0 && (
                <span className="inline-flex items-center gap-1.5 text-blue-700 dark:text-[#6ea8ff]">
                  <span
                    className="h-2 w-2 rounded-full bg-blue-500 animate-pulse"
                    aria-hidden="true"
                  />
                  {activeHttpLinks.length} Hôte
                </span>
              )}
              {activeP2PLinks.length > 0 && (
                <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-[#34d399]">
                  <span
                    className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse"
                    aria-hidden="true"
                  />
                  {activeP2PLinks.length} P2P
                </span>
              )}
            </div>
          </div>

          {/* Responsive Orbital SVG Canvas */}
          <div
            ref={containerRef}
            className="w-full rounded-xl border border-slate-200 dark:border-[#21365f] bg-[#F8FAFC] dark:bg-[#080E1D] overflow-hidden"
          >
            <svg
              data-testid="swarm-svg-topology"
              data-node-count={layout.nodes.length}
              data-active-count={activePeersCount}
              data-sleeping-count={sleepingPeersCount}
              data-link-count={layout.links.length}
              data-http-links={activeHttpLinks.length}
              data-p2p-links={activeP2PLinks.length}
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              className="w-full h-auto block"
              role="img"
              aria-label="Topologie orbitale temps réel de l’essaim P2P ClassMesh"
            >
              <defs>
                <marker
                  id={`orb-arrow-http-${markerSuffix}`}
                  viewBox="0 0 10 10"
                  refX="8.5"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill={palette.httpStroke} />
                </marker>
                <marker
                  id={`orb-arrow-p2p-${markerSuffix}`}
                  viewBox="0 0 10 10"
                  refX="8.5"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill={palette.p2pStroke} />
                </marker>
              </defs>

              {/* Concentric Orbital Rings */}
              {layout.ringRadii.map((r, idx) => (
                <circle
                  key={`ring-${idx}`}
                  cx={layout.cx}
                  cy={layout.cy}
                  r={r}
                  fill="none"
                  stroke={palette.ringStroke}
                  strokeWidth="1"
                  strokeDasharray={idx === 0 && layout.ringRadii.length > 1 ? '4 6' : '3 5'}
                />
              ))}

              {/* Subtle Base Spokes showing live connectivity (solid faint = active, dashed = sleeping) */}
              {layout.nodes.map((node) => {
                const isSleeping = node.peer.connectionState === 'sleeping';
                const seg = trimEndpointToward(
                  layout.cx,
                  layout.cy,
                  node.x,
                  node.y,
                  layout.hubRadius + 2,
                  node.radius + 2
                );
                return (
                  <line
                    key={`spoke-${node.peer.peerId}`}
                    x1={seg.x1}
                    y1={seg.y1}
                    x2={seg.x2}
                    y2={seg.y2}
                    stroke={isSleeping ? palette.spokeSleeping : palette.spokeActive}
                    strokeWidth={isSleeping ? 1 : 1.25}
                    strokeOpacity={isSleeping ? 0.35 : 0.45}
                    strokeDasharray={isSleeping ? '4 5' : undefined}
                  />
                );
              })}

              {/* Empty classroom state */}
              {layout.nodes.length === 0 && (
                <text
                  x={layout.cx}
                  y={layout.height - 26}
                  textAnchor="middle"
                  fill={palette.emptyText}
                  fontSize="12.5"
                  fontWeight="500"
                >
                  En attente des appareils via le QR Code ou le code PIN
                </text>
              )}

              {/* ACTIVE HTTP FLOWS: Hub -> Peer (real live traffic only) */}
              {activeHttpLinks.map((link) => {
                const targetR = nodeRadiusByPeerId.get(link.toPeerId) ?? 10;
                const seg = trimEndpointToward(
                  link.fromX,
                  link.fromY,
                  link.toX,
                  link.toY,
                  layout.hubRadius + 4,
                  targetR + 5
                );
                const d = `M ${seg.x1.toFixed(1)} ${seg.y1.toFixed(1)} L ${seg.x2.toFixed(1)} ${seg.y2.toFixed(1)}`;
                const opacity = Math.max(0.32, 1 - link.ageRatio * 0.65);

                return (
                  <g key={`http-${link.fromPeerId}-${link.toPeerId}`} opacity={opacity}>
                    <path
                      d={d}
                      fill="none"
                      stroke={palette.httpStroke}
                      strokeWidth="2.5"
                      className={showActiveMotion ? 'cm-flow-line' : ''}
                      markerEnd={`url(#orb-arrow-http-${markerSuffix})`}
                    />
                    {showActiveMotion && (
                      <circle r="4.2" fill={palette.httpStroke}>
                        <animateMotion path={d} dur="1.05s" repeatCount="indefinite" />
                      </circle>
                    )}
                  </g>
                );
              })}

              {/* ACTIVE P2P FLOWS: Peer -> Peer curved outward arcs (real live traffic only) */}
              {activeP2PLinks.map((link) => {
                const fromR = nodeRadiusByPeerId.get(link.fromPeerId) ?? 10;
                const toR = nodeRadiusByPeerId.get(link.toPeerId) ?? 10;
                const startTrim = trimEndpointToward(
                  link.fromX,
                  link.fromY,
                  link.ctrlX,
                  link.ctrlY,
                  fromR + 3,
                  0
                );
                const endTrim = trimEndpointToward(
                  link.ctrlX,
                  link.ctrlY,
                  link.toX,
                  link.toY,
                  0,
                  toR + 5
                );
                const d = `M ${startTrim.x1.toFixed(1)} ${startTrim.y1.toFixed(1)} Q ${link.ctrlX.toFixed(1)} ${link.ctrlY.toFixed(1)} ${endTrim.x2.toFixed(1)} ${endTrim.y2.toFixed(1)}`;
                const opacity = Math.max(0.35, 1 - link.ageRatio * 0.6);

                return (
                  <g key={`p2p-${link.fromPeerId}-${link.toPeerId}`} opacity={opacity}>
                    <path
                      d={d}
                      fill="none"
                      stroke={palette.p2pStroke}
                      strokeWidth="2.6"
                      className={showActiveMotion ? 'cm-flow-line' : ''}
                      markerEnd={`url(#orb-arrow-p2p-${markerSuffix})`}
                    />
                    {showActiveMotion && (
                      <circle r="4.4" fill={palette.p2pStroke}>
                        <animateMotion path={d} dur="0.95s" repeatCount="indefinite" />
                      </circle>
                    )}
                  </g>
                );
              })}

              {/* CENTRAL HUB NODE */}
              <g transform={`translate(${layout.cx}, ${layout.cy})`}>
                {(isTransferring || layout.nodes.length === 0) && showActiveMotion && (
                  <circle
                    r={layout.hubRadius + 10}
                    fill="none"
                    stroke={palette.hubStroke}
                    strokeWidth="2"
                    className="cm-hub-ring"
                  />
                )}
                <circle
                  r={layout.hubRadius}
                  fill={palette.hubFill}
                  stroke={palette.hubStroke}
                  strokeWidth="2.5"
                />
                <text
                  y="-1"
                  textAnchor="middle"
                  fill={palette.hubText}
                  fontSize="10.5"
                  fontWeight="800"
                >
                  HUB
                </text>
                <text
                  y="11"
                  textAnchor="middle"
                  fill={palette.hubSub}
                  fontSize="8.5"
                  fontWeight="700"
                  fontFamily="var(--font-mono)"
                >
                  {hostSleeping ? 'RECON…' : 'HÔTE'}
                </text>
              </g>

              {/* ORBITING PEER NODES */}
              {layout.nodes.map((node) => {
                const { peer, x, y, radius, labelX, labelY, label } = node;
                const isSleeping = peer.connectionState === 'sleeping';
                const isTeacher = peer.role === 'teacher';
                const isSeeding = !isSleeping && peer.seedingChunksCount > 0;
                const isSelf = Boolean(currentPeerId && peer.peerId === currentPeerId);

                const fill = isSleeping
                  ? palette.sleepFill
                  : isTeacher
                    ? palette.teacherFill
                    : isSeeding
                      ? palette.seedFill
                      : palette.studentFill;

                const stroke = isSelf
                  ? palette.selfRing
                  : isSleeping
                    ? palette.sleepStroke
                    : isTeacher
                      ? palette.teacherStroke
                      : isSeeding
                        ? palette.seedStroke
                        : palette.studentStroke;

                const initials = isTeacher
                  ? 'P'
                  : (peer.displayName.trim()[0] || '?').toUpperCase();

                return (
                  <g
                    key={peer.peerId}
                    data-peer-id={peer.peerId}
                    data-peer-state={isSleeping ? 'sleeping' : 'active'}
                    style={{ transition: 'opacity 250ms ease' }}
                    opacity={isSleeping ? 0.65 : 1}
                  >
                    <title>
                      {`${peer.displayName} · ${getOSLabel(peer.os)} · ${
                        isSleeping
                          ? 'En veille (reconnexion automatique)'
                          : isTeacher
                            ? 'Professeur distant'
                            : isSeeding
                              ? `Relais P2P (${peer.seedingChunksCount} fragment(s))`
                              : 'Connecté'
                      }`}
                    </title>
                    <circle
                      cx={x}
                      cy={y}
                      r={radius}
                      fill={fill}
                      stroke={stroke}
                      strokeWidth={isSelf ? 2.8 : 2}
                      strokeDasharray={isSleeping ? '3 3' : undefined}
                    />
                    <text
                      x={x}
                      y={y + 3.5}
                      textAnchor="middle"
                      fill={isSleeping ? palette.labelSleep : palette.label}
                      fontSize="9"
                      fontWeight="700"
                    >
                      {initials}
                    </text>
                    {/* Live status dot */}
                    <circle
                      cx={x + radius * 0.72}
                      cy={y - radius * 0.72}
                      r="3.2"
                      fill={isSleeping ? palette.dotSleep : palette.dotOnline}
                      stroke={palette.canvasBg}
                      strokeWidth="1.2"
                    />
                    <text
                      x={labelX}
                      y={labelY}
                      textAnchor="middle"
                      fill={isSleeping ? palette.labelSleep : palette.label}
                      fontSize="10.5"
                      fontWeight={isSelf ? '700' : '600'}
                    >
                      {isSelf ? `${label} (vous)` : label}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          {/* Clear Directional Legend */}
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-4">
              <span className="inline-flex items-center gap-1.5 font-medium text-blue-700 dark:text-[#60A5FA]">
                <span className="w-2.5 h-2.5 rounded-full bg-blue-500 inline-block" />
                Hôte → Appareils (HTTP local)
              </span>
              <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-[#34D399]">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block" />
                Pair → Pair (Entraide P2P)
              </span>
              <span className="inline-flex items-center gap-1.5 font-medium text-amber-700 dark:text-[#FBBF24]">
                <span className="w-2.5 h-2.5 rounded-full border border-dashed border-amber-500 bg-amber-500/20 inline-block" />
                Prof. / En veille
              </span>
            </div>
            <span data-testid="topology-flow-caption" className="text-slate-600 dark:text-[#9CB0D4]">
              {isTransferring
                ? 'Transferts en direct affichés avec leur sens réel'
                : 'Aucune donnée en transit pour le moment — les flèches s’animent dès qu’un transfert démarre'}
            </span>
          </div>
        </div>
      )}

      {/* Connected Peers Data Table */}
      {showDevicesTable && (
        <div className="rounded-2xl border cm-card-emerald overflow-hidden">
          <div className="px-5 py-4 border-b border-emerald-200/70 dark:border-[#154536]">
            <h3 className="text-base font-bold text-slate-950 dark:text-white">
              Appareils actifs dans la salle
            </h3>
          </div>
          {telemetry.peers.length === 0 ? (
            <div className="p-6 sm:p-8 text-center text-sm text-slate-500 dark:text-[#96b8ab]">
              Aucun appareil connecté pour le moment.
            </div>
          ) : (
            <>
              <ul className="md:hidden divide-y divide-emerald-200/70 dark:divide-[#154536]">
                {telemetry.peers.map((peer) => (
                  <li key={peer.peerId} className="p-4 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-sm text-slate-950 dark:text-white truncate">
                        {peer.displayName}
                      </span>
                      <span className="font-semibold shrink-0">
                        {peer.connectionState === 'sleeping' ? (
                          <span className="text-amber-700 dark:text-amber-400">En veille</span>
                        ) : peer.webrtcCapable ? (
                          <span className="text-emerald-700 dark:text-emerald-400">P2P actif</span>
                        ) : (
                          <span className="text-amber-700 dark:text-amber-400">Fallback HTTP</span>
                        )}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-600 dark:text-slate-400">
                      <span>
                        {peer.role === 'host'
                          ? 'Hôte'
                          : peer.role === 'teacher'
                            ? 'Professeur'
                            : 'Étudiant'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{getOSLabel(peer.os)}</span>
                    </div>
                    <div className="flex items-center justify-between font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      <span>Hôte : {formatBytes(peer.bytesFromHost)}</span>
                      <span className="text-emerald-700 dark:text-emerald-400">
                        Pairs : {formatBytes(peer.bytesFromPeers)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>

              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-emerald-200/70 dark:border-[#154536] bg-emerald-50/50 dark:bg-[#06241b] text-xs font-semibold text-slate-600 dark:text-[#96b8ab]">
                      <th className="px-5 py-3">Participant</th>
                      <th className="px-5 py-3">Rôle</th>
                      <th className="px-5 py-3">Système</th>
                      <th className="px-5 py-3">Mode</th>
                      <th className="px-5 py-3 text-right">Partage</th>
                      <th className="px-5 py-3 text-right">Via Hôte</th>
                      <th className="px-5 py-3 text-right">Via Pairs</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-emerald-200/70 dark:divide-[#154536]">
                    {telemetry.peers.map((peer) => (
                      <tr
                        key={peer.peerId}
                        className="hover:bg-emerald-50/40 dark:hover:bg-[#093326]/70 transition-colors"
                      >
                        <td className="px-5 py-3 font-medium text-slate-950 dark:text-slate-100">
                          {peer.displayName}
                        </td>
                        <td className="px-5 py-3 text-slate-700 dark:text-slate-300">
                          {peer.role === 'host'
                            ? 'Hôte'
                            : peer.role === 'teacher'
                              ? 'Professeur'
                              : 'Étudiant'}
                        </td>
                        <td className="px-5 py-3 text-slate-600 dark:text-slate-400">
                          {getOSLabel(peer.os)}
                        </td>
                        <td className="px-5 py-3 text-xs font-medium">
                          {peer.connectionState === 'sleeping' ? (
                            <span className="text-amber-700 dark:text-amber-400">En veille</span>
                          ) : peer.webrtcCapable ? (
                            <span className="text-emerald-700 dark:text-emerald-400">
                              P2P actif
                            </span>
                          ) : (
                            <span className="text-amber-700 dark:text-amber-400">HTTP</span>
                          )}
                        </td>
                        <td className="px-5 py-3 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                          {peer.seedingChunksCount}
                        </td>
                        <td className="px-5 py-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {formatBytes(peer.bytesFromHost)}
                        </td>
                        <td className="px-5 py-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                          {formatBytes(peer.bytesFromPeers)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
