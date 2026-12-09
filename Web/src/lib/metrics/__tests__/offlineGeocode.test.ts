import {
    classifyTerrain,
    extractStartLatLng,
    offlineReverseGeocode,
} from '../offlineGeocode';

describe('offlineGeocode', () => {
    it('resolves known cities offline with city-level granularity only', () => {
        expect(offlineReverseGeocode([46.77, 23.62])).toBe('Cluj-Napoca, RO');
        expect(offlineReverseGeocode([48.14, 11.58])).toBe('Munich, DE');
        expect(offlineReverseGeocode([49.13, 10.93])).toBe('Brombachsee, DE');
        expect(offlineReverseGeocode([38.35, -0.48])).toBe('Alicante, ES');
    });

    it('returns null for ocean coordinates, [0, 0], or invalid inputs', () => {
        expect(offlineReverseGeocode([0, 0])).toBeNull();
        expect(offlineReverseGeocode([30.0, -40.0])).toBeNull(); // Mid-Atlantic
        expect(offlineReverseGeocode(null)).toBeNull();
        expect(offlineReverseGeocode([NaN, 10])).toBeNull();
    });

    it('extracts start coordinates from rawJson.start_latlng or falls back to streams.latlng[0]', () => {
        expect(extractStartLatLng({ rawJson: { start_latlng: [46.77, 23.62] } })).toEqual([46.77, 23.62]);
        expect(extractStartLatLng({ streams: { latlng: [[48.14, 11.58], [48.15, 11.59]] } })).toEqual([48.14, 11.58]);
        expect(extractStartLatLng({ rawJson: {}, streams: {} })).toBeNull();
    });

    it('classifies terrain steepness accurately', () => {
        expect(classifyTerrain(20, 10000)).toBe('flat');
        expect(classifyTerrain(80, 10000)).toBe('rolling');
        expect(classifyTerrain(180, 10000)).toBe('hilly');
        expect(classifyTerrain(350, 10000)).toBe('mountainous');
    });
});
