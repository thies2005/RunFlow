import { isSameActivityFingerprint, findDuplicateActivity, getSourcePriority, shouldEnrichExisting } from '../dedupe';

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

    it('rejects zero-duration false positives and mismatched distances', () => {
        expect(
            isSameActivityFingerprint(
                { startDate: new Date('2026-12-10T07:00:00Z'), movingTime: 0, distance: 0 },
                { startDate: new Date('2026-12-10T07:01:00Z'), movingTime: 0, distance: 0 }
            )
        ).toBe(false);

        expect(
            isSameActivityFingerprint(
                { startDate: new Date('2026-12-10T07:00:00Z'), movingTime: 1800, distance: 5000 },
                { startDate: new Date('2026-12-10T07:01:00Z'), movingTime: 1850, distance: 9500 }
            )
        ).toBe(false);
    });

    it('ranks FIT_UPLOAD above STRAVA and MANUAL', () => {
        expect(getSourcePriority('FIT_UPLOAD')).toBeGreaterThan(getSourcePriority('STRAVA'));
        expect(getSourcePriority('STRAVA')).toBeGreaterThan(getSourcePriority('MANUAL'));
        expect(shouldEnrichExisting('MANUAL', 'FIT_UPLOAD')).toBe(true);
    });

    it('returns null without querying when startDate is invalid', async () => {
        const findMany = jest.fn();
        const mockTx = { activity: { findMany } } as unknown as Parameters<typeof findDuplicateActivity>[0];
        const res = await findDuplicateActivity(mockTx, {
            userId: 'u1',
            type: 'RUN',
            startDate: new Date('invalid-date'),
            movingTime: 1800,
            distance: 5000,
        });
        expect(res).toBeNull();
        expect(findMany).not.toHaveBeenCalled();
    });
});
