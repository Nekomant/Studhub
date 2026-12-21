// Загружается только в дочернем процессе API для проверки входа сотрудников.
globalThis.fetch = async (input) => {
  const url = new URL(String(input));
  switch (url.origin + url.pathname) {
    case "https://oauth.yandex.ru/token":
      return Response.json({ access_token: "fixture" });
    case "https://login.yandex.ru/info":
      return Response.json({ id: "123", client_id: "client" });
    case "https://id.vk.ru/oauth2/auth":
      return Response.json({ access_token: "fixture", user_id: 123, state: url.searchParams.get("state") });
    case "https://id.vk.ru/oauth2/user_info":
      return Response.json({ user: { user_id: "123" } });
    default:
      throw Error("Неизвестный маршрут тестового OAuth");
  }
};

export {};
