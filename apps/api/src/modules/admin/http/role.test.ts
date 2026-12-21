import { expect, it } from "vitest";
import { requireRole } from "./role.ts";

it("[SH-084 AC-4] только superadmin проходит проверку повышенных прав", () => {
  expect(() => requireRole("support", "superadmin")).toThrow(
    expect.objectContaining({ status: 403, code: "forbidden_role" }),
  );
  expect(() => requireRole("superadmin", "superadmin")).not.toThrow();
  expect(() => requireRole("superadmin", "support")).not.toThrow();
  expect(() => requireRole("support", "support")).not.toThrow();
});
