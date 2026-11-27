// One permission table (spec 2 and 8.5). Deny by default.
export const STAFF_ROLES = ['admin', 'reviewer', 'technician', 'sales', 'contracts'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

const ALL: readonly StaffRole[] = STAFF_ROLES;
const TECH: readonly StaffRole[] = ['admin', 'reviewer', 'technician'];

export const PERMISSIONS = {
  'home.read': ALL,
  'org.create': ['admin', 'technician', 'sales'],
  'link.manage': ['admin', 'technician', 'sales'],
  'client.read': ['admin', 'reviewer', 'technician', 'contracts'],
  'intake.write': TECH,
  'analysis.run': TECH,
  'gap.decide': TECH,
  'proposal.write': TECH,
  'proposal.sign': ['admin', 'reviewer'],
  'proposal.send': ['admin', 'reviewer'],
  'plan.write': TECH,
  'handoff.pass': ['admin', 'reviewer'],
  'desk.work': TECH,
  'ops.write': ['admin', 'technician'],
  'backup.write': ['admin', 'technician'],
  'records.write': TECH,
  'incident.write': TECH,
  'library.read': ALL,
  'library.write': ['admin'],
} as const satisfies Record<string, readonly StaffRole[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: StaffRole | undefined, perm: Permission): boolean {
  if (!role) return false;
  return (PERMISSIONS[perm] as readonly StaffRole[]).includes(role);
}
