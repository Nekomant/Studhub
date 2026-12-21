export const staffRoles = ["superadmin", "support"] as const;
export type StaffRole = (typeof staffRoles)[number];
export type Staff = { userId: string; role: StaffRole };
