import { ProblemError } from "../../../platform/errors/problem.ts";
import type { StaffRole } from "../domain/staff.ts";

export function requireRole(actual: StaffRole, required: StaffRole) {
  if (actual !== "superadmin" && actual !== required) {
    throw new ProblemError({ status: 403, code: "forbidden_role", title: "Недостаточно прав" });
  }
}
