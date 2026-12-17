import { useState } from 'react';
import { ShieldCheck, ArrowLeft } from 'lucide-react';
import { SOURCE_URL } from '../source.js';
import NexusLogo from '../components/NexusLogo.jsx';
import { api } from '../api.js';

export default function Login({ setup, offline, onDone }) {
  const [username, setUsername] = useState(setup ? 'admin' : '');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [ticket, setTicket] = useState(null);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (setup && password !== password2) return setError('Die Passwörter stimmen nicht überein');
    setBusy(true);
    try {
      if (ticket) {
        const r = await api.post('/api/auth/login/2fa', { ticket, code });
        if (r.recoveryUsed) {
          window.alert(`Wiederherstellungscode verwendet. Es sind noch ${r.recoveryLeft} Codes übrig.${r.recoveryLeft <= 3 ? '\n\nErzeuge unter Einstellungen → Sicherheit neue Codes.' : ''}`);
        }
        onDone();
      } else {
        const r = await api.post(setup ? '/api/auth/setup' : '/api/auth/login', { username, password });
        if (r.twofactor) {
          setTicket(r.ticket);
          setPassword('');
        } else {
          onDone();
        }
      }
    } catch (err) {
      setError(err.message);
      // expired ticket or too many wrong codes: back to the password step
      if (ticket && err.status === 401 && /Passwort/.test(err.message)) { setTicket(null); setCode(''); }
    } finally {
      setBusy(false);
    }
  };

  const back = () => { setTicket(null); setCode(''); setRecovery(false); setError(''); };

  if (ticket) {
    return (
      <div className="center-screen">
        <form className="card login-card stack" onSubmit={submit}>
          <div>
            <div className="brand-logo" style={{ width: 42, height: 42, borderRadius: 'calc(11px * var(--round))' }}><ShieldCheck size={22} /></div>
            <h1>Bestätigungscode</h1>
            <div className="muted">
              {recovery ? 'Gib einen deiner Wiederherstellungscodes ein. Jeder Code funktioniert nur einmal.' : 'Öffne deine Authenticator-App und gib den 6-stelligen Code für Nexus ein.'}
            </div>
          </div>
          <label className="field">{recovery ? 'Wiederherstellungscode' : 'Code'}
            <input autoFocus value={code} onChange={(e) => setCode(e.target.value)} required
              className={recovery ? 'mono' : 'mono login-code'}
              inputMode={recovery ? 'text' : 'numeric'} autoComplete="one-time-code"
              placeholder={recovery ? 'xxxx-xxxx' : '123456'} maxLength={recovery ? 12 : 7} />
          </label>
          {error && <div className="error-box">{error}</div>}
          <button className="btn primary" disabled={busy} style={{ height: 40 }}>Bestätigen</button>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <button type="button" className="link-btn" onClick={back}><ArrowLeft size={13} style={{ verticalAlign: -2 }} /> Zurück</button>
            <button type="button" className="link-btn" onClick={() => { setRecovery(!recovery); setCode(''); setError(''); }}>
              {recovery ? 'Code aus der App verwenden' : 'Kein Zugriff auf die App?'}
            </button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className="center-screen">
      <form className="card login-card stack" onSubmit={submit}>
        <div>
          <div className="brand-logo" style={{ width: 42, height: 42, borderRadius: 'calc(11px * var(--round))' }}><NexusLogo size={26} /></div>
          <h1>{setup ? 'Willkommen bei Nexus' : 'Anmelden'}</h1>
          <div className="muted">{setup ? 'Lege zuerst dein Admin-Konto an.' : 'Melde dich mit deinem Benutzerkonto an.'}</div>
        </div>
        {offline && <div className="error-box">Server nicht erreichbar.</div>}
        <label className="field">Benutzername
          <input autoFocus value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required />
        </label>
        <label className="field">Passwort
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={setup ? 'new-password' : 'current-password'} required />
          {setup && <span className="hint">Mindestens 8 Zeichen</span>}
        </label>
        {setup && (
          <label className="field">Passwort wiederholen
            <input type="password" value={password2} onChange={(e) => setPassword2(e.target.value)} autoComplete="new-password" required />
          </label>
        )}
        {error && <div className="error-box">{error}</div>}
        <button className="btn primary" disabled={busy} style={{ height: 40 }}>{setup ? 'Konto anlegen' : 'Anmelden'}</button>
        <a className="hint" href={SOURCE_URL} target="_blank" rel="noopener noreferrer" style={{ textAlign: 'center' }}>Quellcode (AGPL-3.0)</a>
      </form>
    </div>
  );
}
