export function homeTodoHref(orgId: string, screen: string, itemId?: string | null, draftId?: string | null): string {
  if (screen === 'desk' && itemId) {
    const draft = draftId ? `&draft=${encodeURIComponent(draftId)}` : '';
    return `/desk?r=${encodeURIComponent(itemId)}${draft}`;
  }
  if (screen === 'records' && itemId) return `/clients/${orgId}/records?req=${encodeURIComponent(itemId)}`;
  if (screen === 'incidents' && itemId) return `/clients/${orgId}/incidents?inc=${encodeURIComponent(itemId)}`;
  return `/clients/${orgId}/${screen}`;
}
