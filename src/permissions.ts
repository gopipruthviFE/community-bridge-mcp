// FR-3: the single source of truth for who may do what (spec §6).
import { AppError } from "./errors.js";
import type { Caller } from "./identity.js";

export const ROLES = ["CASE_WORKER", "PROGRAM_MANAGER", "FINANCE"] as const;
export type Role = (typeof ROLES)[number];

export type Action = "read" | "create_request" | "decide_request" | "record_payment";

export const PERMISSIONS: Record<Action, readonly Role[]> = {
  read: ROLES,
  create_request: ["CASE_WORKER"],
  decide_request: ["PROGRAM_MANAGER"],
  record_payment: ["FINANCE"],
};

export function can(role: Role, action: Action): boolean {
  return PERMISSIONS[action].includes(role);
}

export function authorize(caller: Caller, action: Action): void {
  if (!can(caller.role, action)) {
    throw new AppError("FORBIDDEN", `Role ${caller.role} is not allowed to ${action}.`, {
      role: caller.role,
      action,
    });
  }
}
