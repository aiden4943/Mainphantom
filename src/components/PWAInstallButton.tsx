import React, { useState } from 'react';
import { Download, WifiOff, X } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className={
          compact
            ? 'flex items-center gap-1.5 rounded-xl bg-[#AB9FF2]/15 text-[#AB9FF2] border border-[#AB9FF2]/30 px-3 py-1.5 text-xs font-semibold hover:bg-[#AB9FF2]/25 transition-colors whitespace-nowrap shrink-0'
            : 'w-full min-h-[44px] flex items-center justify-center gap-2 rounded-xl bg-[#AB9FF2]/15 text-[#AB9FF2] border border-[#AB9FF2]/30 px-4 py-2.5 text-sm font-semibold hover:bg-[#AB9FF2]/25 transition-colors'
        }
      >
        <Download className="w-4 h-4 shrink-0" />
        <span>Install App</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={
            compact
              ? 'flex items-center gap-1.5 rounded-xl bg-[#1C1C26] text-zinc-200 border border-[#2C2C3D] px-3 py-1.5 text-xs font-medium hover:bg-[#23232F] transition-colors whitespace-nowrap shrink-0'
              : 'w-full min-h-[44px] flex items-center justify-center gap-2 rounded-xl bg-[#1C1C26] text-zinc-200 border border-[#2C2C3D] px-4 py-2.5 text-sm font-medium hover:bg-[#23232F] transition-colors'
          }
        >
          <Download className="w-4 h-4 shrink-0" />
          <span>Install on iOS</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-[80] bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-4">
            <div className="w-full max-w-sm rounded-3xl bg-[#14141B] border border-[#23232F] p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-bold text-white">Install PhantomTradex</h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  className="p-2 rounded-full hover:bg-[#1C1C26] text-zinc-400"
                  aria-label="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-sm text-zinc-300 leading-relaxed">
                1. Tap the <strong>Share</strong> icon in the Safari toolbar.<br />
                2. Scroll down and select <strong>Add to Home Screen</strong>.
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full min-h-[44px] rounded-xl bg-[#AB9FF2] text-[#0B0B0F] font-semibold text-sm"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineBanner: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;
  return (
    <div className="bg-amber-500/15 border-b border-amber-500/30 text-amber-200 px-4 py-2 text-xs flex items-center justify-center gap-2">
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>You are offline. Viewing cached data until connection returns.</span>
    </div>
  );
};
