import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { act, fireEvent, screen, userEvent, waitFor, within } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { auth, deferred, err, USER, USER_B, type Reply } from './fakes';
import { renderApp } from './render';
import {
  ann,
  balances,
  bob,
  detail,
  E,
  expense,
  G,
  group,
  item,
  ok,
  server,
  type Routes,
} from './server';

const user = userEvent.setup();
const LIST = `GET /groups/${G}/expenses`;
const ADD = `POST /groups/${G}/expenses`;
const ONE = `/groups/${G}/expenses/${E}`;
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = (name: string | RegExp) => user.press(button(name));
const pressAlert = (spy: jest.SpyInstance, text: string) => {
  const buttons = spy.mock.calls.at(-1)![2] as { text: string; onPress?: () => void }[];
  return act(async () => buttons.find((b) => b.text === text)!.onPress!());
};
afterEach(() => jest.restoreAllMocks());

async function openGroup(over: Routes = {}) {
  const app = await renderApp(server(over), auth(1));
  await user.press(await screen.findByRole('button', { name: /^Goa trip/ }));
  await screen.findByRole('button', { name: /Show all balances/ });
  return {
    ...app,
    posts: () => app.calls.filter((c) => c.method === 'POST'),
    puts: () => app.calls.filter((c) => c.method === 'PUT'),
    deletes: () => app.calls.filter((c) => c.method === 'DELETE'),
  };
}
async function openForm(over: Routes = {}) {
  const app = await openGroup(over);
  await press('Add expense');
  await screen.findByLabelText('Amount (INR)');
  return app;
}
const fill = async (total: string, what: string) => {
  await user.clear(screen.getByLabelText('Amount (INR)'));
  await user.type(screen.getByLabelText('Amount (INR)'), total);
  await user.clear(screen.getByLabelText('What was it for?'));
  await user.type(screen.getByLabelText('What was it for?'), what);
};
async function openDetail(over: Routes = {}) {
  const app = await openGroup({ [LIST]: () => ok({ items: [item()], nextCursor: null }), ...over });
  await user.press(await screen.findByRole('button', { name: /^Dinner/ }));
  await screen.findByText('History');
  return app;
}
async function openEdit(over: Routes = {}) {
  const app = await openDetail(over);
  await press('Edit');
  await screen.findByLabelText('Amount (INR)');
  return app;
}

