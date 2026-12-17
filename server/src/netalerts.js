import { alert, alertSettings } from './monitor.js';
import { inMaintenance } from './maintenance.js';
import { FAULTS } from './printer.js';

// Decides what is reported about a network device after a check: thresholds, watched ports, restarts and SNMP
// that stopped answering. What has to be remembered until the next check is kept in net_devices.alert_state, so
// a restart of the portal neither repeats nor forgets an alert.

const HOLD = 5 * 60000; // a threshold has to be exceeded this long
const GAP = 3 * 60000; // after a longer pause between two checks the time starts over
const ERROR_WINDOW = 15 * 60000;
const ERROR_MIN = 10;

const METRICS = {
  cpu: { label: 'CPU-Auslastung', unit: ' %', setting: 'netCpu', back: 3 },
  mem: { label: 'RAM-Auslastung', unit: ' %', setting: 'netMem', back: 3 },
  temp: { label: 'Temperatur', unit: ' °C', setting: 'netTemp', back: 3 },
};

const SETTING = { ...Object.fromEntries(Object.entries(METRICS).map(([k, m]) => [k, m.setting])), toner: 'netToner' };

export function parseJson(json, fallback) {
  try { return (json && JSON.parse(json)) || fallback; } catch { return fallback; }
}

// threshold of a device: its own value, otherwise the global one; 0 = off
export function limitOf(d, key, settings = alertSettings()) {
  const own = parseJson(d.limits, {})[key];
  return Number(own ?? settings[SETTING[key]]) || 0;
}

const text = (v) => v.toLocaleString('de-DE', { maximumFractionDigits: 1 });
export const speedText = (s) => (s >= 1e9 ? `${text(s / 1e9)} Gbit/s` : `${text(s / 1e6)} Mbit/s`);

function checkLimits(d, state, sample, now, send, settings) {
  state.over ||= {};
  state.limit ||= {};
  if (!d.last_check || now - d.last_check > GAP) state.over = {};
  for (const [key, m] of Object.entries(METRICS)) {
    const limit = settings.deviceLimits === false ? 0 : limitOf(d, key, settings);
    const value = sample[key];
    if (!limit) {
      delete state.over[key];
      delete state.limit[key];
    } else if (value === null || value === undefined) {
      delete state.over[key];
    } else if (value >= limit) {
      state.over[key] ||= now;
      if (!state.limit[key] && now - state.over[key] >= HOLD && send('warning', `${m.label} seit 5 Minuten bei ${text(value)}${m.unit} (Grenze ${limit}${m.unit})`)) {
        state.limit[key] = 1;
      }
    } else {
      delete state.over[key];
      if (state.limit[key] && value < limit - m.back) {
        delete state.limit[key];
        send('ok', `${m.label} wieder bei ${text(value)}${m.unit}`);
      }
    }
  }
}

function checkPorts(d, state, ports, now, send) {
  const watched = parseJson(d.port_watch, []);
  const before = state.ports || {};
  state.ports = {};
  if (!ports?.length) { state.ports = before; return; }
  for (const name of watched) {
    const p = ports.find((x) => x.name === name);
    const up = p?.oper === 'up';
    const errors = p ? (p.inErrors || 0) + (p.outErrors || 0) : null;
    const label = `Port ${name}${p?.alias && p.alias !== name ? ` (${p.alias})` : ''}`;
    const s = before[name] || { up: false, speed: null, down: 0 };
    state.ports[name] = s;

    if (up) {
      if (s.lost) { send('ok', `${label} hat wieder eine Verbindung`); delete s.lost; }
      s.up = true;
      s.down = 0;
      if (p.speed) {
        if (s.speed && p.speed < s.speed && !s.slow) {
          if (send('warning', `${label} läuft nur noch mit ${speedText(p.speed)} statt ${speedText(s.speed)}`)) s.slow = 1;
        } else if (s.slow && p.speed >= s.speed) {
          delete s.slow;
          send('ok', `${label} läuft wieder mit ${speedText(p.speed)}`);
        }
        if (!s.speed || p.speed > s.speed) s.speed = p.speed;
      }
    } else if (s.up) {
      // twice in a row, so a port that renegotiates for a moment stays quiet
      s.down += 1;
      if (s.down >= 2 && !s.lost && send('error', `${label} hat keine Verbindung mehr`)) s.lost = 1;
    }

    if (errors !== null) {
      if (s.errors === undefined || errors < s.errors || now - s.errorsAt > ERROR_WINDOW) {
        s.errors = errors;
        s.errorsAt = now;
      } else if (errors - s.errors >= ERROR_MIN && !(now - s.errorAlert < 86400000)
        && send('warning', `${label}: ${(errors - s.errors).toLocaleString('de-DE')} neue Übertragungsfehler in ${Math.max(1, Math.round((now - s.errorsAt) / 60000))} Min. Kabel oder Stecker prüfen`)) {
        s.errorAlert = now;
        s.errors = errors;
        s.errorsAt = now;
      }
    }
  }
}

