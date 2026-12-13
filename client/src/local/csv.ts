import type { StoredBoard } from './model';
import { orderedCards } from './model';

export const CSV_HEADER = ['board', 'column', 'position', 'title', 'description', 'labels', 'due', 'updated_at'];

/** A cell that a spreadsheet would run as a formula gets a leading quote, so a card title cannot execute. */
function safe(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function cell(value: string): string {
  const text = safe(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The cards of one board as CSV: one row per card in column order, with a header row. Lines end with CRLF. */
export function cardsToCsv(board: Pick<StoredBoard, 'title' | 'columns' | 'cards'>): string {
  const names = new Map(board.columns.map((c) => [c.id, c.title]));
  const rows = orderedCards(board).map((card) => [
    board.title,
    names.get(card.column) ?? card.column,
    String(card.position + 1),
    card.title,
    card.content,
    (card.labels ?? []).join('; '),
    card.due ?? '',
    card.updated_at,
  ]);
  return [CSV_HEADER, ...rows].map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
