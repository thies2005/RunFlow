import { parseGpxContent, parseTcxContent, parseActivityFile } from '../fileParser';

describe('zero-dependency activity file parser', () => {
    it('rejects XML files containing DOCTYPE or ENTITY declarations (XXE protection)', () => {
        const malicious = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><gpx></gpx>`;
        expect(() => parseGpxContent(malicious)).toThrow(/security/i);
        expect(() => parseTcxContent(malicious)).toThrow(/security/i);
    });

    it('parses GPX trackpoints with HR, elevation, and distance', () => {
        const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1">
  <trk>
    <name>Morning 5K</name>
    <type>running</type>
    <trkseg>
      <trkpt lat="46.7700" lon="23.5900">
        <ele>340</ele>
        <time>2026-12-10T07:00:00Z</time>
        <extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>145</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions>
      </trkpt>
      <trkpt lat="46.7710" lon="23.5900">
        <ele>345</ele>
        <time>2026-12-10T07:00:30Z</time>
        <extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>155</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions>
      </trkpt>
    </trkseg>
  </trk>
</gpx>`;

        const parsed = parseGpxContent(gpx);
        expect(parsed.format).toBe('GPX');
        expect(parsed.name).toBe('Morning 5K');
        expect(parsed.type).toBe('RUN');
        expect(parsed.distance).toBeGreaterThan(100);
        expect(parsed.elapsedTime).toBe(30);
        expect(parsed.averageHr).toBe(150);
        expect(parsed.maxHr).toBe(155);
        expect(parsed.totalElevation).toBe(5);
    });

    it('parses TCX activities with laps and power', () => {
        const tcx = `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase>
  <Activities>
    <Activity Sport="Biking">
      <Notes>Zwift Sweet Spot</Notes>
      <Lap StartTime="2026-12-10T08:00:00Z">
        <TotalTimeSeconds>60</TotalTimeSeconds>
        <DistanceMeters>500</DistanceMeters>
        <AverageHeartRateBpm><Value>160</Value></AverageHeartRateBpm>
        <Track>
          <Trackpoint>
            <Time>2026-12-10T08:00:00Z</Time>
            <DistanceMeters>0</DistanceMeters>
            <HeartRateBpm><Value>155</Value></HeartRateBpm>
            <Extensions><TPX><Watts>240</Watts></TPX></Extensions>
          </Trackpoint>
          <Trackpoint>
            <Time>2026-12-10T08:01:00Z</Time>
            <DistanceMeters>500</DistanceMeters>
            <HeartRateBpm><Value>165</Value></HeartRateBpm>
            <Extensions><TPX><Watts>260</Watts></TPX></Extensions>
          </Trackpoint>
        </Track>
      </Lap>
    </Activity>
  </Activities>
</TrainingCenterDatabase>`;

        const parsed = parseTcxContent(tcx);
        expect(parsed.format).toBe('TCX');
        expect(parsed.type).toBe('RIDE');
        expect(parsed.distance).toBe(500);
        expect(parsed.averageWatts).toBe(250);
        expect(parsed.laps).toHaveLength(1);
        expect(parsed.laps[0].averageHr).toBe(160);
    });

    it('rejects unsupported file extensions and malformed FIT buffers', () => {
        expect(() => parseActivityFile('notes.txt', new Uint8Array([1, 2, 3]))).toThrow(/unsupported/i);
        expect(() => parseActivityFile('bad.fit', new Uint8Array(20))).toThrow(/FIT/i);
    });
});
