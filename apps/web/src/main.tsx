import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { registerServiceWorker } from "./pwa.ts";
import { router } from "./router.tsx";
import { startTheme } from "./screens/theme.tsx";
import "./styles.css";
import { account } from "./api.ts";
import { Access } from "./screens/access.tsx";

startTheme();
void account.refresh();

const queryClient = new QueryClient();
const container = document.getElementById("root");
if (!container) throw new Error("В index.html нет элемента #root");

createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Access>
        <RouterProvider router={router} />
      </Access>
    </QueryClientProvider>
  </StrictMode>,
);

registerServiceWorker();
