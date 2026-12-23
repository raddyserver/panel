import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Raddy Panel UI error:', error, info);
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#111318] px-4 text-xs text-[#d8dce6]">
          <div className="w-full max-w-md space-y-3.5 rounded-2xl border border-white/[0.08] bg-[#171a21] p-6 shadow-2xl shadow-black/60">
            <div className="text-sm font-medium text-white">Unexpected UI Error</div>
            <p className="code-font max-h-40 overflow-auto rounded-xl border border-rose-400/20 bg-rose-500/[0.07] p-3 text-[11px] leading-relaxed text-rose-200 break-words">
              {this.state.error.message || 'An unexpected rendering error occurred.'}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex h-9 items-center justify-center rounded-xl bg-indigo-500 px-4 text-xs font-medium text-white transition-colors hover:bg-indigo-400"
              >
                Reload panel
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
