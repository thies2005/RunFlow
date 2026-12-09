import { isSameActivityFingerprint, getSourcePriority, shouldEnrichExisting } from '../dedupe';

describe('cross-source activity deduplication', () => {
    it('detects same activity within 5 minutes and duration/distance tolerance', () => {
        const same = isSameActivityFingerprint(
            {
                startDate: new Date('2026-12-10T07:02:00Z'),
                movingTime: 3010,
                distance: 10050,
            },
            {
                startDate: new Date('2026-12-10T07:00:00Z'),
                movingTime: 3000,
                distance: 10000,
            }
        );
        expect(same).toBe(true);
    });

    it('rejects activities more than 5 minutes apart', () => {
        const same = isSameActivityFingerprint(
            {
                startDate: new Date('2026-12-10T07:20:00Z'),
                movingTime: 3000,
                distance: 10000,
            },
            {
                startDate: new Date('2026-12-10T07:00:00Z'),
                movingTime: 3000,
                distance: 10000,
            }
        );
        expect(same).toBe(false);
    });

    it('ranks FIT_UPLOAD above STRAVA and MANUAL', () => {
        expect(getSourcePriority('FIT_UPLOAD')).toBeGreaterThan(getSourcePriority('STRAVA'));
        expect(getSourcePriority('STRAVA')).toBeGreaterThan(getSourcePriority('MANUAL'));
        expect(shouldEnrichExisting('MANUAL', 'FIT_UPLOAD')).toBe(true);
    });
});
