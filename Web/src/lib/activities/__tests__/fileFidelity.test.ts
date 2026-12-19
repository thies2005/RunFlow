import { buildActivityGpx } from '@/lib/strava/gpx';
import { exportWorkoutFit } from '@/lib/plans/fit-export';
import { MAX_ACTIVITY_FILE_BYTES, parseActivityFile, parseGpxContent, parseTcxContent } from '../fileParser';

// Independent bit-at-a-time CRC-16/ARC implementation, without the writer's lookup table.
function crc(bytes: Uint8Array) {
    let value = 0;
    for (const byte of bytes) {
        value ^= byte;
        for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xa001 : 0);
    }
    return value;
}

function activityFit(timestampField = 253) {
    // Little-endian record definition, timestamp, distance in cm, heart rate.
    const records = Buffer.alloc(20);
    for (const i of [0, 1]) {
        records.writeUInt32LE(1_160_000_000 + i * 30, i * 10 + 1);
        records.writeUInt32LE(i * 12000, i * 10 + 5);
        records[i * 10 + 9] = 140 + i * 10;
    }
    const data = Buffer.concat([Buffer.from([64, 0, 0, 20, 0, 3, timestampField, 4, 134, 5, 4, 134, 3, 1, 2]), records]);
    const file = Buffer.alloc(12 + data.length + 2);
    file[0] = 12;
    file[1] = 16;
    file.writeUInt32LE(data.length, 4);
    file.write('.FIT', 8);
    data.copy(file, 12);
    file.writeUInt16LE(crc(file.subarray(0, -2)), file.length - 2);
    return file;
}

describe('activity file fidelity', () => {
    it('reads independently encoded FIT records', () => {
        expect(parseActivityFile('track.fit', activityFit())).toMatchObject({
            distance: 120, averageHr: 145, elapsedTime: 30, streams: { time: [0, 30], heartrate: [140, 150] },
        });
    });

    it('does not invent the FIT epoch for undated records with a valid CRC', () => {
        expect(() => parseActivityFile('track.fit', activityFit(42))).toThrow(/timestamp/);
    });

    it('rejects a truncated FIT even when a complete record remains', () => {
        expect(() => parseActivityFile('track.fit', activityFit().subarray(0, -5))).toThrow(/FIT/);
    });

    it('rejects a damaged FIT before returning plausible but incorrect measurements', () => {
        const bytes = activityFit();
        bytes[bytes.length - 3] ^= 1;
        expect(() => parseActivityFile('track.fit', bytes)).toThrow(/CRC/);
    });

    it('independently reads a calendar FIT workout and distinguishes it from an activity', () => {
        const file = exportWorkoutFit({ name: 'Hill reps', type: 'RIDE', targetDuration: 300, targetFtpPercent: 90 }, 250);
        expect(crc(file.subarray(0, 14))).toBe(0);
        expect(crc(file)).toBe(0);
        const view = Buffer.from(file);
        // Current writer's three definitions precede file_id, workout and workout_step respectively.
        expect(view[14 + 21 + 1]).toBe(5);
        const workout = 14 + 21 + 14 + 18;
        expect(view[workout + 1]).toBe(2);
        expect(view.toString('utf8', workout + 8, workout + 17)).toBe('Hill reps');
        const step = workout + 24 + 33;
        expect(view.readUInt32LE(step + 20)).toBe(300000);
        expect(view[step + 24]).toBe(4);
        expect(view.readUInt32LE(step + 29)).toBe(1225);
        expect(view.readUInt32LE(step + 33)).toBe(1225);
        expect(() => parseActivityFile('workout.fit', file)).toThrow(/no activity data/i);
    });

    it.each(['fit', 'gpx', 'tcx'])('refuses oversized %s before decoding', extension => {
        expect(() => parseActivityFile('track.' + extension, new Uint8Array(MAX_ACTIVITY_FILE_BYTES + 1))).toThrow(/20 MB/);
    });

    it('preserves escaped GPX text, timestamps and sensors through an independent XML reader and reimport', () => {
        const name = 'İstanbul & <Hill> "A"';
        const xml = buildActivityGpx({ name, type: 'RUN', startDate: new Date('2026-12-01T10:00:00Z'), movingTime: 30,
            streams: { time: [0, 30], latlng: [[51, 0], [51.001, 0]], heartrate: [140, 150], cadence: [80, 85] } })!;
        const doc = new DOMParser().parseFromString(xml, 'application/xml');
        expect(doc.getElementsByTagName('name')[0].textContent).toBe(name);
        expect(doc.getElementsByTagName('trkpt').length).toBe(2);
        expect(parseGpxContent(xml)).toMatchObject({ name, type: 'RUN', elapsedTime: 30, streams: { heartrate: [140, 150], cadence: [80, 85] } });
    });

    it('never dates a malformed summary-only TCX lap at the current time', () => {
        expect(() => parseTcxContent('<Activity><Lap StartTime="invalid"><TotalTimeSeconds>120</TotalTimeSeconds></Lap></Activity>')).toThrow();
    });

    it('refuses a partial TCX import above the lap limit', () => {
        const lap = '<Lap StartTime="2026-12-01T10:00:00Z"><TotalTimeSeconds>5</TotalTimeSeconds></Lap>';
        expect(() => parseTcxContent('<Activity>' + lap.repeat(1001) + '</Activity>')).toThrow(/limit/);
    });
});
