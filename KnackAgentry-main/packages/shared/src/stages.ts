// Client lifecycle (spec 3 and 8.2). The API lifecycle module is the only code that changes organizations.stage.
export const STAGES = ['invited', 'intake', 'analysis', 'proposal', 'approved', 'plan', 'supported'] as const;
export const EXIT_STAGES = ['declined', 'closed_no_response'] as const;
export type Stage = (typeof STAGES)[number] | (typeof EXIT_STAGES)[number];

/** The six stages on the stage bar ("invited" displays as Intake). */
export const STAGE_BAR = [
  { key: 'intake', label: 'Intake', screen: 'intake', gate: 'Client submits the form and scan consent' },
  { key: 'analysis', label: 'Gap analysis', screen: 'gaps', gate: 'Every AI item accepted, edited or rejected' },
  { key: 'proposal', label: 'Proposal', screen: 'proposal', gate: 'All checks pass and the reviewer signs' },
  { key: 'approved', label: 'Approved', screen: 'proposal', gate: 'Authorized approver picks an option' },
  { key: 'plan', label: 'Plan', screen: 'plan', gate: 'Six hand-off checks pass' },
  { key: 'supported', label: 'Supported', screen: 'overview', gate: 'Quarterly re-check' },
] as const;

export function stageBarIndex(stage: Stage): number {
  if (stage === 'invited') return 0;
  const i = STAGE_BAR.findIndex((s) => s.key === stage);
  return i < 0 ? 0 : i;
}

export const STAGE_LABEL: Record<Stage, string> = {
  invited: 'Invited', intake: 'Intake', analysis: 'Gap analysis', proposal: 'Proposal',
  approved: 'Approved', plan: 'Plan', supported: 'Supported',
  declined: 'Declined', closed_no_response: 'Closed (no response)',
};

/** Screen a client opens on, by stage (spec 4). */
export function landingScreen(stage: Stage): string {
  switch (stage) {
    case 'invited':
    case 'intake': return 'intake';
    case 'analysis': return 'gaps';
    case 'proposal':
    case 'approved': return 'proposal';
    case 'plan': return 'plan';
    default: return 'overview';
  }
}

export type Transition = { from: Stage | '*'; to: Stage; trigger: string };
export const TRANSITIONS: Transition[] = [
  { from: 'invited', to: 'intake', trigger: 'client submits form' },
  { from: 'intake', to: 'analysis', trigger: 'technician runs analysis' },
  { from: 'analysis', to: 'proposal', trigger: 'technician builds proposal' },
  { from: 'proposal', to: 'analysis', trigger: 'reviewer sends back' },
  { from: 'proposal', to: 'approved', trigger: 'client approves' },
  { from: 'approved', to: 'proposal', trigger: 'client asks for change' },
  { from: 'approved', to: 'plan', trigger: 'plan generated' },
  { from: 'plan', to: 'supported', trigger: 'hand-off checks pass' },
  { from: '*', to: 'declined', trigger: 'staff marks declined' },
  { from: '*', to: 'closed_no_response', trigger: '30 days idle' },
];

export function isAllowedTransition(from: Stage, to: Stage): boolean {
  return TRANSITIONS.some((t) => (t.from === from || t.from === '*') && t.to === to);
}
