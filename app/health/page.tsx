import { requirePageUser } from "@/server/auth";
import {
  getDailyFoodSummary,
  getDailyNutritionHistory,
  getNutritionTargets,
  getDailyMetricsHistory,
  getPastFoods,
  getShoppingCategories,
  getShoppingHistoryNames,
  getShoppingList,
  listMealIds,
  listWeightEntries,
} from "@/lib/food";
import { addDays, toISODate } from "@/lib/format-date";
import { FoodClient } from "./food-client";

export default async function FoodPage() {
  const user = await requirePageUser("/health");

  const today = toISODate();

  const [targets, summary, weights, weekMetrics, shoppingList, shoppingCategories, shoppingUnits, pastFoods, nutritionHistory, boughtBefore, yesterdayMealIds] = await Promise.all([
    getNutritionTargets(user.id),
    getDailyFoodSummary(user.id, today),
    listWeightEntries(user.id, addDays(today, -364)), // the page shows a year; the database keeps every weigh-in
    getDailyMetricsHistory(user.id, today),
    getShoppingList(user.id),
    getShoppingCategories(user.id),
    getShoppingCategories(user.id, "unit"),
    getPastFoods(user.id, 40, { named: true }),
    getDailyNutritionHistory(user.id, today),
    getShoppingHistoryNames(user.id),
    listMealIds(user.id, addDays(today, -1)),
  ]);

  return (
    <FoodClient
      userName={user.name}
      todayDate={today}
      targets={(({ calories, proteinGrams, carbsGrams, fatGrams, waterMl, steps }) => ({ calories, proteinGrams, carbsGrams, fatGrams, waterMl, steps }))(targets)}
      initialSummary={summary}
      initialWeights={weights}
      weekMetrics={weekMetrics}
      nutritionHistory={nutritionHistory}
      initialShoppingList={shoppingList}
      shoppingCategories={shoppingCategories}
      shoppingUnits={shoppingUnits}
      boughtBefore={boughtBefore}
      yesterdayMealIds={yesterdayMealIds}
      recentFoods={pastFoods.map(({ name, calories, protein, carbs, fat }) => ({ name, calories, protein, carbs, fat }))}
    />
  );
}
