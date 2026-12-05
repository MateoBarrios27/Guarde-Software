import type { MovementDeleteImpact } from '../../core/dtos/accountMovement/account-movement.dto';
import type { DeleteConfirmationOptions } from '../services/delete-confirmation.service';

const GENERIC_MESSAGE = 'Esta acción no se puede revertir. Se eliminará este movimiento.';

function formatMoney(value: number): string {
  return '$ ' + value.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** "Alquiler Noviembre 2026 (Planificado)" → "Noviembre 2026". */
function monthLabel(concept: string): string {
  return concept.replace(/^\s*alquiler\s+/i, '').replace(/\s*\(planificado\)\s*$/i, '').trim();
}

/**
 * Texto del confirm al borrar un movimiento. Si el débito ya está cubierto por pagos,
 * avisa cuánto queda a favor del cliente (solo advierte, no bloquea).
 */
export function buildMovementDeleteConfirmation(impact: MovementDeleteImpact | null): DeleteConfirmationOptions {
  if (!impact || !(impact.coveredAmount > 0)) return { message: GENERIC_MESSAGE };

  const covered = Math.round(impact.coveredAmount * 100) / 100;
  const isFull = covered >= impact.amount;
  const subject = impact.isRentDebit ? `el alquiler de ${monthLabel(impact.concept)}` : 'este débito';

  return {
    title: impact.isRentDebit
      ? (isFull ? 'Este alquiler ya está pago' : 'Este alquiler está pago en parte')
      : (isFull ? 'Este débito ya está pago' : 'Este débito está pago en parte'),
    message: `Si borrás ${subject}, `,
    highlightedText: `${formatMoney(covered)} vuelven a la cuenta del cliente`,
    messageSuffix: (impact.isRentDebit ? ' y ese mes queda sin débito' : '')
      + '. Ese dinero cubre otros débitos pendientes o queda a favor. Esta acción no se puede revertir.',
    confirmText: 'Borrar igual'
  };
}
