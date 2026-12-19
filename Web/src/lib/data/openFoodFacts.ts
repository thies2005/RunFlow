/** Open Food Facts normalizes nutrients to grams and energy to kJ per 100 g.
 * Never mix a package serving label or unqualified *_value with this basis. */
export function openFoodFactsNutrition(nutrients: Record<string, unknown>) {
    function amount(key: string, factor = 1) {
        const raw = nutrients[key + '_100g'];
        if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.trim())) return null;
        const value = Number(raw) * factor;
        return Number.isFinite(value) && value >= 0 ? value : null;
    }
    const kilojoules = amount('energy-kj') ?? amount('energy');
    return {
        servingSize: '100g',
        calories: amount('energy-kcal') ?? (kilojoules ?? 0) / 4.184,
        protein: amount('proteins') ?? 0,
        carbs: amount('carbohydrates') ?? 0,
        fats: amount('fat') ?? 0,
        fiber: amount('fiber'),
        sugar: amount('sugars'),
        saturatedFat: amount('saturated-fat'),
        sodium: amount('sodium', 1000),
        potassium: amount('potassium', 1000),
        cholesterol: amount('cholesterol', 1000),
        calcium: amount('calcium', 1000),
        iron: amount('iron', 1000),
    };
}
