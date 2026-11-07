import assert from 'node:assert/strict';
import test from 'node:test';

const amountModule = await import('./cash-manual-amount.ts').catch(() => ({}));

test('typing digits formats COP groups without moving the caret off the value', () => {
  assert.equal(typeof amountModule.formatManualCashAmountInput, 'function');

  assert.deepEqual(amountModule.formatManualCashAmountInput('1', 1), { value: '1', caret: 1 });
  assert.deepEqual(amountModule.formatManualCashAmountInput('12', 2), { value: '12', caret: 2 });
  assert.deepEqual(amountModule.formatManualCashAmountInput('123', 3), { value: '123', caret: 3 });
  assert.deepEqual(amountModule.formatManualCashAmountInput('1234', 4), {
    value: '1.234',
    caret: 5,
  });
  assert.deepEqual(amountModule.formatManualCashAmountInput('1234567', 4), {
    value: '1.234.567',
    caret: 5,
  });
});

test('pasting grouped COP values preserves thousands and decimal separators', () => {
  assert.deepEqual(amountModule.formatManualCashAmountInput('1.234.567,89', 12), {
    value: '1.234.567,89',
    caret: 12,
  });
});

test('pasting a dot-decimal amount normalizes it to Colombian separators', () => {
  assert.deepEqual(amountModule.formatManualCashAmountInput('1,234.56', 9), {
    value: '1.234,56',
    caret: 8,
  });
});

test('typing or pasting decimal cents preserves the fraction and maps the caret', () => {
  assert.deepEqual(amountModule.formatManualCashAmountInput('1234,50', 7), {
    value: '1.234,50',
    caret: 8,
  });
  assert.deepEqual(amountModule.formatManualCashAmountInput('1234.50', 7), {
    value: '1.234,50',
    caret: 8,
  });
});

test('a decimal entered without an integer part receives zero without losing caret position', () => {
  assert.deepEqual(amountModule.formatManualCashAmountInput(',5', 2), {
    value: '0,5',
    caret: 3,
  });
  assert.deepEqual(amountModule.formatManualCashAmountInput('.', 1), {
    value: '0,',
    caret: 2,
  });
});

test('editing before a grouping separator keeps the logical caret position', () => {
  assert.deepEqual(amountModule.formatManualCashAmountInput('123456', 2), {
    value: '123.456',
    caret: 2,
  });
});

test('invalid characters and malformed separators are rejected instead of changing value', () => {
  for (const invalid of ['-50', 'COP 500', '1..2', '1.2.3', '12a3']) {
    assert.equal(amountModule.formatManualCashAmountInput(invalid, invalid.length), null, invalid);
    assert.equal(amountModule.parseManualCashAmount(invalid), null, invalid);
  }
});

test('parsing grouped values and cents produces the numeric value sent to the API', () => {
  assert.equal(typeof amountModule.parseManualCashAmount, 'function');
  assert.equal(amountModule.parseManualCashAmount('1.234.567,89'), 1234567.89);
  assert.equal(amountModule.parseManualCashAmount('1.234'), 1234);
  assert.equal(amountModule.parseManualCashAmount('0,50'), 0.5);
  assert.equal(amountModule.parseManualCashAmount('0'), 0);
  assert.equal(amountModule.parseManualCashAmount(''), null);
});

test('manual movement request keeps endpoint, method, and JSON payload contract', () => {
  assert.equal(typeof amountModule.createManualCashMovementRequest, 'function');

  assert.deepEqual(
    amountModule.createManualCashMovementRequest({
      type: 'OTHER_EXPENSE',
      amount: '1.234.567,89',
      classification: 'Retiro de caja',
      description: 'Retiro de prueba',
    }),
    {
      path: '/cash-register/movements/manual',
      init: {
        method: 'POST',
        body: '{"type":"OTHER_EXPENSE","amount":1234567.89,"classification":"Retiro de caja","description":"Retiro de prueba"}',
      },
    },
  );

  assert.deepEqual(
    amountModule.createManualCashMovementRequest({
      type: 'OTHER_INCOME',
      amount: '250.000',
      classification: 'Ingreso extraordinario',
      description: '',
    }),
    {
      path: '/cash-register/movements/manual',
      init: {
        method: 'POST',
        body: '{"type":"OTHER_INCOME","amount":250000,"classification":"Ingreso extraordinario"}',
      },
    },
  );
});

test('manual movement request rejects invalid and non-positive amounts', () => {
  assert.equal(amountModule.createManualCashMovementRequest({
    type: 'OTHER_EXPENSE',
    amount: 'texto',
    classification: 'Retiro de caja',
  }), null);
  assert.equal(amountModule.createManualCashMovementRequest({
    type: 'OTHER_EXPENSE',
    amount: '0',
    classification: 'Retiro de caja',
  }), null);
});

test('amounts fit Decimal(12,2) without silently rounding or accepting malformed groups', () => {
  for (const value of ['1,234', '10000,001', '10.000.000.000', '1.23.456']) {
    assert.equal(amountModule.parseManualCashAmount(value), null, value);
    assert.equal(amountModule.createManualCashMovementRequest({
      type: 'OTHER_INCOME', amount: value, classification: 'Ingreso',
    }), null, value);
  }
  assert.equal(amountModule.parseManualCashAmount('9.999.999.999,99'), 9999999999.99);
});

