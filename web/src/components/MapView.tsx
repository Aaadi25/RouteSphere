'use client';
// Simple schematic map (SVG, no external tiles/keys): plots vehicle positions and shipment destinations on a lat/lng grid.
export interface MapPoint { id: string; lat: number; lng: number; label: string; kind: 'vehicle' | 'destination' | 'warehouse' }
const COLORS = { vehicle: '#0d9488', destination: '#f59e0b', warehouse: '#4f46e5' };
export function MapView({ points, height = 320 }: { points: MapPoint[]; height?: number }) {
  if (!points.length) return <p className="py-8 text-center text-sm text-slate-500">No positions to show yet.</p>;
  const lats = points.map((p) => p.lat), lngs = points.map((p) => p.lng);
  const [minLat, maxLat, minLng, maxLng] = [Math.min(...lats) - 0.01, Math.max(...lats) + 0.01, Math.min(...lngs) - 0.01, Math.max(...lngs) + 0.01];
  const W = 600, H = height;
  const x = (lng: number) => ((lng - minLng) / (maxLng - minLng || 1)) * (W - 140) + 20;
  const y = (lat: number) => H - (((lat - minLat) / (maxLat - minLat || 1)) * (H - 40) + 20);
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Map with ${points.length} points`} className="w-full rounded-md border border-brand-100 bg-brand-50">
        {Array.from({ length: 6 }, (_, i) => <line key={`h${i}`} x1={0} x2={W} y1={(H / 6) * i} y2={(H / 6) * i} stroke="#ccfbf1" />)}
        {Array.from({ length: 10 }, (_, i) => <line key={`v${i}`} y1={0} y2={H} x1={(W / 10) * i} x2={(W / 10) * i} stroke="#ccfbf1" />)}
        {points.map((p) => (
          <g key={`${p.kind}-${p.id}`}>
            {p.kind === 'vehicle' ? <rect x={x(p.lng) - 6} y={y(p.lat) - 6} width={12} height={12} rx={3} fill={COLORS[p.kind]} /> : <circle cx={x(p.lng)} cy={y(p.lat)} r={p.kind === 'warehouse' ? 7 : 5} fill={COLORS[p.kind]} />}
            <text x={x(p.lng) + 9} y={y(p.lat) + 4} fontSize={11} fill="#134e4a">{p.label}</text>
          </g>
        ))}
      </svg>
      <figcaption className="mt-2 flex gap-4 text-xs text-slate-600"><span><span className="inline-block h-2 w-2 rounded-sm bg-brand-600" /> vehicle</span><span><span className="inline-block h-2 w-2 rounded-full bg-amber-500" /> destination</span><span><span className="inline-block h-2 w-2 rounded-full bg-indigo-600" /> warehouse</span><span>Schematic (straight-line), synthetic GPS</span></figcaption>
    </figure>
  );
}
