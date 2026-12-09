import type { ActivityType } from '@/generated/prisma/browser';

export const MAX_ACTIVITY_FILE_BYTES = 20 * 1024 * 1024; // 20 MB
export const MAX_ACTIVITY_RECORDS = 100_000;

export interface ParsedLap {
    index: number;
    startDate: Date;
    elapsedTime: number;
    movingTime: number;
    distance: number;
    totalElevationGain: number;
    averageHr: number | null;
    averageWatts: number | null;
    averageSpeed: number | null;
}

export interface ParsedActivityFile {
    format: 'FIT' | 'GPX' | 'TCX';
    name: string;
    type: ActivityType;
    sportType: string;
    startDate: Date;
    distance: number; // meters
    movingTime: number; // seconds
    elapsedTime: number; // seconds
    averageSpeed: number; // m/s
    maxSpeed: number; // m/s
    averageHr: number | null;
    maxHr: number | null;
    averageCadence: number | null;
    averageWatts: number | null;
    maxWatts: number | null;
    totalElevation: number;
    calories: number | null;
    streams: {
        time: number[];
        heartrate?: number[];
        watts?: number[];
        altitude?: number[];
        cadence?: number[];
        velocity_smooth?: number[];
        latlng?: [number, number][];
    };
    laps: ParsedLap[];
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371000;
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function normalizeSportType(raw: string | null | undefined): { type: ActivityType; sportType: string } {
    const s = (raw || '').trim().toLowerCase();
    if (s.includes('virtual') && (s.includes('ride') || s.includes('cycl') || s.includes('bik'))) {
        return { type: 'VIRTUAL_RIDE', sportType: 'VirtualRide' };
    }
    if (s.includes('cycl') || s.includes('bik') || s.includes('ride')) {
        return { type: 'RIDE', sportType: 'Ride' };
    }
    if (s.includes('swim')) {
        return { type: 'SWIM', sportType: 'Swim' };
    }
    if (s.includes('walk')) {
        return { type: 'WALK', sportType: 'Walk' };
    }
    if (s.includes('hik')) {
        return { type: 'HIKE', sportType: 'Hike' };
    }
    if (s.includes('run') || s.includes('jog') || s.includes('treadmill')) {
        return { type: 'RUN', sportType: 'Run' };
    }
    if (s.includes('strength') || s.includes('weight') || s.includes('workout') || s.includes('training')) {
        return { type: 'WORKOUT', sportType: 'Workout' };
    }
    return { type: 'RUN', sportType: 'Run' };
}

function assertSafeXml(xml: string): void {
    if (/<!\s*(ENTITY|DOCTYPE)/i.test(xml)) {
        throw new Error('XML files containing DOCTYPE or ENTITY declarations are rejected for security.');
    }
}

function extractTagText(block: string, tagName: string): string | null {
    const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?${tagName}>`, 'i');
    const m = block.match(re);
    return m ? m[1].trim() : null;
}

function extractNestedTagNumber(block: string, parentTag: string, childTag: string): number | null {
    const parent = extractTagText(block, parentTag);
    if (!parent) return null;
    const child = extractTagText(parent, childTag);
    if (!child) return null;
    const n = Number(child);
    return Number.isFinite(n) ? n : null;
}

function parseNumberTag(block: string, tagName: string): number | null {
    const raw = extractTagText(block, tagName);
    if (raw == null) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
}

function buildSummaryFromPoints(params: {
    format: 'GPX' | 'TCX';
    name: string;
    sportHint: string | null;
    points: Array<{
        timeMs: number;
        lat?: number;
        lon?: number;
        ele?: number;
        hr?: number;
        watts?: number;
        cad?: number;
        dist?: number;
    }>;
    laps?: ParsedLap[];
}): ParsedActivityFile {
    const { format, name, sportHint, points, laps = [] } = params;
    if (points.length === 0) {
        throw new Error(`No trackpoints found in ${format} file.`);
    }

    const { type, sportType } = normalizeSportType(sportHint);
    const startMs = points[0].timeMs;
    const endMs = points[points.length - 1].timeMs;
    const elapsedTime = Math.max(1, Math.round((endMs - startMs) / 1000));

    let totalDist = 0;
    let movingTime = 0;
    let totalElevation = 0;
    let maxSpeed = 0;

    const timeArr: number[] = [];
    const hrArr: number[] = [];
    const wattsArr: number[] = [];
    const altArr: number[] = [];
    const cadArr: number[] = [];
    const velArr: number[] = [];
    const latlngArr: [number, number][] = [];

    let hasHr = false;
    let hasWatts = false;
    let hasAlt = false;
    let hasCad = false;
    let hasLatLng = false;

    let hrSum = 0;
    let hrCount = 0;
    let maxHr: number | null = null;
    let wattsSum = 0;
    let wattsCount = 0;
    let maxWatts: number | null = null;
    let cadSum = 0;
    let cadCount = 0;

    const explicitMaxDist = points.reduce((m, p) => (p.dist != null && p.dist > m ? p.dist : m), 0);

    for (let i = 0; i < points.length; i++) {
        const p = points[i];
        const tSec = Math.max(0, Math.round((p.timeMs - startMs) / 1000));
        timeArr.push(tSec);

        let speed = 0;
        if (i > 0) {
            const prev = points[i - 1];
            const dt = (p.timeMs - prev.timeMs) / 1000;
            let dd = 0;
            if (p.dist != null && prev.dist != null && p.dist >= prev.dist) {
                dd = p.dist - prev.dist;
            } else if (p.lat != null && p.lon != null && prev.lat != null && prev.lon != null) {
                dd = haversineMeters(prev.lat, prev.lon, p.lat, p.lon);
            }
            totalDist += dd;
            if (dt > 0 && dt <= 30) {
                speed = dd / dt;
                if (speed > 0.3 || (p.watts ?? 0) > 10) {
                    movingTime += dt;
                }
                if (speed > maxSpeed && speed < 35) {
                    maxSpeed = speed;
                }
            }
            if (p.ele != null && prev.ele != null) {
                const gain = p.ele - prev.ele;
                if (gain > 0.3 && gain < 50) {
                    totalElevation += gain;
                }
            }
        }
        velArr.push(Math.round(speed * 100) / 100);

        if (p.hr != null && p.hr > 20 && p.hr < 240) {
            hasHr = true;
            hrArr.push(p.hr);
            hrSum += p.hr;
            hrCount++;
            if (maxHr === null || p.hr > maxHr) maxHr = p.hr;
        } else {
            hrArr.push(0);
        }

        if (p.watts != null && p.watts >= 0 && p.watts < 3000) {
            hasWatts = true;
            wattsArr.push(p.watts);
            wattsSum += p.watts;
            wattsCount++;
            if (maxWatts === null || p.watts > maxWatts) maxWatts = p.watts;
        } else {
            wattsArr.push(0);
        }

        if (p.ele != null) {
            hasAlt = true;
            altArr.push(p.ele);
        } else {
            altArr.push(0);
        }

        if (p.cad != null && p.cad > 0) {
            hasCad = true;
            cadArr.push(p.cad);
            cadSum += p.cad;
            cadCount++;
        } else {
            cadArr.push(0);
        }

        if (p.lat != null && p.lon != null) {
            hasLatLng = true;
            latlngArr.push([p.lat, p.lon]);
        }
    }

    const finalDistance = Math.round(Math.max(totalDist, explicitMaxDist) * 10) / 10;
    const finalMovingTime = Math.max(1, Math.round(movingTime > 0 ? movingTime : elapsedTime));
    const averageSpeed = finalMovingTime > 0 ? finalDistance / finalMovingTime : 0;

    return {
        format,
        name: name || `${sportType} Upload`,
        type,
        sportType,
        startDate: new Date(startMs),
        distance: finalDistance,
        movingTime: finalMovingTime,
        elapsedTime,
        averageSpeed,
        maxSpeed,
        averageHr: hrCount > 0 ? Math.round((hrSum / hrCount) * 10) / 10 : null,
        maxHr,
        averageCadence: cadCount > 0 ? Math.round((cadSum / cadCount) * 10) / 10 : null,
        averageWatts: wattsCount > 0 ? Math.round((wattsSum / wattsCount) * 10) / 10 : null,
        maxWatts,
        totalElevation: Math.round(totalElevation * 10) / 10,
        calories: null,
        streams: {
            time: timeArr,
            velocity_smooth: velArr,
            ...(hasHr ? { heartrate: hrArr } : {}),
            ...(hasWatts ? { watts: wattsArr } : {}),
            ...(hasAlt ? { altitude: altArr } : {}),
            ...(hasCad ? { cadence: cadArr } : {}),
            ...(hasLatLng ? { latlng: latlngArr } : {}),
        },
        laps,
    };
}

export function parseGpxContent(xml: string, fallbackName = 'GPX Activity'): ParsedActivityFile {
    assertSafeXml(xml);
    const trackName = extractTagText(xml, 'name') || fallbackName;
    const sportHint = extractTagText(xml, 'type');

    const points: Array<{
        timeMs: number;
        lat?: number;
        lon?: number;
        ele?: number;
        hr?: number;
        watts?: number;
        cad?: number;
    }> = [];

    const trkptRe = /<trkpt\s+([^>]+)>([\s\S]*?)<\/trkpt>/gi;
    let match: RegExpExecArray | null;
    while ((match = trkptRe.exec(xml)) !== null) {
        if (points.length >= MAX_ACTIVITY_RECORDS) break;
        const attrs = match[1];
        const body = match[2];
        const latM = attrs.match(/lat=["']([^"']+)["']/i);
        const lonM = attrs.match(/lon=["']([^"']+)["']/i);
        const timeStr = extractTagText(body, 'time');
        const timeMs = timeStr ? Date.parse(timeStr) : NaN;
        if (!Number.isFinite(timeMs)) continue;

        points.push({
            timeMs,
            lat: latM ? Number(latM[1]) : undefined,
            lon: lonM ? Number(lonM[1]) : undefined,
            ele: parseNumberTag(body, 'ele') ?? undefined,
            hr: parseNumberTag(body, 'hr') ?? undefined,
            watts: parseNumberTag(body, 'power') ?? parseNumberTag(body, 'watts') ?? undefined,
            cad: parseNumberTag(body, 'cad') ?? undefined,
        });
    }

    return buildSummaryFromPoints({
        format: 'GPX',
        name: trackName,
        sportHint,
        points,
    });
}

export function parseTcxContent(xml: string, fallbackName = 'TCX Activity'): ParsedActivityFile {
    assertSafeXml(xml);
    const sportMatch = xml.match(/<Activity\s+[^>]*Sport=["']([^"']+)["']/i);
    const sportHint = sportMatch ? sportMatch[1] : null;
    const notesName = extractTagText(xml, 'Notes') || fallbackName;

    const points: Array<{
        timeMs: number;
        lat?: number;
        lon?: number;
        ele?: number;
        hr?: number;
        watts?: number;
        cad?: number;
        dist?: number;
    }> = [];

    const tpRe = /<Trackpoint>([\s\S]*?)<\/Trackpoint>/gi;
    let match: RegExpExecArray | null;
    while ((match = tpRe.exec(xml)) !== null) {
        if (points.length >= MAX_ACTIVITY_RECORDS) break;
        const body = match[1];
        const timeStr = extractTagText(body, 'Time');
        const timeMs = timeStr ? Date.parse(timeStr) : NaN;
        if (!Number.isFinite(timeMs)) continue;

        points.push({
            timeMs,
            lat: parseNumberTag(body, 'LatitudeDegrees') ?? undefined,
            lon: parseNumberTag(body, 'LongitudeDegrees') ?? undefined,
            ele: parseNumberTag(body, 'AltitudeMeters') ?? undefined,
            dist: parseNumberTag(body, 'DistanceMeters') ?? undefined,
            hr: extractNestedTagNumber(body, 'HeartRateBpm', 'Value') ?? undefined,
            watts: parseNumberTag(body, 'Watts') ?? undefined,
            cad: parseNumberTag(body, 'Cadence') ?? parseNumberTag(body, 'RunCadence') ?? undefined,
        });
    }

    const laps: ParsedLap[] = [];
    const lapRe = /<Lap\s+StartTime=["']([^"']+)["'][^>]*>([\s\S]*?)<\/Lap>/gi;
    let lapIdx = 0;
    let lapMatch: RegExpExecArray | null;
    while ((lapMatch = lapRe.exec(xml)) !== null) {
        lapIdx++;
        const startDate = new Date(lapMatch[1]);
        const lapBody = lapMatch[2];
        const totalTime = parseNumberTag(lapBody, 'TotalTimeSeconds') ?? 0;
        const dist = parseNumberTag(lapBody, 'DistanceMeters') ?? 0;
        const avgHr = extractNestedTagNumber(lapBody, 'AverageHeartRateBpm', 'Value');
        const avgWatts = parseNumberTag(lapBody, 'AvgWatts');
        laps.push({
            index: lapIdx,
            startDate: Number.isNaN(startDate.getTime()) ? new Date() : startDate,
            elapsedTime: Math.round(totalTime),
            movingTime: Math.round(totalTime),
            distance: dist,
            totalElevationGain: 0,
            averageHr: avgHr,
            averageWatts: avgWatts,
            averageSpeed: totalTime > 0 ? dist / totalTime : null,
        });
    }

    return buildSummaryFromPoints({
        format: 'TCX',
        name: notesName,
        sportHint,
        points,
        laps,
    });
}

// FIT epoch: 1989-12-31T00:00:00Z
const FIT_EPOCH_MS = Date.UTC(1989, 11, 31, 0, 0, 0);
const FIT_SEMICIRCLE_TO_DEG = 180 / Math.pow(2, 31);

const FIT_SPORT_MAP: Record<number, { type: ActivityType; sportType: string }> = {
    1: { type: 'RUN', sportType: 'Run' },
    2: { type: 'RIDE', sportType: 'Ride' },
    5: { type: 'SWIM', sportType: 'Swim' },
    11: { type: 'WALK', sportType: 'Walk' },
    17: { type: 'HIKE', sportType: 'Hike' },
    10: { type: 'WORKOUT', sportType: 'Workout' },
};

interface FitFieldDef {
    num: number;
    size: number;
    baseType: number;
}

interface FitMesgDef {
    globalMesgNum: number;
    littleEndian: boolean;
    fields: FitFieldDef[];
    devFieldBytes: number;
}

function readFitScalar(view: DataView, offset: number, size: number, baseType: number, le: boolean): number | null {
    const bt = baseType & 0x1f;
    try {
        if (bt === 0 || bt === 2 || bt === 10) {
            // enum / uint8 / uint8z
            const v = view.getUint8(offset);
            return v === 0xff ? null : v;
        }
        if (bt === 1) {
            const v = view.getInt8(offset);
            return v === 0x7f ? null : v;
        }
        if (bt === 3 && size >= 2) {
            const v = view.getInt16(offset, le);
            return v === 0x7fff ? null : v;
        }
        if ((bt === 4 || bt === 11) && size >= 2) {
            const v = view.getUint16(offset, le);
            return v === 0xffff ? null : v;
        }
        if (bt === 5 && size >= 4) {
            const v = view.getInt32(offset, le);
            return v === 0x7fffffff ? null : v;
        }
        if ((bt === 6 || bt === 12) && size >= 4) {
            const v = view.getUint32(offset, le);
            return v === 0xffffffff ? null : v;
        }
        if (bt === 8 && size >= 4) {
            const v = view.getFloat32(offset, le);
            return Number.isFinite(v) ? v : null;
        }
    } catch {
        return null;
    }
    return null;
}

export function parseFitBuffer(buffer: Uint8Array, fallbackName = 'FIT Activity'): ParsedActivityFile {
    if (buffer.byteLength < 14) {
        throw new Error('Invalid FIT file: buffer too small.');
    }
    const headerSize = buffer[0];
    if (headerSize < 12 || headerSize > buffer.byteLength) {
        throw new Error('Invalid FIT file header size.');
    }
    const sig = String.fromCharCode(buffer[8], buffer[9], buffer[10], buffer[11]);
    if (sig !== '.FIT') {
        throw new Error('Invalid FIT file signature.');
    }

    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const dataSize = view.getUint32(4, true);
    const endOffset = Math.min(buffer.byteLength, headerSize + dataSize);

    const defs = new Map<number, FitMesgDef>();
    let offset = headerSize;
    let lastTimestamp = 0;

    let sessionSport = 1;
    let sessionStartMs: number | null = null;
    let sessionElapsed: number | null = null;
    let sessionMoving: number | null = null;
    let sessionDistance: number | null = null;
    let sessionAvgHr: number | null = null;
    let sessionMaxHr: number | null = null;
    let sessionAvgWatts: number | null = null;
    let sessionMaxWatts: number | null = null;
    let sessionAscent: number | null = null;
    let sessionCalories: number | null = null;
    let sessionAvgCadence: number | null = null;

    const laps: ParsedLap[] = [];
    const records: Array<{
        ts: number;
        lat?: number;
        lon?: number;
        alt?: number;
        hr?: number;
        cad?: number;
        watts?: number;
        dist?: number;
        speed?: number;
    }> = [];

    while (offset < endOffset) {
        const recordHeader = buffer[offset++];
        const isCompressedTs = (recordHeader & 0x80) !== 0;

        if (isCompressedTs) {
            const localMesgNum = (recordHeader >> 5) & 0x03;
            const timeOffset = recordHeader & 0x1f;
            lastTimestamp = (lastTimestamp & ~0x1f) + timeOffset + (timeOffset < (lastTimestamp & 0x1f) ? 0x20 : 0);
            const def = defs.get(localMesgNum);
            if (!def) break;
            const totalFieldBytes = def.fields.reduce((s, f) => s + f.size, 0) + def.devFieldBytes;
            if (offset + totalFieldBytes > endOffset) break;
            offset += totalFieldBytes;
            continue;
        }

        const isDefinition = (recordHeader & 0x40) !== 0;
        const hasDevFields = (recordHeader & 0x20) !== 0;
        const localMesgNum = recordHeader & 0x0f;

        if (isDefinition) {
            if (offset + 5 > endOffset) break;
            offset++; // reserved
            const arch = buffer[offset++];
            const littleEndian = arch === 0;
            const globalMesgNum = view.getUint16(offset, littleEndian);
            offset += 2;
            const numFields = buffer[offset++];
            const fields: FitFieldDef[] = [];
            for (let i = 0; i < numFields && offset + 3 <= endOffset; i++) {
                fields.push({
                    num: buffer[offset],
                    size: buffer[offset + 1],
                    baseType: buffer[offset + 2],
                });
                offset += 3;
            }
            let devFieldBytes = 0;
            if (hasDevFields && offset < endOffset) {
                const numDevFields = buffer[offset++];
                for (let i = 0; i < numDevFields && offset + 3 <= endOffset; i++) {
                    devFieldBytes += buffer[offset + 1];
                    offset += 3;
                }
            }
            defs.set(localMesgNum, { globalMesgNum, littleEndian, fields, devFieldBytes });
        } else {
            const def = defs.get(localMesgNum);
            if (!def) break;
            const fieldMap = new Map<number, number>();
            for (const f of def.fields) {
                if (offset + f.size > endOffset) break;
                const val = readFitScalar(view, offset, f.size, f.baseType, def.littleEndian);
                if (val !== null) {
                    fieldMap.set(f.num, val);
                }
                offset += f.size;
            }
            offset += def.devFieldBytes;

            const ts = fieldMap.get(253);
            if (ts != null) lastTimestamp = ts;

            if (def.globalMesgNum === 18) {
                // Session
                if (fieldMap.has(5)) sessionSport = fieldMap.get(5)!;
                if (fieldMap.has(2)) sessionStartMs = FIT_EPOCH_MS + fieldMap.get(2)! * 1000;
                if (fieldMap.has(7)) sessionElapsed = fieldMap.get(7)! / 1000;
                if (fieldMap.has(8)) sessionMoving = fieldMap.get(8)! / 1000;
                if (fieldMap.has(9)) sessionDistance = fieldMap.get(9)! / 100;
                if (fieldMap.has(16)) sessionAvgHr = fieldMap.get(16)!;
                if (fieldMap.has(17)) sessionMaxHr = fieldMap.get(17)!;
                if (fieldMap.has(18)) sessionAvgCadence = fieldMap.get(18)!;
                if (fieldMap.has(20)) sessionAvgWatts = fieldMap.get(20)!;
                if (fieldMap.has(21)) sessionMaxWatts = fieldMap.get(21)!;
                if (fieldMap.has(22)) sessionAscent = fieldMap.get(22)!;
                if (fieldMap.has(11)) sessionCalories = fieldMap.get(11)!;
            } else if (def.globalMesgNum === 19) {
                // Lap
                const lapStart = fieldMap.has(2) ? new Date(FIT_EPOCH_MS + fieldMap.get(2)! * 1000) : new Date(FIT_EPOCH_MS + lastTimestamp * 1000);
                const lapElapsed = (fieldMap.get(7) ?? 0) / 1000;
                const lapMoving = (fieldMap.get(8) ?? fieldMap.get(7) ?? 0) / 1000;
                const lapDist = (fieldMap.get(9) ?? 0) / 100;
                laps.push({
                    index: laps.length + 1,
                    startDate: lapStart,
                    elapsedTime: Math.round(lapElapsed),
                    movingTime: Math.round(lapMoving),
                    distance: lapDist,
                    totalElevationGain: fieldMap.get(21) ?? 0,
                    averageHr: fieldMap.get(15) ?? null,
                    averageWatts: fieldMap.get(19) ?? null,
                    averageSpeed: lapMoving > 0 ? lapDist / lapMoving : null,
                });
            } else if (def.globalMesgNum === 20 && records.length < MAX_ACTIVITY_RECORDS) {
                // Record
                const recTs = fieldMap.get(253) ?? lastTimestamp;
                const latRaw = fieldMap.get(0);
                const lonRaw = fieldMap.get(1);
                const altRaw = fieldMap.get(78) ?? fieldMap.get(2); // enhanced_altitude or altitude
                const speedRaw = fieldMap.get(73) ?? fieldMap.get(6); // enhanced_speed or speed
                records.push({
                    ts: recTs,
                    lat: latRaw != null ? latRaw * FIT_SEMICIRCLE_TO_DEG : undefined,
                    lon: lonRaw != null ? lonRaw * FIT_SEMICIRCLE_TO_DEG : undefined,
                    alt: altRaw != null ? altRaw / 5 - 500 : undefined,
                    hr: fieldMap.get(3),
                    cad: fieldMap.get(4),
                    dist: fieldMap.has(5) ? fieldMap.get(5)! / 100 : undefined,
                    speed: speedRaw != null ? speedRaw / 1000 : undefined,
                    watts: fieldMap.get(7),
                });
            }
        }
    }

    const sportInfo = FIT_SPORT_MAP[sessionSport] ?? { type: 'RUN' as ActivityType, sportType: 'Run' };
    const startMs = sessionStartMs ?? (records.length > 0 ? FIT_EPOCH_MS + records[0].ts * 1000 : Date.now());
    const startTs = records.length > 0 ? records[0].ts : Math.floor((startMs - FIT_EPOCH_MS) / 1000);

    const timeArr: number[] = [];
    const hrArr: number[] = [];
    const wattsArr: number[] = [];
    const altArr: number[] = [];
    const cadArr: number[] = [];
    const velArr: number[] = [];
    const latlngArr: [number, number][] = [];

    let hasHr = false;
    let hasWatts = false;
    let hasAlt = false;
    let hasCad = false;
    let hasLatLng = false;
    let maxSpeed = 0;

    for (const r of records) {
        timeArr.push(Math.max(0, r.ts - startTs));
        if (r.hr != null) { hasHr = true; hrArr.push(r.hr); } else hrArr.push(0);
        if (r.watts != null) { hasWatts = true; wattsArr.push(r.watts); } else wattsArr.push(0);
        if (r.alt != null) { hasAlt = true; altArr.push(Math.round(r.alt * 10) / 10); } else altArr.push(0);
        if (r.cad != null) { hasCad = true; cadArr.push(r.cad); } else cadArr.push(0);
        const sp = r.speed ?? 0;
        velArr.push(Math.round(sp * 100) / 100);
        if (sp > maxSpeed && sp < 35) maxSpeed = sp;
        if (r.lat != null && r.lon != null) { hasLatLng = true; latlngArr.push([r.lat, r.lon]); }
    }

    const fallbackElapsed = records.length >= 2 ? Math.max(1, records[records.length - 1].ts - records[0].ts) : 1;
    const elapsedTime = Math.max(1, Math.round(sessionElapsed ?? fallbackElapsed));
    const movingTime = Math.max(1, Math.round(sessionMoving ?? elapsedTime));
    const lastDist = records.length > 0 ? (records[records.length - 1].dist ?? 0) : 0;
    const distance = Math.round((sessionDistance ?? lastDist) * 10) / 10;

    return {
        format: 'FIT',
        name: fallbackName,
        type: sportInfo.type,
        sportType: sportInfo.sportType,
        startDate: new Date(startMs),
        distance,
        movingTime,
        elapsedTime,
        averageSpeed: movingTime > 0 ? distance / movingTime : 0,
        maxSpeed,
        averageHr: sessionAvgHr,
        maxHr: sessionMaxHr,
        averageCadence: sessionAvgCadence != null
            ? (sportInfo.type === 'RUN' ? sessionAvgCadence * 2 : sessionAvgCadence)
            : null,
        averageWatts: sessionAvgWatts,
        maxWatts: sessionMaxWatts,
        totalElevation: sessionAscent ?? 0,
        calories: sessionCalories,
        streams: {
            time: timeArr,
            velocity_smooth: velArr,
            ...(hasHr ? { heartrate: hrArr } : {}),
            ...(hasWatts ? { watts: wattsArr } : {}),
            ...(hasAlt ? { altitude: altArr } : {}),
            ...(hasCad ? { cadence: cadArr } : {}),
            ...(hasLatLng ? { latlng: latlngArr } : {}),
        },
        laps,
    };
}

export function parseActivityFile(filename: string, bytes: Uint8Array): ParsedActivityFile {
    if (bytes.byteLength === 0) {
        throw new Error('Uploaded file is empty.');
    }
    if (bytes.byteLength > MAX_ACTIVITY_FILE_BYTES) {
        throw new Error('File exceeds the 20 MB maximum size limit.');
    }

    const lower = filename.toLowerCase();
    const baseName = filename.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Uploaded Activity';

    if (lower.endsWith('.fit')) {
        return parseFitBuffer(bytes, baseName);
    }
    const text = new TextDecoder('utf-8').decode(bytes);
    if (lower.endsWith('.gpx')) {
        return parseGpxContent(text, baseName);
    }
    if (lower.endsWith('.tcx')) {
        return parseTcxContent(text, baseName);
    }
    throw new Error('Unsupported file format. Please upload a .FIT, .GPX, or .TCX file.');
}
