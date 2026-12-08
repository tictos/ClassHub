import React, { useEffect, useRef, useState } from 'react';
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

function evalQuadBezier(p0: number, p1: number, p2: number, t: number): number {
  const inv = 1 - t;
  return inv * inv * p0 + 2 * inv * t * p1 + t * t * p2;
}

export const SwarmVisualizer: React.FC<SwarmVisualizerProps> = ({
  telemetry,
  isDark,
  showKpiStrip = true,
  showDevicesTable = true,
  showTopologyCanvas = true,
  compact = false,
  title = 'Topologie du réseau en direct',
  currentPeerId,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const telemetryRef = useRef<SwarmTelemetry>(telemetry);
  const isDarkRef = useRef<boolean>(isDark);
  const currentPeerIdRef = useRef<string | undefined>(currentPeerId);

  telemetryRef.current = telemetry;
  isDarkRef.current = isDark;
  currentPeerIdRef.current = currentPeerId;

  const [canvasSize, setCanvasSize] = useState<{ width: number; height: number }>({
    width: 680,
    height: compact ? 276 : 324,
  });

  // Track real container dimensions cleanly across tab switches and desktop window resizes
  useEffect(() => {
    if (!showTopologyCanvas) return;
    const container = containerRef.current;
    if (!container) return;

    const syncSize = () => {
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const nextWidth = Math.max(320, Math.round(rect.width));
      const nextHeight = compact ? 276 : nextWidth < 680 ? 290 : 324;
      setCanvasSize((prev) =>
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { width: nextWidth, height: nextHeight }
      );
    };

    syncSize();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => syncSize());
      observer.observe(container);
      return () => observer.disconnect();
    }

    window.addEventListener('resize', syncSize);
    return () => window.removeEventListener('resize', syncSize);
  }, [showTopologyCanvas, compact]);

  const hasLiveLinks = telemetry.activeLinks.length > 0;
  const peersCountSignature = telemetry.peers
    .map((p) => `${p.peerId}:${p.connectionState ?? 'active'}:${p.seedingChunksCount > 0 ? 1 : 0}`)
    .join('|');
  const linksSignature = telemetry.activeLinks
    .map((l) => `${l.fromPeerId}->${l.toPeerId}:${l.transport ?? 'p2p'}:${l.updatedAt}`)
    .join('|');

  // Continuous glitch-free canvas renderer: runs rAF strictly when live transfers are active
  useEffect(() => {
    if (!showTopologyCanvas) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { width, height } = canvasSize;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const drawFrame = (nowMs: number, clockMs: number) => {
      const snap = telemetryRef.current;
      const dark = isDarkRef.current;
      const localId = currentPeerIdRef.current;
      const layout = computeSwarmTopologyLayout(
        snap.peers,
        snap.activeLinks,
        width,
        height,
        clockMs
      );

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Clean subtle backdrop
      ctx.fillStyle = dark ? '#020617' : '#F8FAFC';
      ctx.fillRect(0, 0, width, height);

      // Concentric topology guide rings
      ctx.strokeStyle = dark ? 'rgba(148, 163, 184, 0.14)' : 'rgba(15, 23, 42, 0.08)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 5]);
      for (const radius of layout.ringRadii) {
        ctx.beginPath();
        ctx.arc(layout.cx, layout.cy, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Identify active senders / receivers for realistic node halos
      const activeHttpReceivers = new Set<string>();
      const activeP2PParticipants = new Set<string>();
      let hasActiveHttpFromHub = false;
      for (const link of layout.links) {
        if (link.transport === 'http') {
          hasActiveHttpFromHub = true;
          activeHttpReceivers.add(link.toPeerId);
        } else {
          activeP2PParticipants.add(link.fromPeerId);
          activeP2PParticipants.add(link.toPeerId);
        }
      }

      // 1. Calm static spokes from HUB -> every connected device
      for (const node of layout.nodes) {
        const isSleeping = node.peer.connectionState === 'sleeping';
        ctx.strokeStyle = isSleeping
          ? dark
            ? 'rgba(245, 158, 11, 0.28)'
            : 'rgba(217, 119, 6, 0.24)'
          : dark
            ? 'rgba(59, 130, 246, 0.20)'
            : 'rgba(37, 99, 235, 0.15)';
        ctx.lineWidth = isSleeping ? 1.1 : 1.25;
        if (isSleeping) ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(layout.cx, layout.cy);
        ctx.lineTo(node.x, node.y);
        ctx.stroke();
        if (isSleeping) ctx.setLineDash([]);
      }

      // Monotonic animation phases (smooth across React state updates, zero reset jumps)
      const httpPhase = reducedMotion ? 0.55 : (nowMs % 1050) / 1050;
      const p2pPhase = reducedMotion ? 0.55 : (nowMs % 1200) / 1200;
      const pulsePhase = reducedMotion ? 0.4 : (nowMs % 1600) / 1600;

      // 2. Active transfers (blue for Hub->Peer HTTP, emerald curved arcs for Peer->Peer WebRTC)
      for (const link of layout.links) {
        const fade = Math.max(0.32, 1 - link.ageRatio * 0.68);
        const isHttp = link.transport === 'http';

        // Soft outer glow under the active line
        ctx.strokeStyle = isHttp
          ? `rgba(59, 130, 246, ${(0.18 * fade).toFixed(2)})`
          : `rgba(16, 185, 129, ${(0.20 * fade).toFixed(2)})`;
        ctx.lineWidth = 6.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(link.fromX, link.fromY);
        if (isHttp) {
          ctx.lineTo(link.toX, link.toY);
        } else {
          ctx.quadraticCurveTo(link.ctrlX, link.ctrlY, link.toX, link.toY);
        }
        ctx.stroke();

        // Crisp core transfer line
        ctx.strokeStyle = isHttp
          ? `rgba(37, 99, 235, ${(0.88 * fade).toFixed(2)})`
          : `rgba(16, 185, 129, ${(0.92 * fade).toFixed(2)})`;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(link.fromX, link.fromY);
        if (isHttp) {
          ctx.lineTo(link.toX, link.toY);
        } else {
          ctx.quadraticCurveTo(link.ctrlX, link.ctrlY, link.toX, link.toY);
        }
        ctx.stroke();

        // 2 staggered smooth data packets flowing from sender -> receiver
        const baseT = isHttp ? httpPhase : p2pPhase;
        for (const offset of [0, 0.5]) {
          const t = (baseT + offset) % 1;
          const px = isHttp
            ? link.fromX + (link.toX - link.fromX) * t
            : evalQuadBezier(link.fromX, link.ctrlX, link.toX, t);
          const py = isHttp
            ? link.fromY + (link.toY - link.fromY) * t
            : evalQuadBezier(link.fromY, link.ctrlY, link.toY, t);

          ctx.fillStyle = isHttp
            ? dark
              ? `rgba(147, 197, 253, ${(0.35 * fade).toFixed(2)})`
              : `rgba(59, 130, 246, ${(0.28 * fade).toFixed(2)})`
            : dark
              ? `rgba(110, 231, 183, ${(0.35 * fade).toFixed(2)})`
              : `rgba(16, 185, 129, ${(0.28 * fade).toFixed(2)})`;
          ctx.beginPath();
          ctx.arc(px, py, 6.2, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = isHttp
            ? dark
              ? '#93C5FD'
              : '#1D4ED8'
            : dark
              ? '#6EE7B7'
              : '#047857';
          ctx.beginPath();
          ctx.arc(px, py, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 3. Central HUB node with live transmission pulse when serving
      if (hasActiveHttpFromHub && !reducedMotion) {
        const rippleR = layout.hubRadius + 5 + pulsePhase * 13;
        const rippleAlpha = Math.max(0, 0.38 * (1 - pulsePhase));
        ctx.strokeStyle = `rgba(59, 130, 246, ${rippleAlpha.toFixed(2)})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(layout.cx, layout.cy, rippleR, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.fillStyle = dark ? 'rgba(37, 99, 235, 0.24)' : 'rgba(37, 99, 235, 0.12)';
      ctx.beginPath();
      ctx.arc(layout.cx, layout.cy, layout.hubRadius + 6, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#2563EB';
      ctx.beginPath();
      ctx.arc(layout.cx, layout.cy, layout.hubRadius, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = dark ? '#020617' : '#FFFFFF';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 11px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('HUB', layout.cx, layout.cy);

      // 4. Connected student & teacher nodes
      ctx.font = '600 11px "DM Sans", system-ui, sans-serif';
      for (const node of layout.nodes) {
        const isSleeping = node.peer.connectionState === 'sleeping';
        const isReceivingHttp = !isSleeping && activeHttpReceivers.has(node.peer.peerId);
        const isTransferringP2P = !isSleeping && activeP2PParticipants.has(node.peer.peerId);
        const isSeeding = !isSleeping && node.peer.seedingChunksCount > 0;
        const isSelf = Boolean(localId && node.peer.peerId === localId);

        const fill = isSleeping
          ? dark
            ? '#334155'
            : '#94A3B8'
          : node.peer.role === 'teacher'
            ? '#D97706'
            : isTransferringP2P || isSeeding
              ? '#059669'
              : isReceivingHttp
                ? '#2563EB'
                : dark
                  ? '#475569'
                  : '#64748B';

        // Active transfer ripple around peer node
        if ((isReceivingHttp || isTransferringP2P) && !reducedMotion) {
          const r = node.radius + 3 + pulsePhase * 10;
          const a = Math.max(0, 0.45 * (1 - pulsePhase));
          ctx.strokeStyle = isTransferringP2P
            ? `rgba(16, 185, 129, ${a.toFixed(2)})`
            : `rgba(59, 130, 246, ${a.toFixed(2)})`;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.arc(node.x, node.y, r, 0, Math.PI * 2);
          ctx.stroke();
        } else if (isSeeding) {
          ctx.fillStyle = dark ? 'rgba(16, 185, 129, 0.22)' : 'rgba(5, 150, 105, 0.14)';
          ctx.beginPath();
          ctx.arc(node.x, node.y, node.radius + 4, 0, Math.PI * 2);
          ctx.fill();
        } else if (isSleeping) {
          ctx.strokeStyle = dark ? 'rgba(251, 191, 36, 0.7)' : 'rgba(217, 119, 6, 0.75)';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.arc(node.x, node.y, node.radius + 3.5, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = isSelf ? '#F59E0B' : dark ? '#020617' : '#FFFFFF';
        ctx.lineWidth = isSelf ? 2.2 : 1.5;
        ctx.stroke();

        const baseLabel = isSelf ? `${node.label} (vous)` : node.label;
        const displayLabel = isSleeping ? `${baseLabel} (veille)` : baseLabel;
        const metrics = ctx.measureText(displayLabel);
        const padX = 6;
        const boxW = metrics.width + padX * 2;
        const boxH = 17;
        const boxX = Math.max(4, Math.min(width - boxW - 4, node.labelX - boxW / 2));
        const boxY = Math.max(4, Math.min(height - boxH - 4, node.labelY - boxH / 2));

        ctx.fillStyle = dark ? 'rgba(15, 23, 42, 0.88)' : 'rgba(255, 255, 255, 0.90)';
        ctx.fillRect(boxX, boxY, boxW, boxH);

        ctx.fillStyle = isSleeping
          ? dark
            ? '#FCD34D'
            : '#B45309'
          : dark
            ? '#E2E8F0'
            : '#0F172A';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(displayLabel, boxX + boxW / 2, boxY + boxH / 2 + 0.5);
      }

      if (layout.nodes.length === 0) {
        ctx.fillStyle = dark ? '#94A3B8' : '#64748B';
        ctx.font = '500 13px "DM Sans", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          'En attente de connexion des participants via le QR Code ou le code PIN',
          layout.cx,
          height - 22
        );
      }
    };

    if (!hasLiveLinks || reducedMotion) {
      drawFrame(performance.now(), Date.now());
      return;
    }

    let rafId = 0;
    const animate = (nowMs: number) => {
      drawFrame(nowMs, Date.now());
      rafId = window.requestAnimationFrame(animate);
    };
    rafId = window.requestAnimationFrame(animate);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [showTopologyCanvas, hasLiveLinks, peersCountSignature, linksSignature, isDark, canvasSize]);

  const totalTransferred = telemetry.bytesServedByHost + telemetry.bytesSharedByPeers;
  const nonHostCount = telemetry.peers.filter((p) => p.role !== 'host').length;
  const activeHttpCount = telemetry.activeLinks.filter(
    (l) => l.transport === 'http' || l.fromPeerId === '__hub__'
  ).length;
  const activeP2PCount = telemetry.activeLinks.length - activeHttpCount;
  const isTransferring = telemetry.activeLinks.length > 0;

  return (
    <div className="space-y-6">
      {/* KPI Bandwidth Savings Strip */}
      {showKpiStrip && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Appareils
            </div>
            <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-950 dark:text-white">
              {telemetry.totalPeers}
            </div>
            <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              {telemetry.studentCount} élève(s) · {telemetry.teacherCount} prof.
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Via Hôte
            </div>
            <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-blue-700 dark:text-blue-400">
              {formatBytes(telemetry.bytesServedByHost)}
            </div>
            <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Source principale
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Partagé entre pairs
            </div>
            <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
              {formatBytes(telemetry.bytesSharedByPeers)}
            </div>
            <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              {telemetry.activeP2PLinks} lien(s) actif(s)
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Wi-Fi économisé
            </div>
            <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
              {telemetry.bandwidthSavedPercent} %
            </div>
            <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              {formatBytes(totalTransferred)} au total
            </div>
          </div>
        </div>
      )}

      {/* Real-time Desktop Swarm Topology Canvas + Legend */}
      {showTopologyCanvas && (
        <div
          data-testid="swarm-topology-card"
          className="hidden md:block rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
        >
          <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-3">
              <h3 className="text-sm sm:text-base font-bold text-slate-950 dark:text-white">
                {title}
              </h3>
              <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {isTransferring ? (
                  <span className="inline-flex items-center gap-1.5 font-semibold text-blue-700 dark:text-blue-400">
                    <span className="h-2 w-2 rounded-full bg-blue-600 animate-pulse" aria-hidden="true" />
                    Transfert en cours
                    {activeHttpCount > 0 ? ` · ${activeHttpCount} Hôte` : ''}
                    {activeP2PCount > 0 ? ` · ${activeP2PCount} P2P` : ''}
                  </span>
                ) : (
                  `En écoute · ${nonHostCount} participant(s)`
                )}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-blue-600" />
                Hub / Flux HTTP
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-emerald-600" />
                Relais / Flux P2P
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-amber-600" />
                Professeur
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full border border-dashed border-amber-500 bg-slate-400" />
                En veille
              </span>
            </div>
          </div>

          <div ref={containerRef} className="w-full overflow-hidden">
            <canvas
              ref={canvasRef}
              data-testid="swarm-canvas"
              data-node-count={nonHostCount}
              data-link-count={telemetry.activeLinks.length}
              data-http-links={activeHttpCount}
              data-p2p-links={activeP2PCount}
              aria-label="Topologie animée des transferts réseau en direct"
              className="block w-full"
              style={{ height: `${canvasSize.height}px` }}
            />
          </div>
        </div>
      )}

      {/* Connected Peers Data Table */}
      {showDevicesTable && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
            <h3 className="text-base font-bold text-slate-950 dark:text-white">
              Appareils actifs dans la salle
            </h3>
          </div>
          {telemetry.peers.length === 0 ? (
            <div className="p-6 sm:p-8 text-center text-sm text-slate-500 dark:text-slate-400">
              Aucun appareil connecté pour le moment.
            </div>
          ) : (
            <>
              <ul className="md:hidden divide-y divide-slate-200 dark:divide-slate-800">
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
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs font-semibold text-slate-600 dark:text-slate-400">
                      <th className="px-5 py-3">Participant</th>
                      <th className="px-5 py-3">Rôle</th>
                      <th className="px-5 py-3">Système</th>
                      <th className="px-5 py-3">Mode</th>
                      <th className="px-5 py-3 text-right">Partage</th>
                      <th className="px-5 py-3 text-right">Via Hôte</th>
                      <th className="px-5 py-3 text-right">Via Pairs</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {telemetry.peers.map((peer) => (
                      <tr
                        key={peer.peerId}
                        className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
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
                            <span className="text-amber-700 dark:text-amber-400">
                              En veille
                            </span>
                          ) : peer.webrtcCapable ? (
                            <span className="text-emerald-700 dark:text-emerald-400">P2P actif</span>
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
