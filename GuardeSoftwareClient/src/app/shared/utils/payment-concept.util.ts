/**
 * Conceptos de cobro: vista previa del modal y líneas del recibo.
 * El formato guardado por la API es «Concepto: $ importe» separado por «; »
 * (PaymentService.ComposeSmartPaymentConcept).
 */

export interface PaymentConceptLine {
  description: string;
  amount: number;
}

export interface CoverageMonth {
  year: number;
  month: number;
}

/**
 * Primer mes que cubre un cobro, igual que PaymentProjectionPlanner: el último alquiler
 * debitado si sigue pendiente; si está pago y es del mes del cobro o posterior, el siguiente.
 * Si el primer alquiler impago es del mes del cobro o posterior (pago planificado, sin atraso),
 * el cobro arranca en ese mes: los meses ya debitados cuentan dentro del adelanto.
 */
export function resolveCoverageStart(
  lastRent: CoverageMonth | null,
  lastRentPending: boolean,
  selected: CoverageMonth,
  firstOpenRent: CoverageMonth | null = null
): CoverageMonth {
  if (!lastRent) return selected;
  if (lastRentPending) {
    return firstOpenRent && firstOpenRent.year * 12 + firstOpenRent.month >= selected.year * 12 + selected.month
      ? firstOpenRent
      : lastRent;
  }
  if (lastRent.year * 12 + lastRent.month < selected.year * 12 + selected.month) return selected;
  return lastRent.month === 12
    ? { year: lastRent.year + 1, month: 1 }
    : { year: lastRent.year, month: lastRent.month + 1 };
}

/**
 * Meses de la ventana que ya tienen alquiler debitado (desde el inicio hasta el último
 * débito pendiente). La deuda actual ya los incluye: el desglose no los vuelve a sumar
 * y un adelanto nunca termina antes que ellos. Mínimo 1.
 */
export function countIssuedMonths(start: CoverageMonth, lastPendingRent: CoverageMonth | null): number {
  if (!lastPendingRent) return 1;
  return Math.max(1, (lastPendingRent.year * 12 + lastPendingRent.month) - (start.year * 12 + start.month) + 1);
}

/** Saldo a favor sin aplicar que se descuenta del total sugerido de un adelanto. */
export function advanceCreditToApply(monthsTotal: number, clientBalance: number): number {
  const credit = clientBalance > 0 ? Math.round(clientBalance * 100) / 100 : 0;
  return Math.max(0, Math.min(monthsTotal, credit));
}

const MONTH_NAMES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
];

/** Cobros registrados antes del cambio de formato. */
const LEGACY_PREFIX = /^\s*pago aplicado a\s+/i;
const FRAGMENT = /^(.+?):\s*\$\s*([\d.]+(?:,\d+)?)\s*(\(parcial\))?$/i;
const OMITTED = /^\+(\d+) conceptos?$/i;

/** «Alquiler Diciembre 2026» o «Alquiler Diciembre 2026, Enero 2027 y Febrero 2027». `month` va de 1 a 12. */
export function buildRentPreviewConcept(months: readonly { year: number; month: number }[]): string {
  const labels = months.map(item => `${MONTH_NAMES[item.month - 1]} ${item.year}`);
  if (labels.length === 0) return 'Alquiler';
  if (labels.length === 1) return `Alquiler ${labels[0]}`;
  return `Alquiler ${labels.slice(0, -1).join(', ')} y ${labels[labels.length - 1]}`;
}

/**
 * Una línea de recibo por concepto. Usa el detalle de la API si lo hay; si no, separa
 * el concepto guardado. Las líneas siempre suman `total`: lo que no entró en el
 * concepto queda en «Otros conceptos» y un texto libre queda en una sola línea.
 */
export function buildReceiptLines(
  concept: string | null | undefined,
  total: number,
  detail?: readonly PaymentConceptLine[] | null
): PaymentConceptLine[] {
  const cents = (value: number) => Math.round(value * 100);
  const sum = (lines: readonly PaymentConceptLine[]) =>
    lines.reduce((acc, line) => acc + cents(line.amount), 0);

  if (detail?.length && sum(detail) === cents(total)) {
    return detail.map(line => ({ description: line.description, amount: line.amount }));
  }

  const text = (concept ?? '').replace(LEGACY_PREFIX, '').trim() || 'SERVICIO DE BAULERAS';
  const single = [{ description: text, amount: total }];

  const lines: PaymentConceptLine[] = [];
  let omitted = 0;
  for (const fragment of text.split(';').map(part => part.trim()).filter(Boolean)) {
    const omittedMatch = OMITTED.exec(fragment);
    if (omittedMatch) {
      omitted = Number(omittedMatch[1]);
      continue;
    }
    const match = FRAGMENT.exec(fragment);
    if (!match) return single;
    const partial = match[3] ? ' (parcial)' : '';
    lines.push({
      description: `${match[1].trim()}${partial}`,
      amount: Number(match[2].replace(/\./g, '').replace(',', '.'))
    });
  }

  if (lines.length === 0) return single;

  const remainder = cents(total) - sum(lines);
  if (remainder < 0) return single;
  if (remainder > 0) {
    lines.push({
      description: omitted > 1 ? `Otros ${omitted} conceptos` : 'Otros conceptos',
      amount: remainder / 100
    });
  }
  return lines;
}
