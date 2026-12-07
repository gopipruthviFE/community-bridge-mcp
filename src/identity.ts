// FR-1: resolve the launch-time fixture identity to a server-side Caller.
// The identity never comes from tool arguments (NFR-7).
import type { DB } from "./db.js";
import { AppError } from "./errors.js";
import type { Role } from "./permissions.js";

export interface Caller {
  staffId: string;
  name: string;
  role: Role;
  nonprofitId: string;
  nonprofitName: string;
}

interface StaffRow {
  id: string;
  name: string;
  role: Role;
  active: number;
  nonprofit_id: string;
  nonprofit_name: string;
}

/**
 * Look the staff ID up on every call, so an unknown or deactivated
 * identity is rejected even if it was valid when the server started.
 */
export function resolveCaller(db: DB, staffId: string | undefined): Caller {
  const id = staffId?.trim();
  if (!id) {
    throw new AppError("UNAUTHENTICATED", "No staff identity configured (set CB_STAFF_ID).");
  }
  const row = db
    .prepare(
      `SELECT s.id, s.name, s.role, s.active, s.nonprofit_id, n.name AS nonprofit_name
         FROM staff s JOIN nonprofits n ON n.id = s.nonprofit_id
        WHERE s.id = ?`,
    )
    .get(id) as StaffRow | undefined;
  if (!row || row.active !== 1) {
    // Same message for unknown and inactive: don't reveal which IDs exist.
    throw new AppError("UNAUTHENTICATED", "Unknown or inactive staff identity.");
  }
  return {
    staffId: row.id,
    name: row.name,
    role: row.role,
    nonprofitId: row.nonprofit_id,
    nonprofitName: row.nonprofit_name,
  };
}
