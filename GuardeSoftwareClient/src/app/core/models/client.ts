
export interface Client{
    id: number;
    paymentIdentifier: number;
    fullName: string;
    registrationDate: Date;
    notes: string;
    dni: string;
    cuit: string;
    preferredPaymentMethod: number;
    ivaCondition: string;
    departureStatus?: string | null;
    balance?: number;
    previousBalance?: number;
    currentRent?: number;
    increaseAnchorDate?: string;
    pendingSurcharge?: number;
    interestAmount?: number;
    lastGeneratedMonthYear?: string;
    lastRentPending?: boolean;
    nextPaymentDay?: Date | string | null;
    nextIncreaseDay?: Date | string | null;
    plannedPaymentAmount?: number;
    hasPlannedPayment?: boolean;
    isSixMonthPromotion?: boolean;
}