// low ink or toner once per cartridge, faults when they last (nobody needs a message while refilling paper)
function checkPrinter(d, state, p, now, send, settings) {
  if (!p) return;
  const limit = settings.printerAlerts === false ? 0 : limitOf(d, 'toner', settings);
  const low = state.low || {};
  state.low = {};
  for (const s of p.supplies) {
    if (!limit) break;
    const was = low[s.id];
    if (s.percent === null) {
      if (was) state.low[s.id] = was;
    } else if (s.percent <= limit) {
      const message = s.waste ? `${s.name} fast voll, noch ${s.percent} % frei` : s.percent === 0 ? `${s.name} leer` : `${s.name} fast leer, noch ${s.percent} %`;
      if (was || send('warning', message)) state.low[s.id] = 1;
    } else if (was && s.percent <= limit + 5) {
      state.low[s.id] = was;
    } else if (was) {
      send('ok', `${s.name} wieder bei ${s.percent} %${s.waste ? ' freiem Platz' : ''}`);
    }
  }

  const before = !d.last_check || now - d.last_check > GAP ? {} : state.fault || {};
  const told = state.told || {};
  state.fault = {};
  state.told = {};
  if (settings.printerAlerts === false) return;
  // without percentages the printer's own warning is all there is
  const blind = !p.supplies.some((s) => s.ink && s.percent !== null);
  for (const [key, label, worth] of FAULTS) {
    if (!worth && !(key === 'lowToner' && blind)) continue;
    if (p.faults.includes(key)) {
      state.fault[key] = before[key] || now;
      if (told[key] || (now - state.fault[key] >= HOLD && send('warning', label))) state.told[key] = 1;
    } else if (told[key]) {
      send('ok', `${label} (behoben)`);
    }
  }
}

// `r`: { status, sample, ports, printer, rebooted, uptime, snmpFailed }; returns the new state for the database
export function evaluate(d, r, now = Date.now()) {
  const state = parseJson(d.alert_state, {});
  if (inMaintenance(d, now)) return state;
  const settings = alertSettings();
  const name = d.hostname || d.ip;
  const ref = `netdevice:${d.id}`;
  const on = d.notify !== 0;
  const push = (level, message) => { alert(level, 'Netzwerk', `"${name}"${message}`, ref); return true; };
  // the colon form is for details, "ist nicht erreichbar" reads as a sentence
  const sendLimit = (level, message) => on && push(level, `: ${message}`);
  const sendEvent = (level, message) => on && settings.deviceEvents !== false && push(level, `: ${message}`);

  // a restart inside a maintenance window was on purpose
  const bootedAt = r.uptime != null ? now - r.uptime * 10 : now;
  const rebooted = r.rebooted && !inMaintenance(d, bootedAt);

  // a device that may be switched off comes and goes without a word
  const calm = !!d.may_be_off;
  const known = d.status && d.status !== 'unknown';
  const down = on && !calm && settings.deviceDown !== false && known && r.status !== d.status;
  if (down && r.status === 'down') push('error', ' ist nicht erreichbar');
  const back = down && d.status === 'down';
  if (back) push('ok', ` ist wieder erreichbar${rebooted ? ' (wurde neu gestartet)' : ''}`);
  if (rebooted && !back && on && !calm && settings.deviceEvents !== false) push('warning', ' wurde neu gestartet');

  if (r.status === 'down') delete state.snmpSince;
  if (d.monitor !== 'snmp' || r.status === 'down') return state;

  if (r.snmpFailed) {
    state.snmpSince ||= now;
    // only worth a message when it has worked before
    if (d.snmp_info && !calm && !state.snmpLost && now - state.snmpSince >= HOLD && sendEvent('warning', `SNMP antwortet nicht mehr. ${r.snmpFailed}`)) state.snmpLost = 1;
    return state;
  }
  delete state.snmpSince;
  if (state.snmpLost) { delete state.snmpLost; sendEvent('ok', 'SNMP antwortet wieder'); }
  checkLimits(d, state, r.sample, now, sendLimit, settings);
  checkPorts(d, state, r.ports, now, sendEvent);
  checkPrinter(d, state, r.printer, now, sendLimit, settings);
  return state;
}
