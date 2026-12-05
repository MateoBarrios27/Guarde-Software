import { ClientProjectedNextMonthItem } from './ClientProjectedNextMonthDto';

// Define la estructura de un cliente en la tabla, coincidiendo con GetTableClientsDto
export interface TableClient {
  id: number;
  paymentIdentifier: number | null;
  fullName: string;
  city: string;
  balance: number;
  previousBalance: number; 
  interestAmount: number;   
  currentRent: number;    
  pendingSurcharge?: number;
  status: string; 
  departureStatus?: string | null;
  lockers: string[] | null;
  warehouseLockers?: WarehouseLockerItem[];
  nextPaymentDay?: Date | string | null;
  needsNextRentPlanning?: boolean;
  deactivationDate?: Date | string | null;
  active: boolean;
  color?: string;
  comment?: string;
  commentUpdatedAt?: Date | string | null;
  ivaCondition?: string;
  billingTypeId?: number;
  billingType?: string;
  preferredPaymentMethodId?: number;
  preferredPaymentMethod?: string;

  // Precomputed properties for rendering performance
  _isFutureMonth?: boolean;
  _bgColor?: string;
  _colorLight?: string | null;
  // Sigla del método de pago preferido (B, E, MP) y su nombre completo para el title.
  _paymentMethodCode?: string | null;
  _paymentMethodName?: string | null;
  _paymentMethodTone?: 'bank' | 'cash' | 'mp' | 'other' | null;
  // Next-month projection (see ClientProjectedNextMonthItem); only set while the projected view is on.
  _projection?: ClientProjectedNextMonthItem | null;
}

export interface WarehouseLockerItem {
  warehouse: string;
  lockers: string;
}


