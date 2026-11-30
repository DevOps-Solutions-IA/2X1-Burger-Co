import { formatMoney } from '../../lib/money-format';

// Match CashMovement.amount Decimal(12,2) without rounding user input.
const MAX_CASH_CENTS = 999_999_999_999;
const AMOUNT_ERROR = 'Ingresa un importe COP entre 0,01 y 9.999.999.999,99, con hasta 2 decimales.';

function cashCents(whole: string, fraction = '') {
  return Number(whole.replaceAll('.', '') + fraction.padEnd(2, '0'));
}

export function parseCashAmount(value: string): number | null {
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(value)) return null;
  const [whole = '', fraction] = value.split(',');
  const cents = cashCents(whole, fraction);
  return Number.isSafeInteger(cents) && cents > 0 && cents <= MAX_CASH_CENTS ? cents / 100 : null;
}

export function requireCashAmount(value: string, error = ''): number {
  const amount = parseCashAmount(value);
  if (error || amount === null) throw new Error(AMOUNT_ERROR);
  return amount;
}

export function editCashAmount(raw: string, caret = raw.length, edit?: {
  previousValue: string; inputType: string; selectionStart?: number | null; selectionEnd?: number | null;
}) {
  const noSelection = edit?.selectionStart != null && edit.selectionStart === edit.selectionEnd;
  if (edit && caret > 0 && raw[caret - 1] === '.' &&
    (edit.inputType === 'insertText' || raw.slice(0, caret - 1) + raw.slice(caret) === edit.previousValue)) {
    raw = raw.slice(0, caret - 1) + ',' + raw.slice(caret);
  }
  if (raw.startsWith(',')) {
    raw = '0' + raw;
    caret++;
  }
  const removedGroup = edit && noSelection && edit.previousValue.length === raw.length + 1 &&
    edit.previousValue[caret] === '.' &&
    edit.previousValue.slice(0, caret) + edit.previousValue.slice(caret + 1) === raw;
  if (removedGroup && edit.inputType === 'deleteContentBackward' && caret > 0) {
    raw = raw.slice(0, caret - 1) + raw.slice(caret);
    caret--;
  } else if (removedGroup && edit.inputType === 'deleteContentForward') {
    raw = raw.slice(0, caret) + raw.slice(caret + 1);
  }
  if (raw === '') return { value: '', caret: 0, error: '' };
  const [whole = '', fraction] = raw.split(',');
  const digits = whole.replaceAll('.', '');
  const cents = cashCents(whole, fraction);
  if (!/^\d[\d.]*(?:,\d{0,2})?$/.test(raw) || !Number.isSafeInteger(cents) || cents > MAX_CASH_CENTS) {
    return { value: raw, caret, error: AMOUNT_ERROR };
  }
  const amount = Number(digits);
  const formattedWhole = formatMoney(amount).replace(/^COP\s*/, '');
  // Keep the typed fraction, including a pending comma and explicit trailing zeros.
  const value = formattedWhole + (fraction === undefined ? '' : ',' + fraction);
  const comma = raw.indexOf(',');
  if (comma >= 0 && caret > comma) {
    return { value, caret: Math.min(value.length, formattedWhole.length + caret - comma), error: cents > 0 ? '' : AMOUNT_ERROR };
  }
  // Preserve the caret by digit position, not by formatted string length.
  const removedZeros = Math.max(0, digits.length - String(amount).length);
  let remaining = Math.max(0, raw.slice(0, caret).replace(/\D/g, '').length - removedZeros);
  let position = 0;
  while (position < value.length && remaining > 0) {
    if (/\d/.test(value[position] ?? '')) remaining--;
    position++;
  }
  return { value, caret: position, error: cents > 0 ? '' : AMOUNT_ERROR };
}

export function pasteCashAmount(current: string, pasted: string, start: number, end: number) {
  const plain = pasted.trim().replace(/^(?:COP\s*)?\$?\s*/i, '');
  const before = current.slice(0, start), after = current.slice(end);
  // Pasted dots must be real thousands groups: never reinterpret decimal-looking text.
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(plain) || !/^[\d.,]*$/.test(before + after)) {
    return { value: current, caret: start, error: AMOUNT_ERROR };
  }
  const prefix = before.replaceAll('.', '') + plain.replaceAll('.', '');
  const result = editCashAmount(prefix + after.replaceAll('.', ''), prefix.length);
  return result.error ? { value: current, caret: start, error: AMOUNT_ERROR } : result;
}
