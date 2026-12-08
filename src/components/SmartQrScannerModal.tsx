import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  AlertTriangle,
  ArrowRight,
  Camera,
  Check,
  Copy,
  Link2,
  Loader2,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Wifi,
  X,
} from 'lucide-react';
import { connectAndroidWifi } from '../utils/localOnlyHotspot.ts';
import {
  parseSmartJoinPayload,
  probeHubReachability,
  type HubProbeResult,
  type SmartJoinPayload,
} from '../utils/smartJoin.ts';

interface SmartQrScannerModalProps {
  open: boolean;
  isNativeApp: boolean;
  onClose: () => void;
  onResolvedHub: (
    payload: Extract<SmartJoinPayload, { kind: 'hub_url' }>,
    probeResult: Exclude<HubProbeResult, 'unreachable'>
  ) => Promise<void> | void;
}

type ConnectionStage =
  | { kind: 'idle' }
  | { kind: 'probing'; targetUrl: string }
  | { kind: 'requesting_wifi'; ssid: string; targetUrl?: string }
  | { kind: 'waiting_hub_after_wifi'; ssid: string; targetUrl: string }
  | { kind: 'manual_wifi_required'; ssid: string; password: string | null; payload: Extract<SmartJoinPayload, { kind: 'hub_url' }> }
  | { kind: 'wifi_joined_scan_hub'; ssid: string }
  | { kind: 'error'; message: string; retryPayload?: Extract<SmartJoinPayload, { kind: 'hub_url' }> };

interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<Array<{ rawValue?: string }>>;
}