describe('GroupScreen', () => {
  it('shows my balance, and each expense with what it means for me', async () => {
    await openGroup({
      [`GET /groups/${G}/balances`]: () => ok(balances('-5000', '5000')),
      [LIST]: () =>
        ok({
          items: [
            item(),
            item({
              expenseKey: G,
              description: 'Taxi',
              payerNames: ['Bob'],
              totalMinor: '900',
              yourPaidMinor: '0',
              yourOwedMinor: '450',
            }),
          ],
          nextCursor: null,
        }),
    });
    expect(screen.getByText('You owe ₹50.00')).toBeOnTheScreen();
    expect(await screen.findByText('You paid ₹1,23,456.78')).toBeOnTheScreen();
    expect(screen.getByText('you lent ₹61,728.39')).toBeOnTheScreen();
    expect(button('Taxi, 31 Dec 2026, Bob paid ₹9.00, you owe ₹4.50')).toBeOnTheScreen();
  });

  it('loads the next page once, and shows nothing twice', async () => {
    const second = deferred<Reply>();
    const app = await openGroup({
      [LIST]: (c) =>
        c.path.includes('cursor=')
          ? second.promise
          : ok({
              items: [item(), item({ expenseKey: G, description: 'Taxi' })],
              nextCursor: 'p 2',
            }),
    });
    const list = await screen.findByTestId('expenses');
    await fireEvent(list, 'endReached');
    await fireEvent(list, 'endReached');
    await fireEvent(list, 'endReached');
    // "Dinner" was edited in between and moved to page 2
    const moved = item({ version: 2, description: 'Dinner!' });
    const third = item({ expenseKey: USER_B.id, description: 'Hotel' });
    await act(async () => second.resolve(ok({ items: [moved, third], nextCursor: null })));
    expect(await screen.findByText('Hotel')).toBeOnTheScreen();
    expect(screen.getAllByText(/^Dinner/)).toHaveLength(1);
    expect(screen.getByText('Dinner!')).toBeOnTheScreen();
    const pages = app.calls.filter((c) => c.path.includes('cursor='));
    expect(pages.map((c) => c.path)).toEqual([`/groups/${G}/expenses?limit=20&cursor=p%202`]);
    await fireEvent(list, 'endReached');
    expect(app.calls.filter((c) => c.path.includes('cursor='))).toHaveLength(1);
  });

  it('a failed next page keeps the list and can be tried again', async () => {
    let online = false;
    await openGroup({
      [LIST]: (c) => {
        if (!c.path.includes('cursor=')) return ok({ items: [item()], nextCursor: 'p2' });
        return online
          ? ok({ items: [item({ expenseKey: G, description: 'Taxi' })], nextCursor: null })
          : 'offline';
      },
    });
    const list = await screen.findByTestId('expenses');
    await fireEvent(list, 'endReached');
    expect(await screen.findByText(/No connection to the server/)).toBeOnTheScreen();
    expect(screen.getByText('Dinner')).toBeOnTheScreen();
    online = true;
    await press('Try again');
    expect(await screen.findByText('Taxi')).toBeOnTheScreen();
  });

  it('an archived group is read-only', async () => {
    await openDetail({
      [`GET /groups/${G}`]: () => ok(group({ archivedAt: '2026-12-31T10:00:00.000Z' })),
    });
    for (const name of ['Edit', 'Delete', 'Add expense'])
      expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('someone alone in a group is led to the invites', async () => {
    await openGroup({ [`GET /groups/${G}`]: () => ok(group({ memberCount: 1 })) });
    await press('Invite people');
    expect(await screen.findByRole('button', { name: 'Create invite code' })).toBeOnTheScreen();
  });

  it('balances of everybody', async () => {
    await openGroup({ [`GET /groups/${G}/balances`]: () => ok(balances('5000', '-5000')) });
    await press(/Show all balances/);
    expect(await screen.findByText('gets back ₹50.00')).toBeOnTheScreen();
    expect(screen.getByText('owes ₹50.00')).toBeOnTheScreen();
    expect(screen.getByText('Ann (you)')).toBeOnTheScreen();
  });
});

describe('ExpenseForm: add', () => {
  it('previews with the shared engine, sends what was entered, and refreshes the group', async () => {
    let saved = false;
    const app = await openForm({
      [ADD]: () => {
        saved = true;
        return ok(expense(), 201);
      },
      [LIST]: () => ok({ items: saved ? [item()] : [], nextCursor: null }),
      [`GET /groups/${G}/balances`]: () => ok(saved ? balances('5000', '-5000') : balances()),
    });
    await fill('100.01', ' Dinner ');
    const amounts = screen.getAllByText(/^₹50\.0[01]$/).map((x) => x.props.children as string);
    expect([...amounts].sort()).toEqual(['₹50.00', '₹50.01']);
    await user.press(screen.getByRole('radio', { name: 'Food' }));
    await press('Save expense');
    expect(await screen.findByText('You get back ₹50.00')).toBeOnTheScreen();
    expect(await screen.findByText('Dinner')).toBeOnTheScreen();
    const [call] = app.posts();
    expect(call!.body).toEqual({
      expenseKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
      description: 'Dinner',
      category: 'food',
      expenseDate: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
      totalMinor: '10001',
      payers: [{ userId: USER.id, paidMinor: '10001' }],
      split: { type: 'equal', participants: [USER.id, USER_B.id] },
    });
    expect(call!.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('nothing is sent while something is missing, and the form says what', async () => {
    const app = await openForm();
    expect(screen.queryByText('Enter an amount.')).toBeNull(); // no complaints before the first try
    await press('Save expense');
    expect(screen.getByText('Enter an amount.')).toBeOnTheScreen();
    expect(screen.getByText(/Say what it was for/)).toBeOnTheScreen();
    // repeated next to the button, because the fields may be scrolled out of sight
    expect(screen.getByText('Please check the amount and what it was for.')).toBeOnTheScreen();
    expect(app.posts()).toHaveLength(0);
  });

  it('several payers and exact amounts, with "left to assign" on both pages', async () => {
    const app = await openForm({ [ADD]: () => ok(expense(), 201) });
    await fill('100', 'Dinner');
    await press(/^Paid by/);
    await user.press(await screen.findByRole('radio', { name: 'Several people' }));
    await user.type(screen.getByLabelText('Ann (you) paid'), '70');
    expect(screen.getByText('₹30.00 left to assign')).toBeOnTheScreen();
    await user.type(screen.getByLabelText('Bob paid'), '30');
    expect(screen.getByText('Everything is assigned.')).toBeOnTheScreen();
    await press('Done');
    await press(/^Split/);
    await user.press(await screen.findByRole('radio', { name: 'Amounts' }));
    await user.type(screen.getByLabelText('Bob: amounts'), '99.5');
    expect(screen.getByText('₹0.50 left to assign')).toBeOnTheScreen();
    await press('Done');
    await press('Save expense');
    expect(await screen.findByText('The shares do not add up to the total.')).toBeOnTheScreen();
    expect(app.posts()).toHaveLength(0);
    await press(/^Split/);
    await user.type(await screen.findByLabelText('Ann (you): amounts'), '.5');
    await press('Done');
    await waitFor(() => expect(button(/^Split: Amounts, 2 people/)).toBeOnTheScreen());
  });

  it('".5" is not an amount, "0.5" is', async () => {
    const app = await openForm({ [ADD]: () => ok(expense(), 201) });
    await fill('100', 'Dinner');
    await press(/^Split/);
    await user.press(await screen.findByRole('radio', { name: 'Amounts' }));
    const mine = () => screen.getByLabelText('Ann (you): amounts');
    await user.type(mine(), '.5');
    expect(screen.getByText('This cannot be read.')).toBeOnTheScreen();
    await user.clear(mine());
    await user.type(mine(), '0.5');
    await user.type(screen.getByLabelText('Bob: amounts'), '99.5');
    expect(screen.queryByText('This cannot be read.')).toBeNull();
    await press('Done');
    await press('Save expense');
    await waitFor(() => expect(app.posts()).toHaveLength(1));
    expect(app.posts()[0]!.body).toMatchObject({
      split: {
        type: 'exact',
        shares: [
          { userId: USER.id, amountMinor: '50' },
          { userId: USER_B.id, amountMinor: '9950' },
        ],
      },
    });
  });

  it('a tick removes someone from an equal split', async () => {
    const app = await openForm({ [ADD]: () => ok(expense(), 201) });
    await fill('100', 'Dinner');
    await press(/^Split/);
    await user.press(await screen.findByRole('checkbox', { name: 'Ann (you)' }));
    await press('Done');
    await press('Save expense');
    await waitFor(() => expect(app.posts()).toHaveLength(1));
    expect(app.posts()[0]!.body).toMatchObject({
      split: { type: 'equal', participants: [USER_B.id] },
    });
  });

  it('the date comes from the picker as the day that was tapped', async () => {
    const open = jest.spyOn(DateTimePickerAndroid, 'open').mockImplementation(() => undefined);
    const app = await openForm({ [ADD]: () => ok(expense(), 201) });
    await fill('1', 'x');
    await press(/^Date/);
    const options = open.mock.calls[0]![0];
    expect(options.maximumDate!.getTime()).toBeLessThanOrEqual(Date.now());
    await act(async () => options.onValueChange!({} as never, new Date(2026, 1, 28, 0, 5)));
    expect(button('Date: 28 Feb 2026')).toBeOnTheScreen();
    await press('Save expense');
    await waitFor(() => expect(app.posts()).toHaveLength(1));
    expect(app.posts()[0]!.body).toMatchObject({ expenseDate: '2026-02-28' });
  });

  it('no answer, then Try again: the same request with the same operation key', async () => {
    let n = 0;
    const app = await openForm({ [ADD]: () => (++n === 1 ? 'offline' : ok(expense(), 201)) });
    await fill('100', 'Dinner');
    await press('Save expense');
    expect(await screen.findByText(/we do not know yet whether this was saved/)).toBeOnTheScreen();
    await press('Try again');
    await waitFor(() => expect(screen.queryByLabelText('Amount (INR)')).toBeNull());
    const [a, b] = app.posts();
    expect(b!.key).toBe(a!.key);
    expect(b!.body).toEqual(a!.body);
  });

  it('a server error counts as "we do not know" too', async () => {
    await openForm({ [ADD]: () => err(500, 'INTERNAL') });
    await fill('100', 'Dinner');
    await press('Save expense');
    expect(await screen.findByText(/we do not know yet/)).toBeOnTheScreen();
  });

  it('changed after no answer: new operation key, same expense key; EXPENSE_EXISTS opens the saved one', async () => {
    let n = 0;
    const app = await openForm({
      [ADD]: () => (++n === 1 ? 'offline' : err(409, 'EXPENSE_EXISTS')),
      [`GET ${ONE}`]: () => ok(detail()),
    });
    // the server knows the expense under the key the app made up
    const key = () => (app.posts()[0]!.body as { expenseKey: string }).expenseKey;
    await fill('100', 'Dinner');
    await press('Save expense');
    await screen.findByText(/we do not know yet/);
    await user.type(screen.getByLabelText('What was it for?'), '!');
    expect(screen.queryByText(/we do not know yet/)).toBeNull();
    app.route(`GET /groups/${G}/expenses/${key()}`, () => ok(detail({ expenseKey: key() })));
    await press('Save expense');
    expect(await screen.findByText(/the expense was already saved/)).toBeOnTheScreen();
    const [a, b] = app.posts();
    expect(b!.key).not.toBe(a!.key);
    expect((b!.body as { expenseKey: string }).expenseKey).toBe(key());
    expect(app.posts()).toHaveLength(2);
  });

  it('two quick taps on Save send one request', async () => {
    const gate = deferred<Reply>();
    const app = await openForm({ [ADD]: () => gate.promise });
    await fill('100', 'Dinner');
    const save = button('Save expense');
    await fireEvent.press(save);
    await fireEvent.press(save);
    expect(app.posts()).toHaveLength(1);
    await act(async () => gate.resolve(ok(expense(), 201)));
  });

  it('someone who left meanwhile is explained and disappears from the form', async () => {
    let gone = false;
    const app = await openForm({
      [ADD]: () => {
        if (gone) return ok(expense(), 201);
        gone = true;
        return err(422, 'PARTICIPANT_NOT_MEMBER', { userIds: [USER_B.id] });
      },
      [`GET /groups/${G}/balances`]: () =>
        ok(gone ? { ...balances(), items: balances().items.slice(0, 1) } : balances()),
    });
    await fill('100', 'Dinner');
    await press('Save expense');
    expect(await screen.findByText(/is not in the group/)).toBeOnTheScreen();
    await waitFor(() => expect(button('Split: Equally, 1 person')).toBeOnTheScreen());
    await press('Save expense');
    await waitFor(() => expect(app.posts()).toHaveLength(2));
    expect(app.posts()[1]!.body).toMatchObject({
      split: { type: 'equal', participants: [USER.id] },
    });
  });
});

describe('ExpenseForm: edit', () => {
  it('starts with what is saved, and sends the version it was based on', async () => {
    const app = await openEdit({ [`PUT ${ONE}`]: () => ok(expense({ version: 2 })) });
    expect(screen.getByLabelText('Amount (INR)')).toHaveDisplayValue('100.00');
    await fill('120', 'Dinner');
    await press('Save changes');
    await waitFor(() => expect(app.puts()).toHaveLength(1));
    expect(app.puts()[0]!.body).toMatchObject({
      baseVersion: 1,
      totalMinor: '12000',
      payers: [{ userId: USER.id, paidMinor: '12000' }],
    });
    expect(app.puts()[0]!.body).not.toHaveProperty('expenseKey');
    expect(await screen.findByText('History')).toBeOnTheScreen();
  });

  it('a conflict shows the current version and keeps the input; saving again builds on it', async () => {
    let n = 0;
    const app = await openEdit({
      [`PUT ${ONE}`]: () =>
        ++n === 1
          ? err(409, 'EXPENSE_VERSION_CONFLICT', { currentVersion: 2 })
          : ok(expense({ version: 3 })),
      [`GET ${ONE}`]: () =>
        ok(n === 0 ? detail() : detail({ version: 2, totalMinor: '99900', editedBy: bob })),
    });
    await fill('120', 'Dinner + taxi');
    await press('Save changes');
    expect(await screen.findByText(/Saved now, by Bob: “Dinner”, ₹999.00/)).toBeOnTheScreen();
    expect(screen.getByLabelText('What was it for?')).toHaveDisplayValue('Dinner + taxi');
    await press('Save changes');
    await waitFor(() => expect(app.puts()).toHaveLength(2));
    const [a, b] = app.puts();
    expect(b!.body).toMatchObject({ baseVersion: 2, description: 'Dinner + taxi' });
    expect(b!.key).not.toBe(a!.key);
  });

  it('an expense that was deleted meanwhile says so', async () => {
    let gone = false;
    await openEdit({
      [`PUT ${ONE}`]: () => {
        gone = true;
        return err(409, 'EXPENSE_DELETED');
      },
      [`GET ${ONE}`]: () =>
        ok(gone ? detail({ deleted: true, version: 2, editedBy: bob }) : detail()),
    });
    await press('Save changes');
    expect(await screen.findByText('This expense was deleted.')).toBeOnTheScreen();
  });

  it('names the person who left when a change would move their balance', async () => {
    await openEdit({ [`PUT ${ONE}`]: () => err(409, 'MEMBER_LEFT', { names: ['Lee'] }) });
    await press('Save changes');
    expect(
      await screen.findByText('This would change the balance of Lee, who left the group.'),
    ).toBeOnTheScreen();
  });

  it('someone who left stays selectable in an old expense they are part of', async () => {
    const lee = { userId: G, displayName: 'Lee' };
    await openEdit({
      [`GET ${ONE}`]: () =>
        ok(
          detail({
            split: {
              type: 'equal',
              shares: [ann, lee].map((p) => ({ ...p, owedMinor: '5000', input: null })),
            },
          }),
        ),
    });
    await press(/^Split: Equally, 2 people/);
    expect(await screen.findByRole('checkbox', { name: 'Lee (left)' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Bob' })).not.toBeChecked();
  });
});

describe('ExpenseDetailScreen', () => {
  it('shows payers, shares and the history in words', async () => {
    await openDetail({
      [`GET ${ONE}`]: () => {
        const d = detail({ version: 2, editedBy: bob, editedAt: '2026-12-31T11:00:00.000Z' });
        return ok({
          ...d,
          history: [
            ...d.history,
            {
              version: 2,
              kind: 'edit',
              by: bob,
              at: '2026-12-31T11:00:00.000Z',
              description: 'Dinner',
              totalMinor: '10000',
              changed: ['amount', 'payers', 'split'],
            },
          ],
        });
      },
    });
    expect(screen.getByText('You added it: ₹100.00')).toBeOnTheScreen();
    expect(
      screen.getByText('Bob changed amount, who paid and the split: ₹100.00'),
    ).toBeOnTheScreen();
    expect(screen.getByText('Split: equally')).toBeOnTheScreen();
    expect(screen.getAllByText('₹50.00')).toHaveLength(2);
  });

  it('delete asks first; after a lost answer the same key is used again', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    let n = 0;
    const app = await openDetail({
      [`DELETE ${ONE}`]: () =>
        ++n === 1 ? 'offline' : ok(expense({ deleted: true, version: 2, payers: [] })),
    });
    await press('Delete');
    expect(app.deletes()).toHaveLength(0);
    await pressAlert(alert, 'Delete');
    expect(await screen.findByText(/No connection to the server/)).toBeOnTheScreen();
    await press('Delete');
    await pressAlert(alert, 'Delete');
    await waitFor(() => expect(screen.queryByText('History')).toBeNull());
    const [a, b] = app.deletes();
    expect(a!.path).toBe(`${ONE}?baseVersion=1`);
    expect(b!.key).toBe(a!.key);
  });

  it('a deleted expense is still readable, without buttons', async () => {
    await openDetail({
      [`GET ${ONE}`]: () =>
        ok(
          detail({
            deleted: true,
            version: 2,
            editedBy: bob,
            payers: [],
            split: { type: 'equal', shares: [] },
          }),
        ),
    });
    expect(screen.getByText('Bob deleted this expense.')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(within(screen.root!).queryByText('Paid by')).toBeNull();
  });
});
