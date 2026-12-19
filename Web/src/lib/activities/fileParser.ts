import type { ActivityType } from '@/generated/prisma/browser';
import { computeFitCrc } from '../fit-crc';
import { decodeXmlEntities } from '../xml-entities';
import { normalizeActivitySport } from '@/lib/activities/sport';

export const MAX_ACTIVITY_FILE_BYTES = 20 * 1024 * 1024; // 20 MB
export const MAX_ACTIVITY_RECORDS = 100_000;
export const MAX_ACTIVITY_LAPS = 1_000;
const MAX_ACTIVITY_NAME_LEN = 140;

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

function clampName(raw: string | null | undefined, fallback: string): string {
    const cleaned = (raw ?? '').replace(/\s+/g, ' ').trim();
    return (cleaned || fallback).slice(0, MAX_ACTIVITY_NAME_LEN);
}

function validLat(val: number | null | undefined): number | undefined {
    return typeof val === 'number' && Number.isFinite(val) && val >= -90 && val <= 90 ? val : undefined;
}

function validLon(val: number | null | undefined): number | undefined {
    return typeof val === 'number' && Number.isFinite(val) && val >= -180 && val <= 180 ? val : undefined;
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
    const trimmed = raw?.trim();
    if (trimmed) {
        return normalizeActivitySport(trimmed, { type: 'OTHER', sportType: trimmed.slice(0, 40) });
    }
    return { type: 'RUN', sportType: 'Run' };
}

function assertSafeXml(xml: string): void {
    if (/<!\s*(ENTITY|DOCTYPE)/i.test(xml)) {
        throw new Error('XML files containing DOCTYPE or ENTITY declarations are rejected for security.');
    }
}

function isTagNameChar(ch: string): boolean {
    const code = ch.charCodeAt(0);
    return (
        (code >= 48 && code <= 57) || // 0-9
        (code >= 65 && code <= 90) || // A-Z
        (code >= 97 && code <= 122) || // a-z
        code === 95 || // _
        code === 45 || // -
        code === 58 // :
    );
}

/**
 * Linear-time O(N) XML element scanner supporting optional namespace prefixes
 * (e.g. <tcx:Trackpoint>, <gpx:trkpt>) without catastrophic regex backtracking.
 */
function* iterateXmlElements(
    xml: string,
    localTagName: string,
    maxCount: number,
    rejectOverflow = false,
): Generator<{ attrs: string; body: string }> {
    // Lowercase only ASCII markup. Unicode case expansion can shift offsets into the original text.
    const lowerXml = xml.includes('İ') ? xml.replace(/İ/g, 'i').toLowerCase() : xml.toLowerCase();
    const targetLower = localTagName.toLowerCase();
    const len = lowerXml.length;
    let pos = 0;
    let yielded = 0;
    const missingCloseTags = new Set<string>();

    while (pos < len && (rejectOverflow || yielded < maxCount)) {
        const lt = lowerXml.indexOf('<', pos);
        if (lt === -1) break;

        // Skip comments cleanly so tags inside comments are never parsed
        if (lowerXml.startsWith('<!--', lt)) {
            const commentEnd = lowerXml.indexOf('-->', lt + 4);
            pos = commentEnd === -1 ? len : commentEnd + 3;
            continue;
        }
        // Skip CDATA blocks cleanly
        if (lowerXml.startsWith('<![cdata[', lt)) {
            const cdataEnd = lowerXml.indexOf(']]>', lt + 9);
            pos = cdataEnd === -1 ? len : cdataEnd + 3;
            continue;
        }
        // Skip closing tags, declarations, processing instructions
        const nextCh = lowerXml[lt + 1];
        if (!nextCh || nextCh === '/' || nextCh === '!' || nextCh === '?') {
            pos = lt + 1;
            continue;
        }

        // Read opening tag name
        let nameEnd = lt + 1;
        while (nameEnd < len && isTagNameChar(lowerXml[nameEnd])) {
            nameEnd++;
        }
        const fullName = lowerXml.slice(lt + 1, nameEnd);
        const colonIdx = fullName.lastIndexOf(':');
        const localName = colonIdx >= 0 ? fullName.slice(colonIdx + 1) : fullName;

        // Tag name must be followed by whitespace, '>', or '/'
        const boundaryCh = lowerXml[nameEnd];
        if (
            localName !== targetLower ||
            (boundaryCh !== '>' && boundaryCh !== '/' && boundaryCh !== ' ' && boundaryCh !== '\t' && boundaryCh !== '\n' && boundaryCh !== '\r')
        ) {
            pos = Math.max(nameEnd, lt + 1);
            continue;
        }

        const gt = lowerXml.indexOf('>', nameEnd);
        if (gt === -1) break;

        // Self-closing tag
        if (lowerXml[gt - 1] === '/') {
            pos = gt + 1;
            continue;
        }

        const attrs = xml.slice(nameEnd, gt);
        const closeNeedle = `</${fullName}>`;
        if (missingCloseTags.has(fullName)) {
            pos = gt + 1;
            continue;
        }
        const closeIdx = lowerXml.indexOf(closeNeedle, gt + 1);
        if (closeIdx === -1) {
            missingCloseTags.add(fullName);
            pos = gt + 1;
            continue;
        }

        if (yielded === maxCount) throw new Error(`Activity exceeds the ${maxCount} ${localTagName} limit.`);
        const body = xml.slice(gt + 1, closeIdx);
        yielded++;
        yield { attrs, body };
        pos = closeIdx + closeNeedle.length;
    }
}

