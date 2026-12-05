import { advanceCreditToApply, buildReceiptLines, buildRentPreviewConcept, countIssuedMonths, resolveCoverageStart } from './payment-concept.util';

describe('payment concepts', () => {
  it('describes the rent months being collected', () => {
    expect(buildRentPreviewConcept([{ year: 2026, month: 12 }])).toBe('Alquiler Diciembre 2026');
    expect(buildRentPreviewConcept([
      { year: 2026, month: 12 }, { year: 2027, month: 1 }, { year: 2027, month: 2 }
    ])).toBe('Alquiler Diciembre 2026, Enero 2027 y Febrero 2027');
  });

  it('starts a collection at the first unpaid rent month', () => {
    const november = { year: 2026, month: 11 };
    expect(resolveCoverageStart(november, false, november)).toEqual({ year: 2026, month: 12 });
    expect(resolveCoverageStart({ year: 2026, month: 12 }, false, november)).toEqual({ year: 2027, month: 1 });
    expect(resolveCoverageStart({ year: 2026, month: 10 }, false, november)).toEqual(november);
    expect(resolveCoverageStart({ year: 2026, month: 10 }, true, november)).toEqual({ year: 2026, month: 10 });
    expect(resolveCoverageStart(null, false, november)).toEqual(november);
  });

  it('counts already planned rents inside an advance (28/11 case)', () => {
    const november = { year: 2026, month: 11 };
    const december = { year: 2026, month: 12 };
    const may = { year: 2027, month: 5 };
    // Plan de diciembre a mayo pendiente: arranca en diciembre, no en mayo.
    expect(resolveCoverageStart(may, true, november, december)).toEqual(december);
    // Atraso anterior al mes del pago: se mantiene la regla de siempre (último débito).
    expect(resolveCoverageStart(may, true, november, { year: 2026, month: 10 })).toEqual(may);
    // Sin dato del primer impago, igual que antes.
    expect(resolveCoverageStart(december, true, november, null)).toEqual(december);
  });

  it('does not charge already issued plan months twice and discounts credit', () => {
    const december = { year: 2026, month: 12 };
    expect(countIssuedMonths(december, { year: 2027, month: 5 })).toBe(6);
    expect(countIssuedMonths(december, december)).toBe(1);
    expect(countIssuedMonths(december, null)).toBe(1);
    expect(advanceCreditToApply(532800, 88800)).toBe(88800);
    expect(advanceCreditToApply(50000, 88800)).toBe(50000);
    expect(advanceCreditToApply(532800, -1000)).toBe(0);
  });

  it('puts every stored concept on its own receipt line', () => {
    expect(buildReceiptLines(
      'Alquiler Octubre 2026: $ 88.800,00; Alquiler Noviembre 2026 (parcial): $ 50.000,50', 138800.5
    )).toEqual([
      { description: 'Alquiler Octubre 2026', amount: 88800 },
      { description: 'Alquiler Noviembre 2026 (parcial)', amount: 50000.5 }
    ]);
  });

  it('cleans receipts of payments stored with the previous format', () => {
    expect(buildReceiptLines(
      'Pago aplicado a Alquiler Octubre 2026: $ 88.800,00; Alquiler Noviembre 2026: $ 10,00 (parcial)', 88810
    )).toEqual([
      { description: 'Alquiler Octubre 2026', amount: 88800 },
      { description: 'Alquiler Noviembre 2026 (parcial)', amount: 10 }
    ]);
  });

  it('keeps the total when the stored concept was abbreviated', () => {
    expect(buildReceiptLines('Alquiler Octubre 2026: $ 100,00; +2 conceptos', 300)).toEqual([
      { description: 'Alquiler Octubre 2026', amount: 100 },
      { description: 'Otros 2 conceptos', amount: 200 }
    ]);
  });

  it('prefers the full detail returned when the payment is registered', () => {
    const detail = [{ description: 'Alquiler Octubre 2026', amount: 100 }, { description: 'Saldo a favor', amount: 5 }];
    expect(buildReceiptLines('Alquiler Octubre 2026: $ 100,00; +1 concepto', 105, detail)).toEqual(detail);
  });

  it('leaves free text and mismatching amounts on a single line', () => {
    expect(buildReceiptLines('Pago de alquiler; en efectivo', 100))
      .toEqual([{ description: 'Pago de alquiler; en efectivo', amount: 100 }]);
    expect(buildReceiptLines('Alquiler Octubre 2026: $ 200,00', 100))
      .toEqual([{ description: 'Alquiler Octubre 2026: $ 200,00', amount: 100 }]);
    expect(buildReceiptLines(null, 100)).toEqual([{ description: 'SERVICIO DE BAULERAS', amount: 100 }]);
  });
});