test('backspace from 1.234 deletes a digit without turning thousands into cents', () => {
  const result = amountModule.formatManualCashAmountInput('1.23', 4, {
    previousValue: '1.234', inputType: 'deleteContentBackward',
  });
  assert.deepEqual(result, { value: '123', caret: 3 });
  const request = amountModule.createManualCashMovementRequest({
    type: 'OTHER_EXPENSE', amount: result.value, classification: 'Retiro de caja',
  });
  assert.equal(JSON.parse(request.init.body).amount, 123);
});

test('sequential typing preserves every integer and caret through ten digits', () => {
  const expected = ['1', '12', '123', '1.234', '12.345', '123.456',
    '1.234.567', '12.345.678', '123.456.789', '1.234.567.890'];
  let previousValue = '';
  for (const [index, digit] of [...'1234567890'].entries()) {
    const raw = previousValue + digit;
    const result = amountModule.formatManualCashAmountInput(raw, raw.length, {
      previousValue, inputType: 'insertText',
    });
    assert.deepEqual(result, { value: expected[index], caret: expected[index].length });
    assert.equal(amountModule.parseManualCashAmount(result.value), Number('1234567890'.slice(0, index + 1)));
    previousValue = result.value;
  }
});

test('Delete at a grouping separator removes the next digit instead of trapping the caret', () => {
  const result = amountModule.formatManualCashAmountInput('1234', 1, {
    previousValue: '1.234', inputType: 'deleteContentForward',
  });
  assert.deepEqual(result, { value: '134', caret: 1 });
  assert.equal(amountModule.parseManualCashAmount(result.value), 134);
});

test('backspace at a grouping separator removes the previous digit', () => {
  assert.deepEqual(amountModule.formatManualCashAmountInput('1234', 1, {
    previousValue: '1.234', inputType: 'deleteContentBackward',
  }), { value: '234', caret: 0 });
});

test('deleting a selection containing only the separator does not delete an extra digit', () => {
  assert.deepEqual(amountModule.formatManualCashAmountInput('1234', 1, {
    previousValue: '1.234', inputType: 'deleteContentForward', selectionStart: 1, selectionEnd: 2,
  }), { value: '1.234', caret: 1 });
});

test('editing grouped cents preserves the decimal and replacing a selection can introduce cents', () => {
  assert.deepEqual(amountModule.formatManualCashAmountInput('1.23,56', 4, {
    previousValue: '1.234,56', inputType: 'deleteContentBackward',
  }), { value: '123,56', caret: 3 });
  assert.deepEqual(amountModule.formatManualCashAmountInput('.34', 1, {
    previousValue: '1.234', inputType: 'insertText', selectionStart: 0, selectionEnd: 3,
  }), { value: '0,34', caret: 2 });
});

test('pasting decimal text is distinct from deleting a digit in the same raw text', () => {
  assert.deepEqual(amountModule.formatManualCashAmountInput('1.23', 4, {
    previousValue: '1.234', inputType: 'insertFromPaste', selectionStart: 0, selectionEnd: 5,
  }), { value: '1,23', caret: 4 });
  for (const value of ['1.234.567,89', '1,234,567.89']) {
    assert.equal(amountModule.formatManualCashAmountInput(value, value.length, {
      previousValue: '50.000', inputType: 'insertFromPaste', selectionStart: 0, selectionEnd: 6,
    }).value, '1.234.567,89');
  }
});

test('pasting digits inside a grouped value preserves the integer and caret', () => {
  assert.deepEqual(amountModule.formatManualCashAmountInput('1.2394.567', 5, {
    previousValue: '1.234.567', inputType: 'insertFromPaste', selectionStart: 4, selectionEnd: 4,
  }), { value: '12.394.567', caret: 5 });
});

test('paste rejects malformed single-period groups rather than treating precision as more pesos', () => {
  for (const value of ['1.2345', '12.3456']) {
    assert.equal(amountModule.formatManualCashAmountInput(value, value.length, {
      previousValue: '50.000', inputType: 'insertFromPaste', selectionStart: 0, selectionEnd: 6,
    }), null);
    assert.equal(amountModule.parseManualCashAmount(value), null);
  }
});

test('invalid edits and the eleventh digit cannot submit the previous valid value', () => {
  for (const [previousValue, raw] of [['50.000', '50.000a'], ['1.234.567.890', '1.234.567.8901']]) {
    const result = amountModule.formatManualCashAmountInput(raw, raw.length, { previousValue, inputType: 'insertText' });
    assert.equal(result, null);
    assert.equal(amountModule.createManualCashMovementRequest({
      type: 'OTHER_INCOME', amount: result?.value ?? raw, classification: 'Ingreso',
    }), null);
  }
});

test('multi-character text insertion preserves newly inserted cents instead of stripping their period', () => {
  assert.deepEqual(amountModule.formatManualCashAmountInput('1.234.50', 8, {
    previousValue: '1.234', inputType: 'insertText', selectionStart: 5, selectionEnd: 5,
  }), { value: '1.234,50', caret: 8 });
  assert.equal(amountModule.formatManualCashAmountInput('1.2345', 6, {
    previousValue: '50.000', inputType: 'insertText', selectionStart: 0, selectionEnd: 6,
  }), null);
});
