import { BadRequestException } from '@nestjs/common';
import { resolveThermalPrinterSettings } from './thermal-printer-settings';

describe('local browser thermal printer settings', () => {
  it('keeps existing printing enabled and defaults to owner-selected 80 mm', () => {
    expect(resolveThermalPrinterSettings()).toEqual({ enabled: true, paperWidthMm: 80, mode: 'browser' });
    expect(resolveThermalPrinterSettings({})).toEqual({ enabled: true, paperWidthMm: 80, mode: 'browser' });
  });

  it('normalizes the optional reference without claiming a connected printer', () => {
    expect(resolveThermalPrinterSettings({ enabled: false, paperWidthMm: 58, mode: 'browser', printerName: '  USB PC  ' }))
      .toEqual({ enabled: false, paperWidthMm: 58, mode: 'browser', printerName: 'USB PC' });
    expect(resolveThermalPrinterSettings({ printerName: '   ' })).not.toHaveProperty('printerName');
    expect(resolveThermalPrinterSettings({ printerName: 'a'.repeat(120) }).printerName).toHaveLength(120);
  });

  it.each([
    null, [], 'browser', true, 80,
    { enabled: 'true' }, { enabled: 1 }, { enabled: null }, { enabled: undefined },
    { paperWidthMm: '80' }, { paperWidthMm: 57 }, { paperWidthMm: 80.5 }, { paperWidthMm: null },
    { mode: 'usb' }, { mode: 'raw' }, { mode: null },
    { printerName: 123 }, { printerName: null }, { printerName: 'a'.repeat(121) },
    { printerName: 'USB\nRAW' }, { printerName: '\u001b@printer' },
    { connected: true }, { health: 'PASS' }, { vendorQr: 'external' },
  ])('rejects malformed or unsupported configuration: %j', raw => {
    expect(() => resolveThermalPrinterSettings(raw)).toThrow(BadRequestException);
  });
});
