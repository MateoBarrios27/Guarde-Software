export interface MovementStatisticsDTO {
  movementId: number;
  rentalId: number;
  movementDate: string;
  previousBalance: number;
  interestAmount: number;
  currentRent: number | null;
  balance: number;
}

export interface AccountMovementDTO {
  id: number;
  rentalId: number;
  movementDate: Date;
  movementType: 'DEBITO' | 'CREDITO';
  concept: string;
  amount: number;
  paymentId?: number; // Es nullable en la BD
}

/** Impacto de borrar un movimiento (GET AccountMovement/{id}/delete-impact). */
export interface MovementDeleteImpact {
  movementId: number;
  movementType: string;
  concept: string;
  amount: number;
  isRentDebit: boolean;
  isPlanned: boolean;
  isPaymentCredit: boolean;
  /** Parte del débito que ya cubren los pagos; al borrarlo queda a favor. */
  coveredAmount: number;
}
