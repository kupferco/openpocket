import { useState, type MouseEvent } from 'react';
import type { StepPart } from './tasks';

export function copyText(text: string, done: () => void) {
  void navigator.clipboard.writeText(text).then(done);
}

const CopyIcon = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" />
  </svg>
);

// Block of code: scrolls sideways, small icon button top-right.
function CodeBlock({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  const copy = (e: MouseEvent) => {
    e.stopPropagation();
    copyText(command, () => { setCopied(true); setTimeout(() => setCopied(false), 1500); });
  };
  return (
    <div className="codeblock">
      <button type="button" className="iconbtn" onClick={copy} aria-label="Copy" title="Copy">{copied ? <span className="copied-tick">✓</span> : <CopyIcon />}</button>
      <pre><code>{command}</code></pre>
      <span className="sr-only" role="status">{copied ? 'Copied' : ''}</span>
    </div>
  );
}

// Inline code: a compact chip, tap to copy, brief toast.
function CodeChip({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="chip-code"
      title="Tap to copy"
      onClick={(e) => { e.stopPropagation(); copyText(text, () => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); }}
    >
      {text}
      {copied && <span className="toast" role="status">Copied</span>}
    </button>
  );
}

const isBlock = (text: string) => text.length > 40 || /\s/.test(text.trim());


// The steps only the person can do, always visible: short numbered items, each
// with its commands copyable underneath. Never hidden behind a fold.
export function ManualSteps({ steps }: { steps: StepPart[][] }) {
  const [done, setDone] = useState<Record<number, boolean>>({});
  const left = steps.length - Object.values(done).filter(Boolean).length;
  return (
    <div className="steps-box" onClick={(e) => e.stopPropagation()}>
      <p className="steps-head">Your steps ({steps.length}){left < steps.length ? ` · ${left} left` : ''}</p>
      <ol className="steps">
        {steps.map((parts, i) => {
          const text = parts.filter((x) => !x.command).map((x) => x.text).join(' ').replace(/\s+/g, ' ').trim();
          const cmds = parts.filter((x) => x.command).map((x) => x.text);
          const title = text || cmds[0] || `Step ${i + 1}`;
          const body = text ? cmds : cmds.slice(1);
          return (
            <li key={i} className={done[i] ? 'step-done' : ''}>
              <input type="checkbox" checked={!!done[i]} onChange={() => setDone({ ...done, [i]: !done[i] })} aria-label={`Step ${i + 1} done`} />
              <div className="stepbody">
                <span className="steptitle"><span className="stepnum">{i + 1}.</span> {title}</span>
                {body.map((c, j) => (isBlock(c) ? <CodeBlock key={j} command={c} /> : <CodeChip key={j} text={c} />))}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
