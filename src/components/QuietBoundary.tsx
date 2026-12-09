import { Component, type ReactNode } from "react";

/**
 * Keeps a decorative part of the page from taking the whole page down: if
 * anything inside throws while rendering, it is replaced by `fallback`
 * (nothing by default) and the rest of the page carries on.
 */
export class QuietBoundary extends Component<
  { children: ReactNode; fallback?: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error(
      "A background part of the page failed and was hidden.",
      error,
    );
  }
  render() {
    return this.state.failed
      ? (this.props.fallback ?? null)
      : this.props.children;
  }
}
