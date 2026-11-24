import React, { useEffect, useRef } from 'react';
import type { SwarmTelemetry } from '../types/mesh.ts';
import { formatBytes } from '../utils/formatters.ts';
import { getOSLabel } from '../utils/osDetect.ts';

interface SwarmVisualizerProps {
  telemetry: SwarmTelemetry;
  isDark: boolean;
}

export const SwarmVisualizer: React.FC<SwarmVisualizerProps> = ({ telemetry, isDark }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || 640;
    const height = canvas.clientHeight || 280;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Clear surface
    ctx.fillStyle = isDark ? '#020617' : '#F8FAFC';
    ctx.fillRect(0, 0, width, height);

    // Subtle radial guide rings
    const cx = width / 2;
    const cy = height / 2;
    const outerRadius = Math.min(width, height) * 0.36;

    ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.14)' : 'rgba(15, 23, 42, 0.08)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(cx, cy, outerRadius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    const nonHostPeers = telemetry.peers.filter((p) => p.role !== 'host');
    const positions = new Map<string, { x: number; y: number }>();

    // Compute peer positions evenly around the Hub
    nonHostPeers.forEach((peer, index) => {
      const angle = (index / Math.max(1, nonHostPeers.length)) * Math.PI * 2 - Math.PI / 2;
      positions.set(peer.peerId, {
        x: cx + Math.cos(angle) * outerRadius,
        y: cy + Math.sin(angle) * outerRadius,
      });
    });

    // Draw Hub -> Peer links (HTTP Seed)
    for (const peer of nonHostPeers) {
      const pos = positions.get(peer.peerId);
      if (!pos) continue;
      ctx.strokeStyle = isDark ? 'rgba(59, 130, 246, 0.28)' : 'rgba(37, 99, 235, 0.24)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(pos.x, pos.y);
      ctx.stroke();
    }

    // Draw active WebRTC P2P Mesh links between students
    for (const link of telemetry.activeLinks) {
      const from = positions.get(link.fromPeerId);
      const to = positions.get(link.toPeerId);
      if (!from || !to) continue;
      ctx.strokeStyle = '#10B981';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
    }

    // Draw Central Hub Seeder node
    ctx.fillStyle = '#2563EB';
    ctx.beginPath();
    ctx.arc(cx, cy, 22, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 11px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('HUB', cx, cy);

    // Draw Peer nodes
    for (const peer of nonHostPeers) {
      const pos = positions.get(peer.peerId);
      if (!pos) continue;

      const isSeeding = peer.seedingChunksCount > 0;
      const fill =
        peer.role === 'teacher'
          ? '#D97706'
          : isSeeding
            ? '#059669'
            : isDark
              ? '#475569'
              : '#64748B';

      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, isSeeding ? 12 : 9, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = isDark ? '#E2E8F0' : '#0F172A';
      ctx.font = '600 11px "DM Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(peer.displayName.slice(0, 14), pos.x, pos.y + 22);
    }

    if (nonHostPeers.length === 0) {
      ctx.fillStyle = isDark ? '#94A3B8' : '#64748B';
      ctx.font = '500 13px "DM Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        'En attente de connexion des professeurs et étudiants via le QR Code ou les PINs',
        cx,
        height - 26
      );
    }
  }, [telemetry, isDark]);

  const totalTransferred = telemetry.bytesServedByHost + telemetry.bytesSharedByPeers;

  return (
    <div className="space-y-6">
      {/* KPI Bandwidth Savings Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Appareils connectés
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-950 dark:text-white">
            {telemetry.totalPeers}
          </div>
          <div className="mt-1 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
            {telemetry.studentCount} étud. · {telemetry.teacherCount} prof.
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Servi par l’Hôte (HTTP)
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-blue-700 dark:text-blue-400">
            {formatBytes(telemetry.bytesServedByHost)}
          </div>
          <div className="mt-1 text-xs text-slate-600 dark:text-slate-400">
            Seeder initial + fallback
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Échangé en P2P (WebRTC)
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
            {formatBytes(telemetry.bytesSharedByPeers)}
          </div>
          <div className="mt-1 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
            {telemetry.activeP2PLinks} lien(s) P2P actif(s)
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Bande passante Wi-Fi économisée
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
            {telemetry.bandwidthSavedPercent} %
          </div>
          <div className="mt-1 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
            Sur {formatBytes(totalTransferred)} transférés
          </div>
        </div>
      </div>

      {/* Real-time Swarm Topology Canvas + Legend */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h3 className="text-base font-bold text-slate-950 dark:text-white">
              Topologie de l’essaim en temps réel (Swarm)
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Visualisation des liens HTTP (Hôte → Classe) et des échanges directs WebRTC DataChannel (Pair ↔ Pair).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-blue-600" />
              Hub Seeder
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-600" />
              Étudiant Seeder P2P
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-amber-600" />
              Professeur
            </span>
          </div>
        </div>

        <canvas
          ref={canvasRef}
          data-testid="swarm-canvas"
          aria-label="Graphique réseau de l'essaim P2P"
          className="block w-full h-72"
        />
      </div>

      {/* Connected Peers Data Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h3 className="text-base font-bold text-slate-950 dark:text-white">
            Appareils actifs dans la salle
          </h3>
        </div>
        {telemetry.peers.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            Aucun appareil connecté pour le moment.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs font-semibold text-slate-600 dark:text-slate-400">
                  <th className="px-5 py-3">Participant</th>
                  <th className="px-5 py-3">Rôle</th>
                  <th className="px-5 py-3">Système</th>
                  <th className="px-5 py-3">WebRTC</th>
                  <th className="px-5 py-3 text-right">Chunks en partage</th>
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
                        ? 'Hôte Réseau'
                        : peer.role === 'teacher'
                          ? 'Professeur'
                          : 'Étudiant'}
                    </td>
                    <td className="px-5 py-3 text-slate-600 dark:text-slate-400">
                      {getOSLabel(peer.os)}
                    </td>
                    <td className="px-5 py-3 text-xs font-medium">
                      {peer.webrtcCapable ? (
                        <span className="text-emerald-700 dark:text-emerald-400">P2P actif</span>
                      ) : (
                        <span className="text-amber-700 dark:text-amber-400">Fallback HTTP</span>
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
        )}
      </div>
    </div>
  );
};
