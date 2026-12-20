'use client';

import { PieChart, Pie, Cell, Tooltip, ResponsiveContainer } from 'recharts';

interface ZoneDistributionSectionProps {
    zones: number[];
    range: string;
    userData: any;
}

export default function ZoneDistributionSection({ zones, range, userData }: ZoneDistributionSectionProps) {
    const [Z1 = 0, Z2 = 0, Z3 = 0, Z4 = 0, Z5 = 0, Z6 = 0, Z7 = 0] = zones;
    const zoneTotals = { Z1, Z2, Z3, Z4, Z5, Z6, Z7 };
    const z1Max = userData?.hrZone1Max || 130;
    const z2Max = userData?.hrZone2Max || 148;
    const z3Max = userData?.hrZone3Max || 160;
    const z4Max = userData?.hrZone4Max || 170;
    const z5Max = userData?.hrZone5Max || 178;
    const z6Max = userData?.hrZone6Max || 187;

    const total = Object.values(zoneTotals).reduce((sum, v) => sum + v, 0);

    if (total === 0) {
        return (
            <div className="glass-card p-6">
                <h3 className="text-lg font-semibold text-foreground mb-4">Time in Zones Distribution</h3>
                <p className="text-foreground-muted text-sm py-8 text-center">No heart-rate zone data in this time range</p>
            </div>
        );
    }

    const pieData = [
        { name: 'Z1 Recovery', value: zoneTotals.Z1, color: 'var(--zone-1)', hrRange: `<${z1Max}` },
        { name: 'Z2 Aerobic', value: zoneTotals.Z2, color: 'var(--zone-2)', hrRange: `${z1Max}-${z2Max}` },
        { name: 'Z3 Tempo', value: zoneTotals.Z3, color: 'var(--zone-3)', hrRange: `${z2Max}-${z3Max}` },
        { name: 'Z4 Threshold', value: zoneTotals.Z4, color: 'var(--zone-4)', hrRange: `${z3Max}-${z4Max}` },
        { name: 'Z5 VO2max', value: zoneTotals.Z5, color: 'var(--zone-5)', hrRange: `${z4Max}-${z5Max}` },
        { name: 'Z6 Anaerobic', value: zoneTotals.Z6, color: 'var(--workout-strength)', hrRange: `${z5Max}-${z6Max}` },
        { name: 'Z7 Neuromuscular', value: zoneTotals.Z7, color: 'var(--workout-long-run)', hrRange: `>${z6Max}` },
    ].filter(d => d.value > 0);

    const formatZoneTime = (seconds: number) => {
        const hours = Math.floor(seconds / 3600);
        const mins = Math.floor((seconds % 3600) / 60);
        if (hours > 0) {
            return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
        }
        return `${mins}m`;
    };

    const easyTime = zoneTotals.Z1 + zoneTotals.Z2;
    const easyPct = total > 0 ? Math.round((easyTime / total) * 100) : 0;
    const hardPct = 100 - easyPct;

    return (
        <div className="glass-card p-6">
            <div className="flex flex-wrap justify-between items-center gap-2 mb-4">
                <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-lg font-semibold text-foreground">Time in Zones Distribution</h3>
                    {total > 0 && (
                        <span className="rounded-[4px] border border-line bg-background-tertiary px-2 py-0.5 text-[11px] font-mono text-foreground-muted">
                            Intensity split: {easyPct}% easy / {hardPct}% mod-hard (target ~80/20)
                        </span>
                    )}
                </div>
                <span className="text-xs text-foreground-muted">Runs · {range} · Average HR estimated when zone times are unavailable</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="h-64 min-h-[256px] w-full relative">
                    <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                            <Pie
                                data={pieData}
                                cx="50%"
                                cy="50%"
                                innerRadius={50}
                                outerRadius={90}
                                paddingAngle={2}
                                dataKey="value"
                                isAnimationActive={false}
                                label={({ percent }) => percent > 0.05 ? `${Math.round(percent * 100)}%` : ''}
                                labelLine={false}
                            >
                                {pieData.map((entry, index) => (
                                    <Cell key={`cell-${index}`} fill={entry.color} />
                                ))}
                            </Pie>
                            <Tooltip
                                contentStyle={{ background: 'var(--background-secondary)', border: '1px solid var(--line)', borderRadius: '6px' }}
                                formatter={(value: number) => formatZoneTime(value)}
                            />
                        </PieChart>
                    </ResponsiveContainer>
                </div>

                <div className="flex flex-col justify-center space-y-2">
                    {pieData.map((zone, i) => {
                        const pct = (zone.value / total) * 100;
                        return (
                            <div key={i} className="flex items-center justify-between p-2 hover:bg-foreground/5 rounded">
                                <div className="flex items-center gap-2">
                                    <div className="w-3 h-3 rounded-xs" style={{ backgroundColor: zone.color }} />
                                    <span className="text-foreground-muted text-sm">{zone.name}</span>
                                    <span className="text-foreground-muted text-[10px] opacity-60">({zone.hrRange} bpm)</span>
                                </div>
                                <div className="flex items-center gap-2">
                                    <span className="text-foreground font-mono text-sm">{formatZoneTime(zone.value)}</span>
                                    <span className="text-foreground-muted text-xs w-12 text-right">{Math.round(pct)}%</span>
                                </div>
                            </div>
                        );
                    })}
                    <div className="border-t border-line pt-2 mt-2 flex justify-between">
                        <span className="text-foreground-muted text-sm">Total</span>
                        <span className="text-foreground font-mono text-sm">{formatZoneTime(total)}</span>
                    </div>
                </div>
            </div>
        </div>
    );
}
