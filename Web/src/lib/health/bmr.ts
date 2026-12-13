export interface BmrProfileInput {
    weight?: number | null;
    height?: number | null;
    birthDate?: string | Date | null;
    sex?: string | null;
}

export const DEFAULT_BMR_FALLBACK = 1600;
export const BMR_SEX_OFFSET = {
    MALE: 5,
    FEMALE: -161,
    OTHER: -78, // Midpoint between +5 (MALE) and -161 (FEMALE)
} as const;

/**
 * Calculates Basal Metabolic Rate (BMR) using the Mifflin-St Jeor equation.
 * Uses the midpoint offset (-78) when sex === 'OTHER'.
 * Falls back to 1600 kcal if required anthropometrics are missing or invalid.
 */
export function calculateMifflinStJeorBmr(
    profile?: BmrProfileInput | null,
    now: Date = new Date()
): number {
    if (!profile) return DEFAULT_BMR_FALLBACK;
    const { weight, height, birthDate, sex } = profile;
    if (!weight || weight <= 0 || !height || height <= 0 || !birthDate) {
        return DEFAULT_BMR_FALLBACK;
    }

    const birth = new Date(birthDate);
    if (Number.isNaN(birth.getTime())) {
        return DEFAULT_BMR_FALLBACK;
    }

    const ageInMs = now.getTime() - birth.getTime();
    if (ageInMs < 0) {
        return DEFAULT_BMR_FALLBACK;
    }
    const age = Math.abs(new Date(ageInMs).getUTCFullYear() - 1970);

    const normalizedSex = typeof sex === 'string' ? sex.toUpperCase() : '';
    if (normalizedSex === 'MALE') {
        return (10 * weight) + (6.25 * height) - (5 * age) + BMR_SEX_OFFSET.MALE;
    }
    if (normalizedSex === 'FEMALE') {
        return (10 * weight) + (6.25 * height) - (5 * age) + BMR_SEX_OFFSET.FEMALE;
    }
    if (normalizedSex === 'OTHER') {
        return (10 * weight) + (6.25 * height) - (5 * age) + BMR_SEX_OFFSET.OTHER;
    }

    return DEFAULT_BMR_FALLBACK;
}