export const SmartQrScannerModal: React.FC<SmartQrScannerModalProps> = ({
  open,
  isNativeApp,
  onClose,
  onResolvedHub,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const processingRef = useRef(false);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualInput, setManualInput] = useState('');
  const [stage, setStage] = useState<ConnectionStage>({ kind: 'idle' });
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const stopCamera = useCallback(() => {
    if (scanTimerRef.current !== null) {
      window.clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  const waitForHubAfterWifi = useCallback(
    async (
      payload: Extract<SmartJoinPayload, { kind: 'hub_url' }>
    ): Promise<Exclude<HubProbeResult, 'unreachable'> | null> => {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const res = await probeHubReachability(payload.hubOrigin, 1500);
        if (res !== 'unreachable') return res;
        await new Promise((resolve) => setTimeout(resolve, 900));
      }
      return null;
    },
    []
  );

  const processPayload = useCallback(
    async (rawText: string) => {
      const parsed = parseSmartJoinPayload(rawText);
      if (!parsed) {
        setStage({
          kind: 'error',
          message:
            'QR Code ou lien non reconnu. Scannez un QR Code ClassMesh ou saisissez une adresse comme http://192.168.137.1:3000.',
        });
        return;
      }

      stopCamera();
      processingRef.current = true;

      try {
        if (parsed.kind === 'wifi_only') {
          if (isNativeApp) {
            setStage({ kind: 'requesting_wifi', ssid: parsed.ssid });
            try {
              await connectAndroidWifi(parsed.ssid, parsed.password);
              setStage({ kind: 'wifi_joined_scan_hub', ssid: parsed.ssid });
            } catch (err) {
              setStage({
                kind: 'error',
                message:
                  err instanceof Error
                    ? err.message
                    : `Impossible de rejoindre le Wi-Fi « ${parsed.ssid} ».`,
              });
            }
          } else {
            setStage({
              kind: 'error',
              message: `QR Wi-Fi détecté (« ${parsed.ssid} »${parsed.password ? ` · Clé : ${parsed.password}` : ''}). Rejoignez ce Wi-Fi dans les réglages de votre appareil, puis ouvrez le lien du Hub.`,
            });
          }
          return;
        }

        // Step 1: Test if already on the same network as the Host Hub
        setStage({ kind: 'probing', targetUrl: parsed.hubOrigin });
        const initialProbe = await probeHubReachability(parsed.hubOrigin, 1800);
        if (initialProbe !== 'unreachable') {
          await onResolvedHub(parsed, initialProbe);
          return;
        }

        // Step 2: Not on the same network yet -> use embedded Wi-Fi SSID/password if available
        if (parsed.ssid) {
          if (isNativeApp) {
            setStage({
              kind: 'requesting_wifi',
              ssid: parsed.ssid,
              targetUrl: parsed.hubOrigin,
            });
            try {
              await connectAndroidWifi(parsed.ssid, parsed.password);
            } catch (err) {
              setStage({
                kind: 'error',
                message:
                  err instanceof Error
                    ? err.message
                    : `Autorisation requise pour rejoindre le Wi-Fi « ${parsed.ssid} ».`,
                retryPayload: parsed,
              });
              return;
            }

            setStage({
              kind: 'waiting_hub_after_wifi',
              ssid: parsed.ssid,
              targetUrl: parsed.hubOrigin,
            });
            const afterWifiProbe = await waitForHubAfterWifi(parsed);
            if (afterWifiProbe) {
              await onResolvedHub(parsed, afterWifiProbe);
              return;
            }

            setStage({
              kind: 'error',
              message: `Connecté au Wi-Fi « ${parsed.ssid} », mais ${parsed.hubOrigin} ne répond pas encore. Vérifiez que le pare-feu Windows autorise le port 3000 sur le PC Hôte puis réessayez.`,
              retryPayload: parsed,
            });
            return;
          }

          // Web browser cannot switch Wi-Fi programmatically: display SSID/pass + auto-poll until connected
          setStage({
            kind: 'manual_wifi_required',
            ssid: parsed.ssid,
            password: parsed.password,
            payload: parsed,
          });
          return;
        }

        // Typed plain URL while not on the Host's network
        setStage({
          kind: 'error',
          message: `Impossible de joindre ${parsed.hubOrigin} depuis votre réseau actuel. Connectez-vous d’abord au Wi-Fi éphémère de l’Hôte (ou scannez son QR Code), puis réessayez.`,
          retryPayload: parsed,
        });
      } finally {
        processingRef.current = false;
      }
    },
    [isNativeApp, onResolvedHub, stopCamera, waitForHubAfterWifi]
  );

  const startCamera = useCallback(async () => {
    setCameraError(null);
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia
    ) {
      setCameraError(
        'Caméra indisponible dans ce navigateur. Collez ou saisissez directement le lien du Hub ci-dessous.'
      );
      return;
    }

    stopCamera();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      streamRef.current = stream;

      const video = videoRef.current;
      if (!video) {
        stopCamera();
        return;
      }
      video.srcObject = stream;
      await video.play();
      setCameraActive(true);

      const BarcodeDetectorCtor = (
        window as unknown as {
          BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike;
        }
      ).BarcodeDetector;
      const nativeDetector = BarcodeDetectorCtor
        ? new BarcodeDetectorCtor({ formats: ['qr_code'] })
        : null;

      scanTimerRef.current = window.setInterval(() => {
        if (processingRef.current) return;
        const vid = videoRef.current;
        if (!vid || vid.readyState < 2 || vid.videoWidth === 0 || vid.videoHeight === 0) return;

        if (nativeDetector) {
          void nativeDetector
            .detect(vid)
            .then((codes) => {
              const raw = codes.find((c) => typeof c.rawValue === 'string' && c.rawValue.trim())?.rawValue;
              if (raw && !processingRef.current) {
                void processPayload(raw);
              }
            })
            .catch(() => {
              // Fallback to jsQR on next frame if BarcodeDetector errors
            });
          return;
        }

        const canvas = canvasRef.current;
        if (!canvas) return;
        const targetW = Math.min(vid.videoWidth, 640);
        const scale = targetW / vid.videoWidth;
        const targetH = Math.max(1, Math.round(vid.videoHeight * scale));
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(vid, 0, 0, targetW, targetH);
        const imageData = ctx.getImageData(0, 0, targetW, targetH);
        const decoded = jsQR(imageData.data, targetW, targetH, {
          inversionAttempts: 'dontInvert',
        });
        if (decoded?.data && !processingRef.current) {
          void processPayload(decoded.data);
        }
      }, 220);
    } catch {
      setCameraError(
        'Accès caméra refusé ou indisponible. Autorisez la caméra ou collez le lien du Hub ci-dessous.'
      );
      setCameraActive(false);
    }
  }, [processPayload, stopCamera]);

  // Auto-poll when waiting for a web browser user to manually switch to the Host Wi-Fi
  useEffect(() => {
    if (!open || stage.kind !== 'manual_wifi_required') return;
    let cancelled = false;
    const poll = async () => {
      const res = await probeHubReachability(stage.payload.hubOrigin, 1500);
      if (!cancelled && res !== 'unreachable') {
        await onResolvedHub(stage.payload, res);
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, stage, onResolvedHub]);

  useEffect(() => {
    if (!open) {
      stopCamera();
      setStage({ kind: 'idle' });
      setCameraError(null);
      return;
    }
    return () => {
      stopCamera();
    };
  }, [open, stopCamera]);

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // ignore clipboard restrictions
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="smart-scanner-title"
      data-testid="smart-qr-scanner-modal"
    >
      <div className="relative w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-5 py-3.5 sm:py-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="rounded-lg bg-blue-50 dark:bg-blue-950/60 p-2 text-blue-600 dark:text-blue-400 shrink-0">
              <QrCode className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2
                id="smart-scanner-title"
                className="text-sm sm:text-base font-bold text-slate-950 dark:text-white"
              >
                Scanner le QR Code ou ouvrir un lien Hub
              </h2>
              <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400">
                Déjà sur le Wi-Fi → ouverture directe · Hors réseau → connexion Wi-Fi guidée
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            aria-label="Fermer le scanner QR"
            className="rounded-lg border border-slate-200 dark:border-slate-700 p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-4 sm:p-5 space-y-5 max-h-[82vh] overflow-y-auto">
          {/* Status / Smart Auto-Join Feedback */}
          {stage.kind === 'probing' && (
            <div className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50 dark:bg-blue-950/40 p-4 flex items-center gap-3 text-sm text-blue-900 dark:text-blue-200">
              <Loader2 className="w-5 h-5 animate-spin shrink-0" aria-hidden="true" />
              <div>
                <div className="font-semibold">Vérification du réseau local…</div>
                <div className="text-xs font-mono opacity-80">{stage.targetUrl}</div>
              </div>
            </div>
          )}

          {stage.kind === 'requesting_wifi' && (
            <div className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 p-4 flex items-start gap-3 text-sm text-emerald-950 dark:text-emerald-200">
              <Wifi className="w-5 h-5 shrink-0 mt-0.5 animate-pulse" aria-hidden="true" />
              <div className="space-y-1">
                <div className="font-bold">Autorisation de connexion au Wi-Fi « {stage.ssid} »</div>
                <p className="text-xs leading-relaxed">
                  Validez la demande système Android qui s’affiche à l’écran. Les fichiers du Hub s’ouvriront automatiquement juste après.
                </p>
              </div>
            </div>
          )}

          {stage.kind === 'waiting_hub_after_wifi' && (
            <div className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 p-4 flex items-center gap-3 text-sm text-emerald-950 dark:text-emerald-200">
              <Loader2 className="w-5 h-5 animate-spin shrink-0" aria-hidden="true" />
              <div>
                <div className="font-bold">Connecté au Wi-Fi « {stage.ssid} » !</div>
                <div className="text-xs">
                  Ouverture automatique du lien <span className="font-mono">{stage.targetUrl}</span>…
                </div>
              </div>
            </div>
          )}

          {stage.kind === 'manual_wifi_required' && (
            <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-4 space-y-3 text-xs text-amber-950 dark:text-amber-200">
              <div className="flex items-start gap-2.5">
                <Wifi className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <div className="text-sm font-bold">
                    Rejoignez d’abord le Wi-Fi de l’Hôte
                  </div>
                  <p className="mt-0.5 leading-relaxed">
                    Vous n’êtes pas encore sur le réseau de l’Hôte. Connectez cet appareil au Wi-Fi ci-dessous : la page des fichiers s’ouvrira automatiquement dès que la connexion sera établie.
                  </p>
                </div>
              </div>

              <div className="rounded-lg border border-amber-200 dark:border-amber-900 bg-white dark:bg-slate-950 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 break-all">
                    <span className="text-[11px] text-slate-500">Réseau Wi-Fi :</span>{' '}
                    <strong className="font-mono text-slate-950 dark:text-white">{stage.ssid}</strong>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopy('ssid', stage.ssid)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200 shrink-0 cursor-pointer"
                  >
                    {copiedKey === 'ssid' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                    {copiedKey === 'ssid' ? 'Copié' : 'Copier'}
                  </button>
                </div>

                {stage.password && (
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 break-all">
                      <span className="text-[11px] text-slate-500">Mot de passe :</span>{' '}
                      <strong className="font-mono text-slate-950 dark:text-white">{stage.password}</strong>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopy('pass', stage.password || '')}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200 shrink-0 cursor-pointer"
                    >
                      {copiedKey === 'pass' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                      {copiedKey === 'pass' ? 'Copié' : 'Copier'}
                    </button>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                  Détection automatique en cours…
                </span>
                <button
                  type="button"
                  onClick={() => void processPayload(stage.payload.joinUrl)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white cursor-pointer w-full sm:w-auto"
                >
                  Je suis connecté
                  <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          {stage.kind === 'wifi_joined_scan_hub' && (
            <div className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 p-4 space-y-2 text-xs text-emerald-950 dark:text-emerald-200">
              <div className="flex items-center gap-2 font-bold text-sm">
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                <span>Connecté au Wi-Fi « {stage.ssid} » !</span>
              </div>
              <p>
                Scannez maintenant le QR Code du Hub ou saisissez son adresse IP ci-dessous pour ouvrir les fichiers.
              </p>
            </div>
          )}

          {stage.kind === 'error' && (
            <div
              role="alert"
              className="rounded-xl border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 p-3.5 space-y-2 text-xs text-red-900 dark:text-red-200"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span className="leading-relaxed">{stage.message}</span>
              </div>
              {stage.retryPayload && (
                <button
                  type="button"
                  onClick={() => void processPayload(stage.retryPayload!.joinUrl)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 hover:bg-red-700 px-3 py-1.5 text-xs font-semibold text-white cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  Réessayer la connexion
                </button>
              )}
            </div>
          )}

          {/* Camera Preview Area */}
          <div className="space-y-2.5">
            <div className="relative overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-950 aspect-[16/10] flex items-center justify-center">
              <video
                ref={videoRef}
                playsInline
                muted
                className={`w-full h-full object-cover ${cameraActive ? 'block' : 'hidden'}`}
              />
              <canvas ref={canvasRef} className="hidden" />

              {cameraActive ? (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="w-44 h-44 rounded-2xl border-2 border-emerald-400/90 shadow-[0_0_0_9999px_rgba(2,6,23,0.45)]" />
                </div>
              ) : (
                <div className="p-6 text-center space-y-3">
                  <Camera className="w-8 h-8 text-slate-400 mx-auto" aria-hidden="true" />
                  <p className="text-xs text-slate-300 max-w-xs mx-auto">
                    Visez le QR Code intelligent affiché sur l’appareil Hôte.
                  </p>
                  <button
                    type="button"
                    onClick={() => void startCamera()}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs font-semibold text-white transition-colors cursor-pointer"
                  >
                    <Camera className="w-4 h-4" aria-hidden="true" />
                    Activer la caméra
                  </button>
                </div>
              )}
            </div>

            {cameraActive && (
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>Analyse QR en direct…</span>
                <button
                  type="button"
                  onClick={stopCamera}
                  className="font-semibold text-slate-700 dark:text-slate-300 hover:underline cursor-pointer"
                >
                  Couper la caméra
                </button>
              </div>
            )}

            {cameraError && (
              <p className="text-xs text-amber-700 dark:text-amber-300">{cameraError}</p>
            )}
          </div>

          {/* Direct Link / Manual Paste Fallback */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!manualInput.trim()) return;
              void processPayload(manualInput);
            }}
            className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5"
          >
            <label
              htmlFor="smart-join-url-input"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Ou saisir / coller directement le lien généré par l’Hôte
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1">
                <Link2
                  className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  id="smart-join-url-input"
                  type="text"
                  value={manualInput}
                  onChange={(e) => setManualInput(e.target.value)}
                  placeholder="Ex. http://192.168.137.1:3000"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-9 pr-3 py-2.5 text-sm font-mono text-slate-950 dark:text-white placeholder:font-sans placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
              </div>
              <button
                type="submit"
                disabled={!manualInput.trim()}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-950 dark:bg-white hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50 px-4 py-2.5 text-xs font-semibold text-white dark:text-slate-950 transition-colors whitespace-nowrap cursor-pointer min-h-[42px]"
              >
                Ouvrir le lien
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
