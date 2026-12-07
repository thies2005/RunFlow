/** Canonical profile values are kg/cm; imperial is only an editing/display choice. */
export const BIOMETRIC_RANGES = {
    weight: { min: 30, max: 200, unit: 'kg', imperialUnit: 'lbs', canonicalPerImperial: 0.45359237 },
    height: { min: 100, max: 250, unit: 'cm', imperialUnit: 'in', canonicalPerImperial: 2.54 },
} as const;

export type Biometric = keyof typeof BIOMETRIC_RANGES;

export function toBiometricDisplay(value: number, kind: Biometric, imperial: boolean): number {
    return imperial ? value / BIOMETRIC_RANGES[kind].canonicalPerImperial : value;
}

export function fromBiometricDisplay(value: number, kind: Biometric, imperial: boolean): number {
    return imperial ? value * BIOMETRIC_RANGES[kind].canonicalPerImperial : value;
}
