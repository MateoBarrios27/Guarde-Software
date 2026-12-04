import { Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../../../environments/environments';
import { AccountBalanceChangeSource, AccountBalanceHistoryEntry, CashFlowItem, FinancialAccount, MonthlySummary } from '../../models/cash';

@Injectable({
  providedIn: 'root'
})
export class CashService {
  private apiUrl = `${environment.apiUrl}/cashflow`;

  constructor(private http: HttpClient) {}

  getItems(month: number, year: number): Observable<CashFlowItem[]> {
    const params = new HttpParams().set('month', month).set('year', year);
    return this.http.get<CashFlowItem[]>(`${this.apiUrl}/items`, { params });
  }

  upsertItem(item: CashFlowItem, month: number, year: number): Observable<number> {
    const params = new HttpParams().set('month', month).set('year', year);
    return this.http.post<number>(`${this.apiUrl}/items`, item, { params });
  }

  deleteItem(id: number): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/items/${id}`);
  }

  getMonthlySummary(month: number, year: number): Observable<MonthlySummary> {
    const params = new HttpParams().set('month', month).set('year', year);
    return this.http.get<MonthlySummary>(`${this.apiUrl}/summary`, { params });
  }

  getAccounts(month: number, year: number): Observable<FinancialAccount[]> {
    const params = new HttpParams().set('month', month).set('year', year);
    return this.http.get<FinancialAccount[]>(`${this.apiUrl}/accounts`, { params });
  }

  /** `source` queda en el historial de saldos: edición a mano, vaciado (×), deshacer o rehacer. */
  updateAccountBalance(id: number, newBalance: number, month: number, year: number, source: AccountBalanceChangeSource = 'edit'): Observable<void> {
    const params = new HttpParams().set('month', month).set('year', year);
    return this.http.put<void>(`${this.apiUrl}/accounts/${id}`, { balance: newBalance, source }, { params });
  }

  /** Historial de saldos: sin `accountName`, los cambios del mes; con él, los de esa cuenta en todos los meses. */
  getAccountBalanceHistory(month: number, year: number, accountName?: string | null): Observable<AccountBalanceHistoryEntry[]> {
    let params = new HttpParams().set('month', month).set('year', year);
    if (accountName) params = params.set('accountName', accountName);
    return this.http.get<AccountBalanceHistoryEntry[]>(`${this.apiUrl}/accounts/balance-history`, { params });
  }

  createAccount(account: FinancialAccount, month: number, year: number): Observable<number> {
    const params = new HttpParams().set('month', month).set('year', year);
    return this.http.post<number>(`${this.apiUrl}/accounts`, account, { params });
  }

  deleteAccount(id: number): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/accounts/${id}`);
  }

  updateItemsOrder(itemsOrder: { id?: number, displayOrder: number }[]) {
    return this.http.post(`${this.apiUrl}/update-order`, itemsOrder);
  }

   updateAccountsOrder(accountsOrder: { id: number, displayOrder: number }[]) {
    return this.http.post(`${this.apiUrl}/update-accounts-order`, accountsOrder);
  }

  getUsdRate(month: number, year: number): Observable<number> {
    const params = new HttpParams().set('month', month).set('year', year);
    return this.http.get<number>(`${this.apiUrl}/usd-rate`, { params });
  }

  updateUsdRate(rate: number, month: number, year: number): Observable<void> {
    const params = new HttpParams().set('month', month).set('year', year);
    return this.http.post<void>(`${this.apiUrl}/usd-rate`, { balance: rate }, { params });
  }

  updateAccountColor(id: number, color: string | null | undefined): Observable<void> {
    return this.http.put<void>(`${this.apiUrl}/${id}/color`, { color });
  }

  updateItemColor(id: number, color: string): Observable<void> {
    return this.http.put<void>(`${this.apiUrl}/items/${id}/color`, { color });
  }

  updateAccountName(id: number, name: string): Observable<any> {
    return this.http.put(`${this.apiUrl}/accounts/${id}/name`, { name });
  }

  /** Guarda (o borra, con texto vacío) la nota de una cuenta; devuelve la fecha de modificación del servidor. */
  updateAccountComment(id: number, comment: string): Observable<{ commentUpdatedAt: string | null }> {
    return this.http.put<{ commentUpdatedAt: string | null }>(`${this.apiUrl}/accounts/${id}/comment`, { comment });
  }

  getIvaCompras(month: number, year: number): Observable<any[]> {
    return this.http.get<any[]>(`${this.apiUrl}/iva-compras?month=${month}&year=${year}`);
  }

  addIvaCompra(ivaCompra: any): Observable<number> {
    return this.http.post<number>(`${this.apiUrl}/iva-compras`, ivaCompra);
  }

  deleteIvaCompra(id: number): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/iva-compras/${id}`);
  }

  getHistoricalReport(fromDate: string, toDate: string): Observable<CashFlowItem[]> {
    return this.http.get<CashFlowItem[]>(`${this.apiUrl}/historical`, {
      params: { fromDate, toDate }
    });
  }

  // --- Adelantos (Pagos Parciales) ---
  getAdvances(itemId: number): Observable<any[]> {
    return this.http.get<any[]>(`${this.apiUrl}/items/${itemId}/advances`);
  }

  addAdvance(itemId: number, advance: any): Observable<number> {
    return this.http.post<number>(`${this.apiUrl}/items/${itemId}/advances`, advance);
  }

  deleteAdvance(id: number): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/advances/${id}`);
  }
}