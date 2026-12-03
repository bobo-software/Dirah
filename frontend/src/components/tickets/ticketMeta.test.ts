import { describe, expect, it } from 'vitest';
import type { Ticket } from '../../api/tickets';
import { NO_FILTERS, matchesFilter, sortDoneLast } from './ticketMeta';

const DONE = 'status-done';
const OPEN = 'status-open';
const doneIds = new Set([DONE]);

function ticket(id: string, statusId: string, updatedAt: string, title = id, position = 0): Ticket {
  return {
    id,
    boardId: 'board',
    key: `DIRA-${id}`,
    number: 1,
    groupId: 'group',
    statusId,
    title,
    description: '',
    priority: 'none',
    dueDate: null,
    labels: [],
    position,
    statusPosition: 0,
    assigneeIds: [],
    commentCount: 0,
    createdBy: null,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt,
  };
}

describe('sortDoneLast', () => {
  const tickets = [
    ticket('1', OPEN, '2026-10-02T00:00:00.000Z', 'First', 0),
    ticket('2', DONE, '2026-10-03T00:00:00.000Z', 'Ship invites'),
    ticket('3', DONE, '2026-10-05T00:00:00.000Z', 'Fix login'),
    ticket('4', OPEN, '2026-10-04T00:00:00.000Z', 'Second', 1),
  ];

  it('keeps open tickets in board order and puts done tickets at the bottom', () => {
    expect(sortDoneLast(tickets, doneIds).map((item) => item.id)).toEqual(['1', '4', '3', '2']);
  });

  it('puts the most recently updated done ticket first', () => {
    expect(sortDoneLast(tickets, doneIds).filter((item) => item.statusId === DONE).map((item) => item.id)).toEqual([
      '3',
      '2',
    ]);
  });
});

describe('matchesFilter', () => {
  it('hides done tickets when showDone is off', () => {
    const filters = { ...NO_FILTERS, showDone: false };
    expect(matchesFilter(ticket('1', OPEN, '2026-10-02T00:00:00.000Z'), filters, doneIds)).toBe(true);
    expect(matchesFilter(ticket('2', DONE, '2026-10-03T00:00:00.000Z'), filters, doneIds)).toBe(false);
  });

  it('still applies text to visible tickets', () => {
    const filters = { ...NO_FILTERS, text: 'login' };
    expect(matchesFilter(ticket('3', DONE, '2026-10-05T00:00:00.000Z', 'Fix login'), filters, doneIds)).toBe(true);
    expect(matchesFilter(ticket('2', DONE, '2026-10-03T00:00:00.000Z', 'Ship invites'), filters, doneIds)).toBe(false);
  });
});