function stripCdata(text: string, decode = false): string {
    const plain = (value: string) => decode ? decodeXmlEntities(value) : value;
    const openMarker = '<![CDATA[';
    const closeMarker = ']]>';
    let pos = 0;
    let out = '';
    while (pos < text.length) {
        const start = text.indexOf(openMarker, pos);
        if (start === -1) {
            out += plain(text.slice(pos));
            break;
        }
        const contentStart = start + openMarker.length;
        const end = text.indexOf(closeMarker, contentStart);
        if (end === -1) {
            out += plain(text.slice(pos));
            break;
        }
        out += plain(text.slice(pos, start)) + text.slice(contentStart, end);
        pos = end + closeMarker.length;
    }
    return out;
}

function stripTrackElements(lapBody: string): string {
    // ASCII-only lowercasing preserves 1:1 UTF-16 code-unit indices (avoids Unicode expansion like 'İ')
    const lower = lapBody.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
    let pos = 0;
    let out = '';
    const missingCloseTags = new Set<string>();

    while (pos < lapBody.length) {
        const lt = lower.indexOf('<', pos);
        if (lt === -1) {
            out += lapBody.slice(pos);
            break;
        }
        let nameEnd = lt + 1;
        while (nameEnd < lower.length && /[a-z0-9_:-]/.test(lower[nameEnd])) {
            nameEnd++;
        }
        const fullName = lower.slice(lt + 1, nameEnd);
        const colonIdx = fullName.indexOf(':');
        const localName = colonIdx === -1 ? fullName : fullName.slice(colonIdx + 1);
        const nextCh = lower[nameEnd] ?? '';
        const isTrackOpen = localName === 'track' && (nextCh === '>' || nextCh === '/' || /\s/.test(nextCh));

        if (!isTrackOpen) {
            out += lapBody.slice(pos, lt + 1);
            pos = lt + 1;
            continue;
        }

        const gt = lower.indexOf('>', nameEnd);
        if (gt === -1) {
            out += lapBody.slice(pos);
            break;
        }

        if (lower[gt - 1] === '/') {
            out += lapBody.slice(pos, lt);
            pos = gt + 1;
            continue;
        }

        if (missingCloseTags.has(fullName)) {
            out += lapBody.slice(pos, gt + 1);
            pos = gt + 1;
            continue;
        }

        const closePrefix = `</${fullName}`;
        let searchFrom = gt + 1;
        let closeEnd = -1;
        while (searchFrom < lower.length) {
            const closeIdx = lower.indexOf(closePrefix, searchFrom);
            if (closeIdx === -1) {
                break;
            }
            let afterClose = closeIdx + closePrefix.length;
            while (afterClose < lower.length && /\s/.test(lower[afterClose])) {
                afterClose++;
            }
            if (lower[afterClose] === '>') {
                closeEnd = afterClose + 1;
                break;
            }
            searchFrom = closeIdx + closePrefix.length;
        }

        if (closeEnd === -1) {
            missingCloseTags.add(fullName);
            if (missingCloseTags.size >= 8) {
                out += lapBody.slice(pos);
                break;
            }
            out += lapBody.slice(pos, gt + 1);
            pos = gt + 1;
            continue;
        }

        out += lapBody.slice(pos, lt);
        pos = closeEnd;
    }

    return out;
}

