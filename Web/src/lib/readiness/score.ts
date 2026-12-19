/** A zero REST score is valid. An unavailable record can also store zero. */
export function hasReadinessScore<T extends { state?: string; compositeScore?: number }>(
    record: T | null | undefined,
): record is T & { compositeScore: number } {
    return !!record && record.state?.toLowerCase() !== 'unavailable' &&
        typeof record.compositeScore === 'number' && record.compositeScore >= 0 && record.compositeScore <= 100;
}
