import type { ExpenseWire, GroupDto, MemberDto, Person } from '@splitledger/shared';
import type { Names, Revision } from '../repositories/ExpenseRepository';
import type { GroupRow } from '../repositories/GroupRepository';
import type { MemberRow } from '../repositories/MemberRepository';

export const toGroupDto = (g: GroupRow): GroupDto => ({
  id: g.id,
  name: g.name,
  currency: g.currency as GroupDto['currency'],
  createdAt: g.createdAt.toISOString(),
  archivedAt: g.archivedAt ? g.archivedAt.toISOString() : null,
  myRole: g.myRole,
  memberCount: g.memberCount,
});

export const toMemberDto = (m: MemberRow): MemberDto => ({
  userId: m.userId,
  displayName: m.displayName,
  role: m.role,
  joinedAt: m.joinedAt.toISOString(),
});

/** People in one fixed order, so the same expense always looks the same. */
const byName = (a: Person, b: Person) =>
  a.displayName.localeCompare(b.displayName, 'en') || (a.userId < b.userId ? -1 : 1);

export function toExpenseDto(r: Revision, names: Names): ExpenseWire {
  const person = (userId: string): Person => ({ userId, displayName: names.get(userId)! });
  const edited = r.version > 1;
  return {
    expenseKey: r.expenseKey,
    version: r.version,
    deleted: r.kind === 'delete',
    currency: r.currency as ExpenseWire['currency'],
    description: r.content.description,
    category: r.content.category,
    expenseDate: r.content.expenseDate,
    totalMinor: r.content.totalMinor.toString(),
    payers: r.content.payers
      .map((p) => ({ ...person(p.userId), paidMinor: p.paidMinor.toString() }))
      .sort(byName),
    split: {
      type: r.content.splitType,
      shares: r.content.shares
        .map((s) => ({
          ...person(s.userId),
          owedMinor: s.owedMinor.toString(),
          input: s.input?.toString() ?? null,
        }))
        .sort(byName),
    },
    createdBy: person(r.firstAuthorId),
    createdAt: r.firstAt.toISOString(),
    editedBy: edited ? person(r.authorId) : null,
    editedAt: edited ? r.at.toISOString() : null,
  };
}