function extractTagText(block: string, tagName: string): string | null {
    for (const el of iterateXmlElements(block, tagName, 1)) {
        const text = stripCdata(el.body, tagName === 'name' || tagName === 'Notes').trim();
        return text.length > 0 ? text : null;
    }
    return null;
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

function extractAttr(attrs: string, attrName: string): string | null {
    const re = new RegExp(`(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
    const m = attrs.match(re);
    return m ? (m[1] ?? m[2] ?? null) : null;
}

function buildSummaryFromLaps(params: {
    format: 'TCX';
    name: string;
    sportHint: string | null;
    laps: ParsedLap[];
}): ParsedActivityFile {
    const { format, name, sportHint, laps } = params;
    const { type, sportType } = normalizeSportType(sportHint);

    const startDate = laps[0].startDate;
    const totalElapsed = laps.reduce((s, l) => s + Math.max(0, l.elapsedTime), 0);
    const totalMoving = laps.reduce((s, l) => s + Math.max(0, l.movingTime), 0);
    const totalDistance = Math.round(laps.reduce((s, l) => s + Math.max(0, l.distance), 0) * 10) / 10;
    const totalElevation = Math.round(laps.reduce((s, l) => s + Math.max(0, l.totalElevationGain), 0) * 10) / 10;

    let hrWeightedSum = 0;
    let hrWeightTotal = 0;
    let maxHr: number | null = null;
    let wattsWeightedSum = 0;
    let wattsWeightTotal = 0;
    let maxWatts: number | null = null;

    for (const lap of laps) {
        const weight = Math.max(1, lap.movingTime || lap.elapsedTime);
        if (lap.averageHr != null && lap.averageHr > 20 && lap.averageHr < 240) {
            hrWeightedSum += lap.averageHr * weight;
            hrWeightTotal += weight;
            const roundedHr = Math.round(lap.averageHr);
            if (maxHr === null || roundedHr > maxHr) maxHr = roundedHr;
        }
        if (lap.averageWatts != null && lap.averageWatts >= 0 && lap.averageWatts < 3000) {
            wattsWeightedSum += lap.averageWatts * weight;
            wattsWeightTotal += weight;
            if (maxWatts === null || lap.averageWatts > maxWatts) maxWatts = lap.averageWatts;
        }
    }

    const elapsedTime = Math.max(1, Math.round(totalElapsed));
    const movingTime = Math.max(1, Math.round(totalMoving > 0 ? totalMoving : elapsedTime));

    return {
        format,
        name: clampName(name, `${sportType} Upload`),
        type,
        sportType,
        startDate,
        distance: totalDistance,
        movingTime,
        elapsedTime,
        averageSpeed: movingTime > 0 ? totalDistance / movingTime : 0,
        maxSpeed: 0,
        averageHr: hrWeightTotal > 0 ? Math.round((hrWeightedSum / hrWeightTotal) * 10) / 10 : null,
        maxHr,
        averageCadence: null,
        averageWatts: wattsWeightTotal > 0 ? Math.round((wattsWeightedSum / wattsWeightTotal) * 10) / 10 : null,
        maxWatts,
        totalElevation,
        calories: null,
        streams: { time: [] },
        laps,
    };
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
        if (format === 'TCX' && laps.length > 0) {
            return buildSummaryFromLaps({ format, name, sportHint, laps });
        }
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
            const roundedHr = Math.round(p.hr);
            if (maxHr === null || roundedHr > maxHr) maxHr = roundedHr;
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
        name: clampName(name, `${sportType} Upload`),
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
    let trkBody: string | null = null;
    for (const { body } of iterateXmlElements(xml, 'trk', 1)) {
        trkBody = body;
    }
    const trackName = (trkBody ? extractTagText(trkBody, 'name') : null) || extractTagText(xml, 'name') || fallbackName;
    const sportHint = trkBody ? extractTagText(trkBody, 'type') : extractTagText(xml, 'type');

    const points: Array<{
        timeMs: number;
        lat?: number;
        lon?: number;
        ele?: number;
        hr?: number;
        watts?: number;
        cad?: number;
    }> = [];

    for (const { attrs, body } of iterateXmlElements(xml, 'trkpt', MAX_ACTIVITY_RECORDS, true)) {
        const latRaw = extractAttr(attrs, 'lat');
        const lonRaw = extractAttr(attrs, 'lon');
        const timeStr = extractTagText(body, 'time');
        const timeMs = timeStr ? Date.parse(timeStr) : NaN;
        if (!Number.isFinite(timeMs)) continue;

        points.push({
            timeMs,
            lat: latRaw !== null ? validLat(Number(latRaw)) : undefined,
            lon: lonRaw !== null ? validLon(Number(lonRaw)) : undefined,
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
    let sportHint: string | null = null;
    for (const { attrs } of iterateXmlElements(xml, 'Activity', 1)) {
        sportHint = extractAttr(attrs, 'Sport');
    }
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

    for (const { body } of iterateXmlElements(xml, 'Trackpoint', MAX_ACTIVITY_RECORDS, true)) {
        const timeStr = extractTagText(body, 'Time');
        const timeMs = timeStr ? Date.parse(timeStr) : NaN;
        if (!Number.isFinite(timeMs)) continue;

        points.push({
            timeMs,
            lat: validLat(parseNumberTag(body, 'LatitudeDegrees')),
            lon: validLon(parseNumberTag(body, 'LongitudeDegrees')),
            ele: parseNumberTag(body, 'AltitudeMeters') ?? undefined,
            dist: parseNumberTag(body, 'DistanceMeters') ?? undefined,
            hr: extractNestedTagNumber(body, 'HeartRateBpm', 'Value') ?? undefined,
            watts: parseNumberTag(body, 'Watts') ?? undefined,
            cad: parseNumberTag(body, 'Cadence') ?? parseNumberTag(body, 'RunCadence') ?? undefined,
        });
    }

    const laps: ParsedLap[] = [];
    for (const { attrs, body: lapBody } of iterateXmlElements(xml, 'Lap', MAX_ACTIVITY_LAPS, true)) {
        const startStr = extractAttr(attrs, 'StartTime');
        const startDate = startStr ? new Date(startStr) : new Date(NaN);
        // Strip <Track>...</Track> (including optional namespace prefixes) so we read
        // lap-level DistanceMeters from the header AND lap-level Extensions/AvgWatts after </Track>.
        const lapWithoutTracks = stripTrackElements(lapBody);
        const totalTime = parseNumberTag(lapWithoutTracks, 'TotalTimeSeconds') ?? 0;
        const dist = parseNumberTag(lapWithoutTracks, 'DistanceMeters') ?? 0;
        const avgHr = extractNestedTagNumber(lapWithoutTracks, 'AverageHeartRateBpm', 'Value');
        const avgWatts = parseNumberTag(lapWithoutTracks, 'AvgWatts');
        if (Number.isNaN(startDate.getTime())) throw new Error('Invalid TCX lap start time.');
        if (totalTime < 0 || dist < 0) throw new Error('Invalid TCX lap duration or distance.');

        laps.push({
            index: laps.length + 1,
            startDate,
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
    totalFieldBytes: number;
    devFieldBytes: number;
}

function readFitScalar(view: DataView, offset: number, size: number, baseType: number, le: boolean): number | null {
    const bt = baseType & 0x1f;
    try {
        if ((bt === 0 || bt === 2) && size >= 1) {
            // enum / uint8 (invalid sentinel: 0xff)
            const v = view.getUint8(offset);
            return v === 0xff ? null : v;
        }
        if (bt === 10 && size >= 1) {
            // uint8z (invalid sentinel: 0x00)
            const v = view.getUint8(offset);
            return v === 0 ? null : v;
        }
        if (bt === 1 && size >= 1) {
            const v = view.getInt8(offset);
            return v === 0x7f ? null : v;
        }
        if (bt === 3 && size >= 2) {
            const v = view.getInt16(offset, le);
            return v === 0x7fff ? null : v;
        }
        if (bt === 4 && size >= 2) {
            // uint16 (invalid sentinel: 0xffff)
            const v = view.getUint16(offset, le);
            return v === 0xffff ? null : v;
        }
        if (bt === 11 && size >= 2) {
            // uint16z (invalid sentinel: 0x0000)
            const v = view.getUint16(offset, le);
            return v === 0 ? null : v;
        }
        if (bt === 5 && size >= 4) {
            const v = view.getInt32(offset, le);
            return v === 0x7fffffff ? null : v;
        }
        if (bt === 6 && size >= 4) {
            // uint32 (invalid sentinel: 0xffffffff)
            const v = view.getUint32(offset, le);
            return v === 0xffffffff ? null : v;
        }
        if (bt === 12 && size >= 4) {
            // uint32z (invalid sentinel: 0x00000000)
            const v = view.getUint32(offset, le);
            return v === 0 ? null : v;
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
    const endOffset = headerSize + dataSize;
    if (endOffset + 2 !== buffer.byteLength) throw new Error('Invalid FIT file length.');
    // A 14-byte header may use zero in lieu of a header CRC. The trailing file CRC is mandatory.
    if (headerSize === 14 && view.getUint16(12, true) !== 0 && computeFitCrc(buffer, 0, 14) !== 0) {
        throw new Error('Invalid FIT header CRC.');
    }
    if (computeFitCrc(buffer) !== 0) throw new Error('Invalid FIT file CRC.');

    const defs = new Map<number, FitMesgDef>();
    let offset = headerSize;
    let lastTimestamp: number | undefined;

    let hasSession = false;
    let sessionSport: number | null = null;
    let sessionSubSport: number | null = null;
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

    const handleDataMessage = (def: FitMesgDef, fieldMap: Map<number, number>) => {
        const ts = fieldMap.get(253);
        if (ts != null) lastTimestamp = ts;

        if (def.globalMesgNum === 18) {
            // Session
            hasSession = true;
            if (fieldMap.has(5)) sessionSport = fieldMap.get(5)!;
            if (fieldMap.has(6)) sessionSubSport = fieldMap.get(6)!;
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
            if (laps.length >= MAX_ACTIVITY_LAPS) throw new Error('FIT lap limit exceeded.');
            // Lap
            const lapTimestamp = fieldMap.get(2) ?? lastTimestamp;
            if (lapTimestamp == null) throw new Error('FIT lap has no timestamp.');
            const lapStart = new Date(FIT_EPOCH_MS + lapTimestamp * 1000);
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
            if (recTs == null) throw new Error('FIT record has no timestamp.');
            const latRaw = fieldMap.get(0);
            const lonRaw = fieldMap.get(1);
            const altRaw = fieldMap.get(78) ?? fieldMap.get(2); // enhanced_altitude or altitude
            const speedRaw = fieldMap.get(73) ?? fieldMap.get(6); // enhanced_speed or speed
            records.push({
                ts: recTs,
                lat: latRaw != null ? validLat(latRaw * FIT_SEMICIRCLE_TO_DEG) : undefined,
                lon: lonRaw != null ? validLon(lonRaw * FIT_SEMICIRCLE_TO_DEG) : undefined,
                alt: altRaw != null ? altRaw / 5 - 500 : undefined,
                hr: fieldMap.get(3),
                cad: fieldMap.get(4),
                dist: fieldMap.has(5) ? fieldMap.get(5)! / 100 : undefined,
                speed: speedRaw != null ? speedRaw / 1000 : undefined,
                watts: fieldMap.get(7),
            });
        }
    };

    while (offset < endOffset) {
        const recordHeader = buffer[offset++];
        const isCompressedTs = (recordHeader & 0x80) !== 0;

        if (isCompressedTs) {
            const localMesgNum = (recordHeader >> 5) & 0x03;
            const timeOffset = recordHeader & 0x1f;
            if (lastTimestamp == null) throw new Error('FIT compressed timestamp has no reference.');
            lastTimestamp = (lastTimestamp & ~0x1f) + timeOffset + (timeOffset < (lastTimestamp & 0x1f) ? 0x20 : 0);
            const def = defs.get(localMesgNum);
            if (!def) throw new Error('Invalid FIT message.');
            if (offset + def.totalFieldBytes + def.devFieldBytes > endOffset) throw new Error('Invalid FIT message.');

            if (def.globalMesgNum === 20 && records.length >= MAX_ACTIVITY_RECORDS) {
                throw new Error('FIT record limit exceeded.');
            }

            const fieldMap = new Map<number, number>();
            for (const f of def.fields) {
                const val = readFitScalar(view, offset, f.size, f.baseType, def.littleEndian);
                if (val !== null) {
                    fieldMap.set(f.num, val);
                }
                offset += f.size;
            }
            offset += def.devFieldBytes;
            if (!fieldMap.has(253)) {
                fieldMap.set(253, lastTimestamp);
            }
            handleDataMessage(def, fieldMap);
            continue;
        }

        const isDefinition = (recordHeader & 0x40) !== 0;
        const hasDevFields = (recordHeader & 0x20) !== 0;
        const localMesgNum = recordHeader & 0x0f;

        if (isDefinition) {
            if (offset + 5 > endOffset) throw new Error('Invalid FIT message.');
            offset++; // reserved
            const arch = buffer[offset++];
            const littleEndian = arch === 0;
            const globalMesgNum = view.getUint16(offset, littleEndian);
            offset += 2;
            const numFields = buffer[offset++];
            if (offset + numFields * 3 > endOffset) throw new Error('Invalid FIT message.');

            const fields: FitFieldDef[] = [];
            let totalFieldBytes = 0;
            for (let i = 0; i < numFields; i++) {
                const size = buffer[offset + 1];
                fields.push({
                    num: buffer[offset],
                    size,
                    baseType: buffer[offset + 2],
                });
                totalFieldBytes += size;
                offset += 3;
            }
            let devFieldBytes = 0;
            if (hasDevFields) {
                if (offset >= endOffset) throw new Error('Invalid FIT message.');
                const numDevFields = buffer[offset++];
                if (offset + numDevFields * 3 > endOffset) throw new Error('Invalid FIT message.');
                for (let i = 0; i < numDevFields; i++) {
                    devFieldBytes += buffer[offset + 1];
                    offset += 3;
                }
            }
            defs.set(localMesgNum, { globalMesgNum, littleEndian, fields, totalFieldBytes, devFieldBytes });
        } else {
            const def = defs.get(localMesgNum);
            if (!def) throw new Error('Invalid FIT message.');
            if (offset + def.totalFieldBytes + def.devFieldBytes > endOffset) throw new Error('Invalid FIT message.');

            if (def.globalMesgNum === 20 && records.length >= MAX_ACTIVITY_RECORDS) {
                throw new Error('FIT record limit exceeded.');
            }

            const fieldMap = new Map<number, number>();
            for (const f of def.fields) {
                const val = readFitScalar(view, offset, f.size, f.baseType, def.littleEndian);
                if (val !== null) {
                    fieldMap.set(f.num, val);
                }
                offset += f.size;
            }
            offset += def.devFieldBytes;
            handleDataMessage(def, fieldMap);
        }
    }

    if (!hasSession && records.length === 0 && laps.length === 0) {
        throw new Error('No activity data found in FIT file.');
    }

    const sportInfo =
        sessionSport === 2 && (sessionSubSport === 58 || sessionSubSport === 6)
            ? { type: 'VIRTUAL_RIDE' as ActivityType, sportType: 'VirtualRide' }
            : sessionSport !== null
                ? (FIT_SPORT_MAP[sessionSport] ?? { type: 'OTHER' as ActivityType, sportType: 'Other' })
                : { type: 'RUN' as ActivityType, sportType: 'Run' };

    const startMs =
        sessionStartMs ??
        (records.length > 0 ? FIT_EPOCH_MS + records[0].ts * 1000 : laps[0]?.startDate.getTime());
    if (startMs == null) throw new Error('Missing FIT activity start time.');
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

    let hrSum = 0;
    let hrCount = 0;
    let recMaxHr: number | null = null;
    let wattsSum = 0;
    let wattsCount = 0;
    let recMaxWatts: number | null = null;
    let cadSum = 0;
    let cadCount = 0;
    let recAscent = 0;
    let prevAlt: number | null = null;

    for (const r of records) {
        timeArr.push(Math.max(0, r.ts - startTs));
        if (r.hr != null) {
            hasHr = true;
            hrArr.push(r.hr);
            if (r.hr > 20 && r.hr < 240) {
                hrSum += r.hr;
                hrCount++;
                if (recMaxHr === null || r.hr > recMaxHr) recMaxHr = r.hr;
            }
        } else {
            hrArr.push(0);
        }
        if (r.watts != null) {
            hasWatts = true;
            wattsArr.push(r.watts);
            if (r.watts >= 0 && r.watts < 3000) {
                wattsSum += r.watts;
                wattsCount++;
                if (recMaxWatts === null || r.watts > recMaxWatts) recMaxWatts = r.watts;
            }
        } else {
            wattsArr.push(0);
        }
        if (r.alt != null) {
            hasAlt = true;
            altArr.push(Math.round(r.alt * 10) / 10);
            if (prevAlt !== null) {
                const gain = r.alt - prevAlt;
                if (gain > 0.3 && gain < 50) recAscent += gain;
            }
            prevAlt = r.alt;
        } else {
            altArr.push(0);
        }
        if (r.cad != null) {
            hasCad = true;
            cadArr.push(r.cad);
            if (r.cad > 0) {
                cadSum += r.cad;
                cadCount++;
            }
        } else {
            cadArr.push(0);
        }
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

    const fallbackAvgHr = hrCount > 0 ? Math.round((hrSum / hrCount) * 10) / 10 : null;
    const fallbackAvgWatts = wattsCount > 0 ? Math.round((wattsSum / wattsCount) * 10) / 10 : null;
    const fallbackAvgCad = cadCount > 0 ? Math.round((cadSum / cadCount) * 10) / 10 : null;
    const rawAvgCadence = sessionAvgCadence ?? fallbackAvgCad;

    return {
        format: 'FIT',
        name: clampName(fallbackName, `${sportInfo.sportType} Upload`),
        type: sportInfo.type,
        sportType: sportInfo.sportType,
        startDate: new Date(startMs),
        distance,
        movingTime,
        elapsedTime,
        averageSpeed: movingTime > 0 ? distance / movingTime : 0,
        maxSpeed,
        averageHr: sessionAvgHr ?? fallbackAvgHr,
        maxHr: sessionMaxHr ?? recMaxHr,
        averageCadence: rawAvgCadence != null
            ? (sportInfo.type === 'RUN' ? rawAvgCadence * 2 : rawAvgCadence)
            : null,
        averageWatts: sessionAvgWatts ?? fallbackAvgWatts,
        maxWatts: sessionMaxWatts ?? recMaxWatts,
        totalElevation: sessionAscent ?? Math.round(recAscent * 10) / 10,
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
    const baseName = clampName(filename.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '), 'Uploaded Activity');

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
