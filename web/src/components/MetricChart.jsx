import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

export const SERIES_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#a855f7'];

function timeLabel(ts, timeframe) {
  const d = new Date(ts * 1000);
  if (timeframe === 'hour' || timeframe === 'day') return d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
}

function Tip({ active, payload, label, format, series }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="chart-tip">
      <div className="t">{new Date(label * 1000).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}</div>
      {payload.map((p) => {
        const s = series.find((x) => x.key === p.dataKey);
        return (
          <div key={p.dataKey} className="r">
            <i style={{ background: s.color }} /> {s.name}: <strong>{format(p.value)}</strong>
          </div>
        );
      })}
    </div>
  );
}

export default function MetricChart({ title, data, series, format, timeframe, domain }) {
  return (
    <div className="card">
      <div className="card-head">
        <h2>{title}</h2>
        <div className="spacer" />
        <div className="legend">
          {series.map((s) => <span key={s.key}><i style={{ background: s.color }} />{s.name}</span>)}
        </div>
      </div>
      <div className="card-body chart-box">
        {data.length === 0 ? <div className="empty">Keine Daten</div> : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data} margin={{ top: 6, right: 6, bottom: 0, left: 0 }}>
              <defs>
                {series.map((s) => (
                  <linearGradient key={s.key} id={`g-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={s.color} stopOpacity={0.28} />
                    <stop offset="100%" stopColor={s.color} stopOpacity={0.02} />
                  </linearGradient>
                ))}
              </defs>
              <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="time" tickFormatter={(t) => timeLabel(t, timeframe)} stroke="var(--text-3)" fontSize={11} tickLine={false} axisLine={false} minTickGap={40} />
              <YAxis tickFormatter={format} stroke="var(--text-3)" fontSize={11} tickLine={false} axisLine={false} width={68} domain={domain} />
              <Tooltip content={<Tip format={format} series={series} />} />
              {series.map((s) => (
                <Area key={s.key} type="monotone" dataKey={s.key} stroke={s.color} strokeWidth={1.8} fill={`url(#g-${s.key})`} isAnimationActive={false} connectNulls />
              ))}
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}
