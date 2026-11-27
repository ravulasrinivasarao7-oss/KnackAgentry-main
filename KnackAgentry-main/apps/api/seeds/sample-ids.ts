// Fixed IDs for sample data so per-screen SQL seeds and tests can reference them.
// Organizations marked (sample) are fictional (spec 15). Northeast PDA is the model case.

export const ORG = {
  nepda: '0190a000-0000-7000-8000-000000000001',
  cedar: '0190a000-0000-7000-8000-000000000002',
  maple: '0190a000-0000-7000-8000-000000000003',
  eastside: '0190a000-0000-7000-8000-000000000004',
  lakeview: '0190a000-0000-7000-8000-000000000005',
  pine: '0190a000-0000-7000-8000-000000000006',
  ridge: '0190a000-0000-7000-8000-000000000007',
  hilltop: '0190a000-0000-7000-8000-000000000008',
  valley: '0190a000-0000-7000-8000-000000000009',
} as const;

export const STAFF = [
  { id: '0190a000-0000-7000-8000-0000000000a1', email: 'madhu@knackhook.com', name: 'Madhu', role: 'admin', assignAll: true },
  { id: '0190a000-0000-7000-8000-0000000000a2', email: 'moon@knackhook.com', name: 'Moon Sanchez', role: 'technician', assignAll: true },
  { id: '0190a000-0000-7000-8000-0000000000a3', email: 'vikram@knackhook.com', name: 'Vikram', role: 'sales', assignAll: true },
  { id: '0190a000-0000-7000-8000-0000000000a4', email: 'david@knackhook.com', name: 'David Betz', role: 'contracts', assignAll: true },
  // Assigned to one client only: used by the isolation tests (spec 8.1)
  { id: '0190a000-0000-7000-8000-0000000000a5', email: 'alex.sample@knackhook.com', name: 'Alex Rivera (sample)', role: 'technician', assignAll: false, only: ORG.cedar },
] as const;

type Contact = { name: string; email: string; phone?: string; title: string; role: string; can_approve?: boolean; verified?: boolean };
type SampleOrg = {
  id: string; name: string; type: string; staff: number; domain: string | null; stage: string; sample: boolean;
  triggers: Record<string, boolean>; answers: 'none' | 'partial' | 'sample' | 'good'; hours?: number; recheck?: string; contacts: Contact[];
};

const WA = { wa: true, res: true };

export const SAMPLE_ORGS: SampleOrg[] = [
  {
    id: ORG.nepda, name: 'Northeast PDA', type: 'Public agency', staff: 12, domain: 'nepda.example', stage: 'plan', sample: false,
    triggers: { ...WA, card: true, grant: true }, answers: 'sample', hours: 10,
    contacts: [
      { name: 'Office manager (NEPDA)', email: 'office@nepda.example', title: 'Office manager', role: 'contact', verified: false },
      { name: 'Executive director (NEPDA)', email: 'director@nepda.example', title: 'Executive director', role: 'approver', can_approve: true, verified: false },
    ],
  },
  {
    id: ORG.cedar, name: 'Cedar Creek Water District (sample)', type: 'Special district', staff: 22, domain: 'cedarcreek.example', stage: 'supported', sample: true,
    triggers: { ...WA, card: true }, answers: 'good', hours: 12, recheck: '2027-01-15',
    contacts: [
      { name: 'Dana Ortiz (sample)', email: 'dana@cedarcreek.example', phone: '(509) 555-0142', title: 'Office manager', role: 'contact', verified: true },
      { name: 'Sam Patel (sample)', email: 'sam@cedarcreek.example', title: 'General manager', role: 'approver', can_approve: true, verified: true },
      { name: 'Lee Chen (sample)', email: 'lee@cedarcreek.example', title: 'District clerk', role: 'records_officer', verified: true },
    ],
  },
  {
    id: ORG.maple, name: 'Maple Library Friends (sample)', type: 'Nonprofit', staff: 6, domain: 'maplefriends.example', stage: 'invited', sample: true,
    triggers: { res: true }, answers: 'partial',
    contacts: [{ name: 'Robin Hale (sample)', email: 'robin@maplefriends.example', title: 'Volunteer coordinator', role: 'contact' }],
  },
  {
    id: ORG.eastside, name: 'Eastside Port District (sample)', type: 'Port', staff: 31, domain: 'eastsideport.example', stage: 'invited', sample: true,
    triggers: WA, answers: 'none',
    contacts: [{ name: 'Jordan Park (sample)', email: 'jordan@eastsideport.example', title: 'Port administrator', role: 'contact' }],
  },
  {
    id: ORG.lakeview, name: 'Lakeview Library District (sample)', type: 'Library', staff: 18, domain: 'lakeviewlib.example', stage: 'analysis', sample: true,
    triggers: { ...WA, grant: true }, answers: 'sample',
    contacts: [
      { name: 'Casey Morgan (sample)', email: 'casey@lakeviewlib.example', title: 'Library director', role: 'approver', can_approve: true, verified: true },
    ],
  },
  {
    id: ORG.pine, name: 'Pine Hollow PDA (sample)', type: 'Public agency', staff: 14, domain: 'pinehollow.example', stage: 'proposal', sample: true,
    triggers: { ...WA, card: true }, answers: 'sample',
    contacts: [
      { name: 'Avery Brooks (sample)', email: 'avery@pinehollow.example', title: 'Office manager', role: 'contact', verified: true },
      { name: 'Morgan Diaz (sample)', email: 'morgan@pinehollow.example', title: 'Director', role: 'approver', can_approve: true, verified: true },
    ],
  },
  {
    id: ORG.ridge, name: 'Ridge Fire District (sample)', type: 'Fire district', staff: 11, domain: 'ridgefire.example', stage: 'plan', sample: true,
    triggers: WA, answers: 'sample', hours: 8,
    contacts: [{ name: 'Chief Taylor (sample)', email: 'chief@ridgefire.example', title: 'Fire chief', role: 'approver', can_approve: true, verified: true }],
  },
  {
    id: ORG.hilltop, name: 'Hilltop Cemetery District (sample)', type: 'District', staff: 4, domain: 'hilltopcemetery.example', stage: 'supported', sample: true,
    triggers: WA, answers: 'good', hours: 4, recheck: '2027-01-15',
    contacts: [{ name: 'Pat Quinn (sample)', email: 'pat@hilltopcemetery.example', title: 'Sexton', role: 'approver', can_approve: true, verified: true }],
  },
  {
    id: ORG.valley, name: 'Valley Arts Council (sample)', type: 'Nonprofit', staff: 9, domain: 'valleyarts.example', stage: 'supported', sample: true,
    triggers: { res: true, card: true }, answers: 'good', hours: 6, recheck: '2027-02-03',
    contacts: [{ name: 'Jamie Fox (sample)', email: 'jamie@valleyarts.example', title: 'Executive director', role: 'approver', can_approve: true, verified: true }],
  },
];
