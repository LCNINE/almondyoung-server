export type CsCaseSearchFilters = {
  from: string;
  to: string;
  createdBy: string;
  contactReason: string;
  status: string;
  cursor: string | null;
};

export function buildCsCaseSearchQuery(filters: CsCaseSearchFilters): string {
  const query = new URLSearchParams({
    from: filters.from,
    to: filters.to,
    limit: '50',
  });

  if (filters.createdBy) query.set('createdBy', filters.createdBy);
  if (filters.contactReason) query.set('contactReason', filters.contactReason);
  if (filters.status) query.set('status', filters.status);
  if (filters.cursor) query.set('cursor', filters.cursor);

  return query.toString();
}
