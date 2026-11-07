export type ManualCashMovementType = 'OTHER_INCOME' | 'OTHER_EXPENSE';

type ManualAmountParts = {
  integerDigits: string;
  fractionDigits: string;
  hasDecimal: boolean;
  decimalSeparatorIndex: number | null;
};

type ManualCashRequestInput = {
  type: ManualCashMovementType;
  amount: string;
  classification: string;
  description?: string;
};

export type ManualCashAmountEdit = {
  previousValue: string;
  inputType: string;
  selectionStart?: number;
  selectionEnd?: number;
};

function isValidGrouping(groups: string[]) {
  return (
    groups.length > 1 &&
    groups[0] !== undefined &&
    groups[0].length >= 1 &&
    groups[0].length <= 3 &&
    groups.slice(1).every((group) => group.length === 3)
  );
}

function parseManualAmountParts(value: string): ManualAmountParts | null {
  if (value === '') {
    return {
      integerDigits: '',
      fractionDigits: '',
      hasDecimal: false,
      decimalSeparatorIndex: null,
    };
  }

  if (!/^[0-9.,]+$/.test(value)) {
    return null;
  }

  const periods = [...value.matchAll(/\./g)].map((match) => match.index ?? 0);
  const commas = [...value.matchAll(/,/g)].map((match) => match.index ?? 0);
  let integerDigits: string;
  let fractionDigits = '';
  let hasDecimal = false;
  let decimalSeparatorIndex: number | null = null;

  if (periods.length > 0 && commas.length > 0) {
    const decimalSeparator = periods.at(-1)! > commas.at(-1)! ? '.' : ',';
    const decimalSeparatorCount = decimalSeparator === '.' ? periods.length : commas.length;
    if (decimalSeparatorCount !== 1) {
      return null;
    }

    decimalSeparatorIndex = value.lastIndexOf(decimalSeparator);
    const groupingSeparator = decimalSeparator === '.' ? ',' : '.';
    const integerPart = value.slice(0, decimalSeparatorIndex);
    const fractionPart = value.slice(decimalSeparatorIndex + 1);
    const groups = integerPart.split(groupingSeparator);
    if (!isValidGrouping(groups) || fractionPart.includes(groupingSeparator)) {
      return null;
    }

    integerDigits = groups.join('');
    fractionDigits = fractionPart;
    hasDecimal = true;
  } else if (commas.length > 0) {
    if (commas.length !== 1) {
      return null;
    }

    decimalSeparatorIndex = commas[0] ?? 0;
    integerDigits = value.slice(0, decimalSeparatorIndex) || '0';
    fractionDigits = value.slice(decimalSeparatorIndex + 1);
    hasDecimal = true;
  } else if (periods.length > 1) {
    const groups = value.split('.');
    if (!isValidGrouping(groups)) {
      return null;
    }

    integerDigits = groups.join('');
  } else if (periods.length === 1) {
    const separatorIndex = periods[0] ?? 0;
    const integerPart = value.slice(0, separatorIndex);
    const fractionPart = value.slice(separatorIndex + 1);
    const isGrouping =
      integerPart.length >= 1 &&
      integerPart.length <= 3 &&
      integerPart !== '0' &&
      fractionPart.length === 3;

    if (isGrouping) {
      integerDigits = integerPart + fractionPart;
    } else {
      integerDigits = integerPart || '0';
      fractionDigits = fractionPart;
      hasDecimal = true;
      decimalSeparatorIndex = separatorIndex;
    }
  } else {
    integerDigits = value;
  }

  const normalizedInteger = integerDigits.replace(/^0+/, '') || '0';
  // CashMovement.amount is Decimal(12,2); reject excess precision rather than round it.
  if (fractionDigits.length > 2 || normalizedInteger.length > 10) return null;
  return { integerDigits, fractionDigits, hasDecimal, decimalSeparatorIndex };
}

function formatIntegerDigits(digits: string) {
  const normalized = digits.replace(/^0+(?=\d)/, '') || '0';
  return normalized.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function mapCaret(rawValue: string, value: string, rawCaret: number, parts: ManualAmountParts) {
  const caret = Math.max(0, Math.min(rawCaret, rawValue.length));
  const prefix = rawValue.slice(0, caret);
  const hasSyntheticLeadingZero =
    parts.decimalSeparatorIndex === 0 &&
    (rawValue[0] === '.' || rawValue[0] === ',') &&
    caret > 0;
  const logicalCharacters =
    (prefix.match(/[0-9]/g)?.length ?? 0) +
    (parts.decimalSeparatorIndex !== null && parts.decimalSeparatorIndex < caret ? 1 : 0) +
    (hasSyntheticLeadingZero ? 1 : 0);

  if (logicalCharacters === 0) {
    return 0;
  }

  let counted = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (/[0-9,]/.test(value[index] ?? '')) {
      counted += 1;
      if (counted === logicalCharacters) {
        return index + 1;
      }
    }
  }

  return value.length;
}

