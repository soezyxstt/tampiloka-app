import { Component, type ErrorInfo, type ReactNode } from "react";

interface ErrorBoundaryProps {
  children: ReactNode;
  fallbackTitle?: string;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  isChunkError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, isChunkError: false };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message = error instanceof Error ? error.message : String(error ?? "");
    const isChunkError = /Failed to fetch dynamically imported module|Importing a module script failed|Loading chunk/i.test(message);
    return { hasError: true, isChunkError };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("UI ErrorBoundary caught an error:", error, info.componentStack);
  }

  private handleReset = () => {
    if (this.state.isChunkError && typeof window !== "undefined") {
      window.location.reload();
      return;
    }
    this.setState({ hasError: false, isChunkError: false });
    this.props.onReset?.();
  };

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <p className="font-semibold">{this.props.fallbackTitle ?? "Terjadi kesalahan pada tampilan."}</p>
          <p className="mt-1 text-xs text-red-700">Coba muat ulang bagian ini atau buka kembali aplikasi.</p>
          <button
            type="button"
            onClick={this.handleReset}
            className="mt-3 min-h-9 rounded-lg border border-red-300 bg-white px-3 text-xs font-semibold text-red-800 hover:bg-red-50"
          >
            Coba lagi
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
