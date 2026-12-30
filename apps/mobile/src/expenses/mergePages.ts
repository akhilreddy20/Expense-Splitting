import type { ExpenseListItem } from '@splitledger/shared';

/**
 * Pages are fetched one after the other. If somebody changes a date in between, an expense can move from a page we have
 * to a page we are about to get. The newest version wins, at the place where it was seen first.
 */
export function mergePages(pages: readonly { items: ExpenseListItem[] }[]): ExpenseListItem[] {
  const byKey = new Map<string, ExpenseListItem>();
  for (const page of pages)
    for (const item of page.items) {
      const known = byKey.get(item.expenseKey);
      if (!known || item.version > known.version) byKey.set(item.expenseKey, item);
    }
  return [...byKey.values()];
}