function normalizeManualCashEdit(value: string, caret: number, edit: ManualCashAmountEdit) {
  const previous = formatManualCashAmountInput(edit.previousValue);
  const pastedDigits = edit.inputType === 'insertFromPaste' && edit.selectionStart !== undefined &&
    /^[0-9]+$/.test(value.slice(edit.selectionStart, caret));
  const replacesAll = edit.selectionStart === 0 && edit.selectionEnd === edit.previousValue.length &&
    edit.inputType.startsWith('insert');
  if (!previous || previous.value !== edit.previousValue ||
      replacesAll || (edit.inputType === 'insertFromPaste' && !pastedDigits) ||
      (edit.inputType !== '' && edit.inputType !== 'insertText' &&
        edit.inputType !== 'insertFromPaste' && !edit.inputType.startsWith('delete'))) {
    return { value, caret };
  }

  const hasSelection = edit.selectionStart !== undefined && edit.selectionEnd !== undefined &&
    edit.selectionStart !== edit.selectionEnd;
  const removedGroupingSeparator = !hasSelection && edit.previousValue.length === value.length + 1 &&
    edit.previousValue[caret] === '.' &&
    edit.previousValue.slice(0, caret) + edit.previousValue.slice(caret + 1) === value;

  if (removedGroupingSeparator && edit.inputType === 'deleteContentForward') {
    value = value.slice(0, caret) + value.slice(caret + 1);
  } else if (removedGroupingSeparator && edit.inputType === 'deleteContentBackward') {
    value = value.slice(0, caret - 1) + value.slice(caret);
    caret -= 1;
  }

  let prefix = 0;
  while (prefix < Math.min(value.length, edit.previousValue.length) && value[prefix] === edit.previousValue[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (suffix < Math.min(value.length, edit.previousValue.length) - prefix &&
    value[value.length - suffix - 1] === edit.previousValue[edit.previousValue.length - suffix - 1]) {
    suffix += 1;
  }

  // Strip only pre-existing display groups; newly inserted periods introduce cents.
  let normalized = '';
  let normalizedCaret = 0;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]!;
    const inserted = index >= prefix && index < value.length - suffix;
    normalized += character === '.' ? (inserted ? ',' : '') : character;
    if (index < caret) normalizedCaret = normalized.length;
  }
  return { value: normalized, caret: normalizedCaret };
}

export function formatManualCashAmountInput(value: string, caret = value.length, edit?: ManualCashAmountEdit) {
  if (edit) {
    const normalized = normalizeManualCashEdit(value, caret, edit);
    value = normalized.value;
    caret = normalized.caret;
  }
  const parts = parseManualAmountParts(value);
  if (!parts) {
    return null;
  }

  if (value === '') {
    return { value: '', caret: 0 };
  }

  const integer = formatIntegerDigits(parts.integerDigits);
  const formatted = `${integer}${parts.hasDecimal ? `,${parts.fractionDigits}` : ''}`;

  return {
    value: formatted,
    caret: mapCaret(value, formatted, caret, parts),
  };
}

export function parseManualCashAmount(value: string) {
  const parts = parseManualAmountParts(value);
  if (!parts || value === '') {
    return null;
  }

  const normalized = `${parts.integerDigits || '0'}${parts.fractionDigits ? `.${parts.fractionDigits}` : ''}`;
  const amount = Number(normalized);
  return Number.isFinite(amount) ? amount : null;
}

export function createManualCashMovementRequest(input: ManualCashRequestInput) {
  const amount = parseManualCashAmount(input.amount);
  if (amount === null || amount <= 0) {
    return null;
  }

  const payload = {
    type: input.type,
    amount,
    classification: input.classification,
    ...(input.description ? { description: input.description } : {}),
  };

  return {
    path: '/cash-register/movements/manual',
    init: {
      method: 'POST' as const,
      body: JSON.stringify(payload),
    },
  };
}
