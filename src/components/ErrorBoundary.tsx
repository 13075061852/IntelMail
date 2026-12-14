import { Component, type ReactNode } from "react";
export class ErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? (
      <div className="empty" role="alert">
        <h2>页面暂时无法显示</h2>
        <button className="button primary" onClick={() => location.reload()}>
          重新打开工作区
        </button>
      </div>
    ) : (
      this.props.children
    );
  }
}
