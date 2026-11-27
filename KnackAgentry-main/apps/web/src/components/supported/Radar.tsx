/**
 * NIST CSF 2.0 function radar, drawn from data as inline SVG (spec 6 · 9).
 * A function with no checks is drawn at the centre and labelled "no data", never guessed.
 */
export type RadarPoint = { key: string; name: string; score: number | null; checks: number };

const W = 460, H = 290, CX = 230, CY = 148, R = 100;
const LINE = '#2A3A55';   // grid on the dark panel (design token for the radar)
const FILL = 'rgba(126,160,255,0.35)';
const STROKE = '#7EA0FF';

function pt(i: number, n: number, r: number) {
  const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
  return [CX + r * Math.cos(a), CY + r * Math.sin(a)] as const;
}
const poly = (pts: (readonly [number, number])[]) => pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

export function Radar({ points }: { points: RadarPoint[] }) {
  const n = points.length;
  const rings = [1, 2 / 3, 1 / 3];
  const data = points.map((p, i) => pt(i, n, ((p.score ?? 0) / 100) * R));
  const label = points.map((p) => `${p.name} ${p.score ?? 'no data'}`).join(', ');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label={`NIST CSF 2.0 function scores: ${label}`}>
      <g fill="none" stroke={LINE}>
        {rings.map((f) => <polygon key={f} points={poly(points.map((_, i) => pt(i, n, R * f)))} />)}
        {points.map((_, i) => { const [x, y] = pt(i, n, R); return <line key={i} x1={CX} y1={CY} x2={x} y2={y} />; })}
      </g>
      <polygon points={poly(data)} fill={FILL} stroke={STROKE} strokeWidth={2} />
      {data.map(([x, y], i) => <circle key={i} cx={x} cy={y} r={3} fill={STROKE} />)}
      <g fontFamily="Inter, system-ui, sans-serif" fontSize={12} fontWeight={600} fill="#FFFFFF">
        {points.map((p, i) => {
          const [x, y] = pt(i, n, R + 16);
          const anchor = Math.abs(x - CX) < 4 ? 'middle' : x > CX ? 'start' : 'end';
          const dy = y < CY - R / 2 ? -2 : y > CY + R / 2 ? 12 : 4;
          return (
            <text key={p.key} x={x} y={y + dy} textAnchor={anchor}>
              {p.name} {p.score ?? '–'}
              {p.score == null && <tspan fill="#93A3BA" fontWeight={500}> no data</tspan>}
            </text>
          );
        })}
      </g>
    </svg>
  );
}
