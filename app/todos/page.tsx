import { requirePageUser } from "@/server/auth";
import { getCategories } from "@/lib/categories";
import { getDailyTodos, getTodoHistory } from "@/lib/todos";
import { toISODate } from "@/lib/format-date";
import { TodosClient } from "./todos-client";

export default async function TodosPage() {
  const user = await requirePageUser("/todos");

  const today = toISODate();

  const [categories, personalData, businessData, history] = await Promise.all([
    getCategories(user.id, ["personal", "business"]),
    getDailyTodos(user.id, "personal", today),
    getDailyTodos(user.id, "business", today),
    getTodoHistory(user.id, today),
  ]);

  return (
    <TodosClient
      userName={user.name}
      todayDate={today}
      initialPersonalTodos={personalData.todos}
      initialBusinessTodos={businessData.todos}
      initialCategories={categories}
      history={history}
    />
  );
}

