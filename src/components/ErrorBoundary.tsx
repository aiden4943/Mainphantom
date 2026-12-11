import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || 'An unexpected interface error occurred.',
    };
  }

  componentDidCatch(error: Error): void {
    console.error('ErrorBoundary caught:', error);
  }

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-dvh bg-[#0B0B0F] text-[#F4F4F8] flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded-3xl bg-[#14141B] border border-[#23232F] p-6 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-red-500/15 text-red-400 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <h2 className="text-xl font-bold tracking-tight">Something went wrong</h2>
          <p className="text-sm text-zinc-400">
            The screen encountered a temporary issue. Your funds and positions remain safely stored.
          </p>
          <button
            onClick={async () => {
              try {
                if ('serviceWorker' in navigator) {
                  const regs = await navigator.serviceWorker.getRegistrations();
                  await Promise.all(regs.map((r) => r.unregister()));
                }
                if ('caches' in window) {
                  const keys = await caches.keys();
                  await Promise.all(keys.map((k) => caches.delete(k)));
                }
              } catch {
                // ignore cache cleanup failures
              }
              this.setState({ hasError: false, message: '' });
              window.location.reload();
            }}
            className="w-full min-h-[44px] rounded-xl bg-[#AB9FF2] text-[#0B0B0F] font-semibold text-sm flex items-center justify-center gap-2 hover:bg-[#9687EB] transition-colors"
          >
            <RefreshCw className="w-4 h-4" />
            Reload PhantomTradex
          </button>
        </div>
      </div>
    );
  }
}
