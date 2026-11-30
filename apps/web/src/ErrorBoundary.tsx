import { Component, type ReactNode } from 'react';

// Keeps one broken task from taking the whole app down (OP #533). Shows a short message with the error and a Reload button.
export class ErrorBoundary extends Component<{ children: ReactNode; what?: string; compact?: boolean }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error(`Could not show ${this.props.what ?? 'this'}:`, error); }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const detail = String(error.message || error).slice(0, 200);
    return (
      <div className={`errbox${this.props.compact ? ' compact' : ''}`} role="alert" style={{ padding: 16, margin: this.props.compact ? '8px 0' : 24, border: '1px solid var(--line, #8886)', borderRadius: 8 }}>
        <strong>{this.props.what ?? "Couldn't show this task"}</strong>
        <p className="muted small" style={{ margin: '6px 0' }}>{detail}</p>
        <button type="button" className="action" onClick={() => location.reload()}>Reload</button>
      </div>
    );
  }
}
