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

    it('parses summary-only TCX files with laps and no trackpoints (including XML namespaces)', () => {
        const tcx = `<?xml version="1.0" encoding="UTF-8"?>
<tcx:TrainingCenterDatabase>
  <tcx:Activities>
    <tcx:Activity Sport="Running">
      <tcx:Notes>Treadmill 5K</tcx:Notes>
      <tcx:Lap StartTime="2026-12-10T09:00:00Z">
        <tcx:TotalTimeSeconds>1500</tcx:TotalTimeSeconds>
        <tcx:DistanceMeters>5000</tcx:DistanceMeters>
        <tcx:AverageHeartRateBpm><tcx:Value>152</tcx:Value></tcx:AverageHeartRateBpm>
      </tcx:Lap>
    </tcx:Activity>
  </tcx:Activities>
</tcx:TrainingCenterDatabase>`;

        const parsed = parseTcxContent(tcx);
        expect(parsed.format).toBe('TCX');
        expect(parsed.type).toBe('RUN');
        expect(parsed.distance).toBe(5000);
        expect(parsed.elapsedTime).toBe(1500);
        expect(parsed.averageHr).toBe(152);
        expect(parsed.laps).toHaveLength(1);
    });

    it('handles malformed unclosed XML in linear time without ReDoS', () => {
        const malformed = '<gpx>' + '<trkpt lat="46.7" lon="23.5">'.repeat(4000) + '</gpx>';
        const t0 = Date.now();
        expect(() => parseGpxContent(malformed)).toThrow(/no trackpoints/i);
        expect(Date.now() - t0).toBeLessThan(200);
    });

    it('rejects unsupported file extensions and malformed FIT buffers', () => {
        expect(() => parseActivityFile('notes.txt', new Uint8Array([1, 2, 3]))).toThrow(/unsupported/i);
        expect(() => parseActivityFile('bad.fit', new Uint8Array(20))).toThrow(/FIT/i);
    });

    it('extracts TCX lap AvgWatts from Extensions placed after </Track> and prefers GPX <trk> name/type over <metadata>', () => {
        const tcxWithExt = `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase>
  <Activities>
    <Activity Sport="Biking">
      <Lap StartTime="2026-12-10T08:00:00Z">
        <TotalTimeSeconds>120</TotalTimeSeconds>
        <DistanceMeters>1000</DistanceMeters>
        <Track>
          <Trackpoint>
            <Time>2026-12-10T08:00:00Z</Time>
            <DistanceMeters>0</DistanceMeters>
          </Trackpoint>
          <Trackpoint>
            <Time>2026-12-10T08:02:00Z</Time>
            <DistanceMeters>1000</DistanceMeters>
          </Trackpoint>
        </Track>
        <Extensions><LX><AvgWatts>265</AvgWatts></LX></Extensions>
      </Lap>
    </Activity>
  </Activities>
</TrainingCenterDatabase>`;
        const parsedTcx = parseTcxContent(tcxWithExt);
        expect(parsedTcx.laps).toHaveLength(1);
        expect(parsedTcx.laps[0].averageWatts).toBe(265);

        const gpxWithMeta = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1">
  <metadata>
    <name>Garmin Connect</name>
    <link href="https://example.com"><type>text/html</type></link>
  </metadata>
  <trk>
    <name>Evening Ride</name>
    <type>cycling</type>
    <trkseg>
      <trkpt lat="46.7700" lon="23.5900"><time>2026-12-10T17:00:00Z</time></trkpt>
      <trkpt lat="46.7750" lon="23.5900"><time>2026-12-10T17:02:00Z</time></trkpt>
    </trkseg>
  </trk>
</gpx>`;
        const parsedGpx = parseGpxContent(gpxWithMeta);
        expect(parsedGpx.name).toBe('Evening Ride');
        expect(parsedGpx.type).toBe('RIDE');
    });

    it('handles pathological unclosed <Track> and <![CDATA[ sequences in linear time without ReDoS', () => {
        const unclosedTracks = '<Track>'.repeat(5000);
        const tcxPayload = `<TrainingCenterDatabase><Activities><Activity Sport="Running"><Lap StartTime="2026-12-10T10:00:00Z"><TotalTimeSeconds>600</TotalTimeSeconds><DistanceMeters>2000</DistanceMeters>${unclosedTracks}</Lap></Activity></Activities></TrainingCenterDatabase>`;
        const t0 = Date.now();
        const parsedTcx = parseTcxContent(tcxPayload);
        expect(Date.now() - t0).toBeLessThan(1000);
        expect(parsedTcx.laps).toHaveLength(1);

        const unclosedCdata = '<![CDATA['.repeat(5000);
        const gpxPayload = `<gpx version="1.1"><trk><trkseg><trkpt lat="46.77" lon="23.59"><time>2026-12-10T10:00:00Z</time></trkpt><trkpt lat="46.78" lon="23.59"><time>2026-12-10T10:05:00Z</time></trkpt></trkseg><name>${unclosedCdata}Run</name></trk></gpx>`;
        const t1 = Date.now();
        const parsedGpx = parseGpxContent(gpxPayload);
        expect(Date.now() - t1).toBeLessThan(1000);
        expect(parsedGpx.distance).toBeGreaterThan(0);
    });
});
