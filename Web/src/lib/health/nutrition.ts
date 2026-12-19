import type { FoodItem } from '@/generated/prisma/client';

export function nutritionSnapshot(food: FoodItem, quantity: number) {
    const scale = (value: number | null) => value == null ? null : value * quantity;
    return {
        calories: food.calories * quantity,
        protein: food.protein * quantity,
        carbs: food.carbs * quantity,
        fats: food.fats * quantity,
        fiber: scale(food.fiber),
        sugar: scale(food.sugar),
        saturatedFat: scale(food.saturatedFat),
        sodium: scale(food.sodium),
        potassium: scale(food.potassium),
        cholesterol: scale(food.cholesterol),
        calcium: scale(food.calcium),
        iron: scale(food.iron),
    };
}

/** Unknown mass uses the saved-meal schema's zero sentinel. */
export function servingGrams(label: string | null | undefined, quantity: number) {
    const grams = label?.trim().match(/^(\d+(?:\.\d+)?)\s*g$/i);
    return grams ? Number(grams[1]) * quantity : 0;
}
