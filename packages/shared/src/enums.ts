/**
 * Closed vocabularies shared by API, workers and mobile. Each mirrors a SQL CHECK constraint in
 * apps/api/src/db/postgres/migrations/0000_init.sql; change both together.
 */
export const MEMBER_ROLES = ['owner', 'member'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export const SPLIT_TYPES = ['equal', 'exact', 'percentage', 'shares'] as const;
export type SplitType = (typeof SPLIT_TYPES)[number];

export const EXPENSE_REVISION_KINDS = ['create', 'edit', 'delete'] as const;
export type ExpenseRevisionKind = (typeof EXPENSE_REVISION_KINDS)[number];

export const SETTLEMENT_METHODS = ['razorpay', 'manual'] as const;
export type SettlementMethod = (typeof SETTLEMENT_METHODS)[number];

export const SETTLEMENT_STATUSES = ['created', 'pending', 'paid', 'recorded', 'failed'] as const;
export type SettlementStatus = (typeof SETTLEMENT_STATUSES)[number];

export const CHANGE_ENTITY_TYPES = ['expense', 'settlement', 'member'] as const;
export type ChangeEntityType = (typeof CHANGE_ENTITY_TYPES)[number];

export const NOTIFICATION_CATEGORIES = ['expense', 'settlement', 'reminder'] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];
