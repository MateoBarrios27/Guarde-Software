export interface CashFlowItem {
  id?: number;
  date?: string;
  description: string;
  comment?: string;
  depo: number;
  casa: number;
  isPaid: boolean;
  retiros: number;
  extras: number;
  iaia: number;
  // Celdas cargadas en dólares: con valor, el monto en pesos de esa columna es
  // usd * cotización del mes. null/undefined = la celda está en pesos.
  usdDepo?: number | null;
  usdCasa?: number | null;
  usdRetiros?: number | null;
  usdIaia?: number | null;
  isConfirmed?: boolean;
  displayOrder?: number;
  replicationState: number;
  color?: string;
  rowNum?: number;
  hasAdvances?: boolean;
  totalAdvances?: number;
  commentUpdatedAt?: string | Date | null;
}

export interface MonthlySummary {
  totalSystemIncome: number;    
  totalAdvancePayments: number; 
  totalManualExpenses: number;  
  netBalance: number;         
  pendingCollection: number; 
  abono: number; 
  ivaFacturaA: number;
  ivaFacturaB: number;
}

export interface FinancialAccount {
  id: number;
  name: string;
  type: string; 
  currency: string;
  balance: number;
  displayOrder: number;
  color?: string;
  /** Nota de la cuenta en el mes que se muestra (como el comentario de un movimiento). */
  comment?: string | null;
  commentUpdatedAt?: string | Date | null;
}

/** Origen de un cambio de saldo en el historial. */
export type AccountBalanceChangeSource = 'edit' | 'clear' | 'undo' | 'redo' | 'create' | 'delete';

/** Un cambio de saldo de una cuenta (GET cashflow/accounts/balance-history). */
export interface AccountBalanceHistoryEntry {
  id: number;
  accountId: number;
  accountName: string;
  currency: string;
  month: number;
  year: number;
  previousBalance: number;
  newBalance: number;
  delta: number;
  source: AccountBalanceChangeSource;
  userId?: number | null;
  userName: string;
  /** UTC, ISO con «Z». */
  changedAt: string;
}

export interface IvaCompra {
  id?: number;
  month: number;
  year: number;
  date: string; 
  amount: number;
  comment?: string;
}

