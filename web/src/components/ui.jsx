import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

export function Modal({ title, onClose, children, footer, wide, className = '' }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''} ${className}`} role="dialog" aria-modal="true">
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="btn icon ghost" onClick={onClose} aria-label="Schließen"><X size={18} /></button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function Bar({ value }) {
  const v = Math.max(0, Math.min(100, value || 0));
  const cls = v >= 90 ? 'err' : v >= 75 ? 'warn' : '';
  return <div className={`bar ${cls}`}><div style={{ width: `${v}%` }} /></div>;
}

export function Field({ field, value, onChange }) {
  const { key, label, type = 'text', options, placeholder, hint, required } = field;
  const set = (v) => onChange(key, v);
  if (type === 'checkbox') {
    return (
      <label className="check">
        <input type="checkbox" checked={!!value} onChange={(e) => set(e.target.checked)} /> {label}
      </label>
    );
  }
  // custom editors (e.g. an image picker) bring several controls, so they can't sit inside a <label>
  if (field.component) {
    const Editor = field.component;
    return (
      <div className={`field ${field.full ? 'full' : ''}`}>
        <span>{label}</span>
        <Editor value={value} onChange={set} {...field.props} />
      </div>
    );
  }
  let input;
  if (type === 'textarea') {
    input = <textarea value={value ?? ''} placeholder={placeholder} onChange={(e) => set(e.target.value)} />;
  } else if (type === 'select') {
    input = (
      <select value={value ?? ''} onChange={(e) => set(e.target.value)}>
        {options.map((o) => {
          const [v, l] = Array.isArray(o) ? o : [o, o];
          return <option key={v} value={v}>{l}</option>;
        })}
      </select>
    );
  } else {
    input = (
      <input
        type={type}
        value={value ?? ''}
        placeholder={placeholder}
        required={required}
        list={field.datalist ? `dl-${key}` : undefined}
        step={type === 'number' ? field.step || 'any' : undefined}
        onChange={(e) => set(type === 'number' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value)}
      />
    );
  }
  return (
    <label className={`field ${field.full ? 'full' : ''}`}>
      <span>{label}{required && ' *'}</span>
      {input}
      {field.datalist && (
        <datalist id={`dl-${key}`}>{field.datalist.map((d) => <option key={d} value={d} />)}</datalist>
      )}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

// copy to the clipboard; on plain http navigator.clipboard is missing, so fall back to a hidden textarea
export function copyText(value, message = 'In die Zwischenablage kopiert') {
  const done = () => toast(message);
  const fail = () => toast('Kopieren nicht möglich', true);
  if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(value).then(done, fail); return; }
  const ta = document.createElement('textarea');
  ta.value = value;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { if (!document.execCommand('copy')) throw new Error(); done(); } catch { fail(); }
  ta.remove();
}

let pushToast = () => {};
export function toast(message, error = false) {
  pushToast({ message, error, id: Date.now() });
}

export function ToastHost() {
  const [t, setT] = useState(null);
  const timer = useRef();
  useEffect(() => {
    pushToast = (next) => {
      setT(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setT(null), next.error ? 6000 : 2800);
    };
    return () => { pushToast = () => {}; };
  }, []);
  if (!t) return null;
  return <div className={`toast ${t.error ? 'err' : ''}`} onClick={() => setT(null)}>{t.message}</div>;
}

export function usePoll(fn, ms, deps = []) {
  useEffect(() => {
    let alive = true;
    const run = () => alive && document.visibilityState !== 'hidden' && fn();
    fn();
    const id = setInterval(run, ms);
    return () => { alive = false; clearInterval(id); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

export function StatusBadge({ status }) {
  const map = {
    running: ['ok', 'läuft'], stopped: ['err', 'gestoppt'], paused: ['warn', 'pausiert'],
    template: ['', 'Vorlage'], up: ['ok', 'online'], down: ['err', 'offline'], unknown: ['', 'unbekannt'],
  };
  const [cls, label] = map[status] || ['', status];
  return <span className={`badge ${cls}`}><span className={`dot ${status}`} style={{ boxShadow: 'none' }} />{label}</span>;
}
