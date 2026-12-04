import { registerLocaleData } from '@angular/common';
import localeEsAr from '@angular/common/locales/es-AR';
import { buildMovementDeleteConfirmation } from './movement-delete-confirmation.util';
import type { MovementDeleteImpact } from '../../core/dtos/accountMovement/account-movement.dto';

registerLocaleData(localeEsAr, 'es-AR');

const base: MovementDeleteImpact = {
  movementId: 1, movementType: 'DEBITO', concept: 'Alquiler Noviembre 2026', amount: 88800,
  isRentDebit: true, isPlanned: false, isPaymentCredit: false, coveredAmount: 0
};

describe('movement delete confirmation', () => {
  it('keeps the generic message when nothing is covered or the impact is unknown', () => {
    expect(buildMovementDeleteConfirmation(null).title).toBeUndefined();
    expect(buildMovementDeleteConfirmation({ ...base, isPlanned: true }).message)
      .toBe('Esta acción no se puede revertir. Se eliminará este movimiento.');
  });

  it('warns how much a paid rent leaves in favour of the client', () => {
    const options = buildMovementDeleteConfirmation({ ...base, coveredAmount: 88800 });
    expect(options.title).toBe('Este alquiler ya está pago');
    expect(options.message).toBe('Si borrás el alquiler de Noviembre 2026, ');
    expect(options.highlightedText).toContain('88.800,00');
    expect(options.highlightedText).toContain('vuelven a la cuenta del cliente');
    expect(options.messageSuffix).toContain('cubre otros débitos pendientes o queda a favor');
    expect(options.confirmText).toBe('Borrar igual');
  });

  it('distinguishes a partially paid rent and a non-rent debit', () => {
    expect(buildMovementDeleteConfirmation({ ...base, coveredAmount: 40000 }).title)
      .toBe('Este alquiler está pago en parte');
    const fee = buildMovementDeleteConfirmation({
      ...base, concept: 'Interés por mora de Octubre 2026', isRentDebit: false, amount: 9000, coveredAmount: 9000
    });
    expect(fee.title).toBe('Este débito ya está pago');
    expect(fee.message).toBe('Si borrás este débito, ');
  });
});
