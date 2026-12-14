/**
 * GPX 1.1 generator for uploading RunFlow activities to Strava via POST /api/v3/uploads.
 * Uses Garmin TrackPointExtension v1 for heart rate and cadence streams.
 */

export interface GpxActivityInput {
    name: string;
    type: string;
    startDate: Date;
    movingTime: number;
    description?: string | null;
    streams?: unknown;
}

interface TrackPoint {
    lat: number;
    lng: number;
    timeMs: number;
    ele?: number;
    hr?: number;
    cad?: number;
}

export function xmlEscape(value: string): string {
    let out = '';
    for (let i = 0; i < value.length; i++) {
        const ch = value[i];
        switch (ch) {
            case '&':
                out += '&amp;';
                break;
            case '<':
                out += '&lt;';
                break;
            case '>':
                out += '&gt;';
                break;
            case '"':
                out += '&quot;';
                break;
            case "'":
                out += '&apos;';
                break;
            default: {
                const code = ch.charCodeAt(0);
                if (code === 0x09 || code === 0x0a || code === 0x0d || (code >= 0x20 && code <= 0xfffd)) {
                    out += ch;
                }
                break;
            }
        }
    }
    return out;
}

export function mapActivityTypeToStravaSport(type: string): string {
    switch (type.toUpperCase()) {
        case 'RUN':
            return 'Run';
        case 'RIDE':
            return 'Ride';
        case 'VIRTUAL_RIDE':
            return 'VirtualRide';
        case 'WALK':
            return 'Walk';
        case 'HIKE':
            return 'Hike';
        case 'SWIM':
            return 'Swim';
        case 'WORKOUT':
            return 'Workout';
        default:
            return 'Workout';
    }
}

export function mapActivityTypeToGpxType(type: string): string {
    switch (type.toUpperCase()) {
        case 'RUN':
            return 'running';
        case 'RIDE':
        case 'VIRTUAL_RIDE':
            return 'cycling';
        case 'WALK':
            return 'walking';
        case 'HIKE':
            return 'hiking';
        case 'SWIM':
            return 'swimming';
        default:
            return 'other';
    }
}

function asNumberArray(val: unknown): number[] | null {
    if (!Array.isArray(val)) return null;
    return val.map(v => (typeof v === 'number' && Number.isFinite(v) ? v : Number.NaN));
}

function parseLatLngStream(raw: unknown): Array<[number, number]> | null {
    if (!Array.isArray(raw)) return null;
    const coords: Array<[number, number]> = [];
    for (const item of raw) {
        if (!Array.isArray(item) || item.length < 2) {
            coords.push([Number.NaN, Number.NaN]);
            continue;
        }
        const lat = item[0];
        const lng = item[1];
        if (
            typeof lat !== 'number' ||
            typeof lng !== 'number' ||
            !Number.isFinite(lat) ||
            !Number.isFinite(lng) ||
            lat < -90 ||
            lat > 90 ||
            lng < -180 ||
            lng > 180
        ) {
            coords.push([Number.NaN, Number.NaN]);
        } else {
            coords.push([lat, lng >= 179.9999995 ? -180 : lng]);
        }
    }
    return coords;
}

function extractTrackPoints(activity: GpxActivityInput): TrackPoint[] {
    const startMs = activity.startDate.getTime();
    if (!Number.isFinite(startMs) || startMs <= 0) return [];
    if (!activity.streams || typeof activity.streams !== 'object' || Array.isArray(activity.streams)) {
        return [];
    }

    const s = activity.streams as Record<string, unknown>;
    const latlng = parseLatLngStream(s.latlng);
    if (!latlng || latlng.length < 2) return [];

    const times = asNumberArray(s.time);
    const altitudes = asNumberArray(s.altitude);
    const heartrates = asNumberArray(s.heartrate);
    const cadences = asNumberArray(s.cadence);

    const alignTime = times !== null && times.length === latlng.length;
    const alignAlt = altitudes !== null && altitudes.length === latlng.length;
    const alignHr = heartrates !== null && heartrates.length === latlng.length;
    const alignCad = cadences !== null && cadences.length === latlng.length;

    const durationMs = Math.max(1, activity.movingTime) * 1000;
    const points: TrackPoint[] = [];
    let prevMs = startMs - 1;

    for (let i = 0; i < latlng.length; i++) {
        const [lat, lng] = latlng[i];
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

        const tSec = alignTime ? times![i] : Number.NaN;
        const rawMs =
            Number.isFinite(tSec) && tSec >= 0 && tSec <= 2147483647
                ? startMs + Math.round(tSec * 1000)
                : startMs + Math.round((durationMs * i) / Math.max(1, latlng.length - 1));
        const timeMs = points.length === 0 ? Math.max(startMs, rawMs) : Math.max(prevMs + 1, rawMs);
        prevMs = timeMs;

        const rawEle = alignAlt ? altitudes![i] : Number.NaN;
        const ele = Number.isFinite(rawEle) && rawEle >= -500 && rawEle <= 10_000 ? rawEle : undefined;

        const rawHr = alignHr ? heartrates![i] : Number.NaN;
        const hr = Number.isFinite(rawHr) && rawHr >= 20 && rawHr <= 255 ? Math.round(rawHr) : undefined;

        const rawCad = alignCad ? cadences![i] : Number.NaN;
        const cad = Number.isFinite(rawCad) && rawCad >= 1 && rawCad <= 250 ? Math.round(rawCad) : undefined;

        points.push({ lat, lng, timeMs, ele, hr, cad });
    }

    return points.length >= 2 ? points : [];
}

export function buildActivityGpx(activity: GpxActivityInput): string | null {
    const points = extractTrackPoints(activity);
    if (points.length < 2) return null;

    const startIso = activity.startDate.toISOString();
    const safeName = xmlEscape(activity.name.trim() || 'RunFlow Activity');
    const safeType = xmlEscape(mapActivityTypeToGpxType(activity.type));
    const safeDesc = activity.description?.trim() ? xmlEscape(activity.description.trim()) : null;

    const lines: string[] = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<gpx version="1.1" creator="RunFlow" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">',
        '  <metadata>',
        `    <name>${safeName}</name>`,
        `    <time>${startIso}</time>`,
        '  </metadata>',
        '  <trk>',
        `    <name>${safeName}</name>`,
    ];
    if (safeDesc) {
        lines.push(`    <desc>${safeDesc}</desc>`);
    }
    lines.push(`    <type>${safeType}</type>`);
    lines.push('    <trkseg>');

    for (const pt of points) {
        lines.push(`      <trkpt lat="${pt.lat.toFixed(6)}" lon="${pt.lng.toFixed(6)}">`);
        if (pt.ele !== undefined) {
            lines.push(`        <ele>${pt.ele.toFixed(1)}</ele>`);
        }
        lines.push(`        <time>${new Date(pt.timeMs).toISOString()}</time>`);
        if (pt.hr !== undefined || pt.cad !== undefined) {
            lines.push('        <extensions>');
            lines.push('          <gpxtpx:TrackPointExtension>');
            if (pt.hr !== undefined) {
                lines.push(`            <gpxtpx:hr>${pt.hr}</gpxtpx:hr>`);
            }
            if (pt.cad !== undefined) {
                lines.push(`            <gpxtpx:cad>${pt.cad}</gpxtpx:cad>`);
            }
            lines.push('          </gpxtpx:TrackPointExtension>');
            lines.push('        </extensions>');
        }
        lines.push('      </trkpt>');
    }

    lines.push('    </trkseg>');
    lines.push('  </trk>');
    lines.push('</gpx>');
    return lines.join('\n');
}
