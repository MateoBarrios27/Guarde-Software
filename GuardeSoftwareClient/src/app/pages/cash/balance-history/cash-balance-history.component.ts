import { Component, EventEmitter, HostListener, Input, OnDestroy, OnInit, Output, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { A11yModule } from '@angular/cdk/a11y';
import { Subscription, debounceTime } from 'rxjs';
import { CashService } from '../../../core/services/cash-service/cash.service';
import { CashSignalrService } from '../../../core/services/cash-signalr/cash-signalr.service';
import { AccountBalanceHistoryEntry, FinancialAccount } from '../../../core/models/cash';
import { IconComponent } from '../../../shared/components/icon/icon.component';

interface HistoryDayGroup {
  key: string;
  label: string;
  entries: AccountBalanceHistoryEntry[];
}

const SOURCE_LABELS: Record<string, string> = {
  clear: 'Vaciado',
  undo: 'Deshacer',
  redo: 'Rehacer',
  create: 'Alta de cuenta',
  delete: 'Baja de cuenta'
};

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const PAGE_SIZE = 300;

/**
 * Historial de saldo de una cuenta de Caja: cada cambio con fecha, monto y usuario, en todos los meses.
 * Estética de la tabla de IVA Compras, simplificada: cabecera Guarde con la cuenta y lista por día.
 * Se actualiza solo cuando alguien cambia la Caja (CashUpdated).
 */
@Component({
  selector: 'app-cash-balance-history',
  standalone: true,
  imports: [CommonModule, A11yModule, IconComponent],
  templateUrl: './cash-balance-history.component.html',
  styleUrls: ['./cash-balance-history.component.css']
})
export class CashBalanceHistoryComponent implements OnInit, OnDestroy {
  /** Cuenta cuyo historial se muestra (botón de historial de su fila). */
  @Input({ required: true }) account!: FinancialAccount;
  @Output() closed = new EventEmitter<void>();

  entries: AccountBalanceHistoryEntry[] = [];
  groups: HistoryDayGroup[] = [];
  loading = false;
  loadFailed = false;
  /** Ids que llegaron con la última actualización en vivo, para resaltarlos un momento. */
  freshIds = new Set<number>();

  private requestSeq = 0;
  private liveSubscription?: Subscription;
  private freshTimer?: ReturnType<typeof setTimeout>;

  private readonly cashService = inject(CashService);
  private readonly cashSignalr = inject(CashSignalrService);

  ngOnInit(): void {
    this.load();
    this.liveSubscription = this.cashSignalr.onCashUpdated$
      .pipe(debounceTime(350))
      .subscribe(() => this.load(true));
  }

  ngOnDestroy(): void {
    this.liveSubscription?.unsubscribe();
    if (this.freshTimer) clearTimeout(this.freshTimer);
  }

  @HostListener('document:keydown.escape')
  close(): void {
    this.closed.emit();
  }

  get accountName(): string {
    return this.account?.name?.trim() || 'Cuenta sin nombre';
  }

  get accountColor(): string {
    return this.account?.color || '#1f2937';
  }

  get hitLimit(): boolean {
    return this.entries.length >= PAGE_SIZE;
  }

  load(silent = false): void {
    const seq = ++this.requestSeq;
    if (!silent) this.loading = true;
    // Con nombre de cuenta el backend ignora mes y año (trae todos los meses); van sólo porque el endpoint los pide.
    const today = new Date();
    this.cashService.getAccountBalanceHistory(today.getMonth() + 1, today.getFullYear(), this.account?.name?.trim() || null).subscribe({
      next: data => {
        if (seq !== this.requestSeq) return;
        const known = new Set(this.entries.map(e => e.id));
        const fresh = silent && known.size > 0 ? data.filter(e => !known.has(e.id)).map(e => e.id) : [];
        this.entries = data;
        this.groups = this.groupByDay(data);
        this.loading = false;
        this.loadFailed = false;
        this.markFresh(fresh);
      },
      error: () => {
        if (seq !== this.requestSeq) return;
        this.loading = false;
        // Una actualización en vivo fallida no borra lo que ya se ve.
        if (!silent || this.entries.length === 0) this.loadFailed = true;
      }
    });
  }

  currencySymbol(currency: string | null | undefined): string {
    return currency === 'USD' ? 'U$D' : '$';
  }

  sourceLabel(entry: AccountBalanceHistoryEntry): string | null {
    return SOURCE_LABELS[entry.source] ?? null;
  }

  monthLabel(entry: AccountBalanceHistoryEntry): string {
    const name = MONTHS[entry.month - 1] ?? '';
    return `${name.charAt(0).toUpperCase()}${name.slice(1, 3)} ${entry.year}`;
  }

  initial(name: string): string {
    return (name || '?').trim().charAt(0).toUpperCase() || '?';
  }

  trackById(_: number, entry: AccountBalanceHistoryEntry): number {
    return entry.id;
  }

  trackByKey(_: number, group: HistoryDayGroup): string {
    return group.key;
  }

  private groupByDay(entries: AccountBalanceHistoryEntry[]): HistoryDayGroup[] {
    const today = this.dayKey(new Date());
    const yesterdayDate = new Date();
    yesterdayDate.setDate(yesterdayDate.getDate() - 1);
    const yesterday = this.dayKey(yesterdayDate);

    const groups: HistoryDayGroup[] = [];
    for (const entry of entries) {
      const date = new Date(entry.changedAt);
      const key = this.dayKey(date);
      let group = groups[groups.length - 1];
      if (!group || group.key !== key) {
        const longDate = `${date.getDate()} de ${MONTHS[date.getMonth()]}${date.getFullYear() !== new Date().getFullYear() ? ' de ' + date.getFullYear() : ''}`;
        const label = key === today ? `Hoy · ${longDate}` : key === yesterday ? `Ayer · ${longDate}` : longDate;
        group = { key, label, entries: [] };
        groups.push(group);
      }
      group.entries.push(entry);
    }
    return groups;
  }

  private dayKey(date: Date): string {
    return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  }

  private markFresh(ids: number[]): void {
    if (ids.length === 0) return;
    this.freshIds = new Set(ids);
    if (this.freshTimer) clearTimeout(this.freshTimer);
    this.freshTimer = setTimeout(() => { this.freshIds = new Set(); }, 2600);
  }
}
