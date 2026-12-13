import { calculateMifflinStJeorBmr, DEFAULT_BMR_FALLBACK } from '../bmr';

describe('calculateMifflinStJeorBmr', () => {
    const fixedNow = new Date('2026-06-01T00:00:00Z');
    const baseProfile = {
        weight: 70,
        height: 175,
        birthDate: '1996-06-01', // 30 years old
    };

    it('computes MALE BMR with +5 offset', () => {
        // 10*70 + 6.25*175 - 5*30 + 5 = 700 + 1093.75 - 150 + 5 = 1648.75
        expect(calculateMifflinStJeorBmr({ ...baseProfile, sex: 'MALE' }, fixedNow)).toBe(1648.75);
    });

    it('computes FEMALE BMR with -161 offset', () => {
        // 700 + 1093.75 - 150 - 161 = 1482.75
        expect(calculateMifflinStJeorBmr({ ...baseProfile, sex: 'FEMALE' }, fixedNow)).toBe(1482.75);
    });

    it('computes OTHER BMR with midpoint -78 offset', () => {
        // 700 + 1093.75 - 150 - 78 = 1565.75 (exact midpoint of MALE and FEMALE)
        expect(calculateMifflinStJeorBmr({ ...baseProfile, sex: 'OTHER' }, fixedNow)).toBe(1565.75);
    });

    it('falls back to 1600 kcal when anthropometrics are missing', () => {
        expect(calculateMifflinStJeorBmr(null, fixedNow)).toBe(DEFAULT_BMR_FALLBACK);
        expect(calculateMifflinStJeorBmr({ weight: 70 }, fixedNow)).toBe(DEFAULT_BMR_FALLBACK);
    });
});
