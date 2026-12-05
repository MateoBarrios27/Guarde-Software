import { AfterViewInit, ChangeDetectorRef, Component, ElementRef, HostListener, NgZone, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { CdkConnectedOverlay, CdkOverlayOrigin, ConnectedPosition, OverlayModule } from '@angular/cdk/overlay';
import { CashService } from '../../core/services/cash-service/cash.service';
import { CashPresenceEntry, CashSignalrService } from '../../core/services/cash-signalr/cash-signalr.service';
import { Subject, Subscription } from 'rxjs';
import { debounceTime, groupBy, mergeMap } from 'rxjs/operators';
import Swal from '../../shared/services/ui-alert.service';
import { IconComponent } from "../../shared/components/icon/icon.component";
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { CashFlowItem, FinancialAccount, MonthlySummary } from '../../core/models/cash';
import { CurrencyFormatDirective } from '../../shared/directives/currency-format.directive';
import { CdkDragDrop, DragDropModule, moveItemInArray } from '@angular/cdk/drag-drop';
import { ScrollingModule } from '@angular/cdk/scrolling';
import { DeleteConfirmationService } from '../../shared/services/delete-confirmation.service';
import { CashReceivablesComponent } from './receivables/cash-receivables.component';
import { CashBalanceHistoryComponent } from './balance-history/cash-balance-history.component';
import { MonthPickerComponent } from '../../shared/components/month-picker/month-picker.component';

// --- Structure Historial (CTRL+Z) ---
export type ActionType =
  | 'ACCOUNT_EDIT'
  | 'ACCOUNT_CREATE'
  | 'ACCOUNT_DELETE'
  | 'ITEM_EDIT'
  | 'ITEM_CREATE'
  | 'ITEM_DELETE'
  | 'IVA_CREATE'
  | 'IVA_DELETE'
  | 'ADVANCE_CREATE'
  | 'ADVANCE_DELETE';

export interface UndoAction {
  type: ActionType;
  targetId?: number; 
  oldState?: any;
  newState?: any;
  anchorMonth: number;
  anchorYear: number;
}

type CashFilterTagState = 'none' | 'include' | 'exclude';
type CashFilterTagGroup = 'payment' | 'amount' | 'replication';
type CashAmountField = 'depo' | 'casa' | 'retiros' | 'iaia';
type CashUsdField = 'usdDepo' | 'usdCasa' | 'usdRetiros' | 'usdIaia';

@Component({ 
  selector: 'app-cash',
  templateUrl: './cash.component.html',
  styleUrls: ['./cash.component.css'],
  imports: [IconComponent, CommonModule, FormsModule, CurrencyFormatDirective, DragDropModule, ScrollingModule, OverlayModule, CashReceivablesComponent, CashBalanceHistoryComponent, MonthPickerComponent]
})
export class CashComponent implements OnInit, AfterViewInit, OnDestroy {
  showReceivablesModal = false;
  private nextCashClientRowKey = 0;

  currentDate = new Date();
  selectedMonth = this.currentDate.getMonth() + 1;
  selectedYear = this.currentDate.getFullYear();
  cashNotesDesktop = typeof window === 'undefined' || window.innerWidth >= 768;
  activeCommentItem: CashFlowItem | null = null;
  private activeNoteOverlay?: CdkConnectedOverlay;
  private activeNoteOrigin?: CdkOverlayOrigin;
  isCommentPinned: boolean = false;
  private commentHoverTimer: any = null;
  private commentLeaveTimer: any = null;

  // --- Notas de las cuentas (mismo comportamiento que el comentario de un movimiento) ---
  // El popup va en un overlay de CDK: la tabla de cuentas recorta (overflow) y cortaría la nota de las últimas filas.
  // No se le pasa una estrategia de scroll compartida: CDK no deja asociar una misma instancia a varios overlays (uno por
  // fila) y falla con «Scroll strategy has already been attached»; el valor por defecto crea una por overlay y reposiciona.
  readonly accountNotePositions: ConnectedPosition[] = [
    { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 6 },
    { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: -6 },
  ];
  readonly accountNoteMaxLength = 2000;
  activeCommentAccount: FinancialAccount | null = null;
  isAccountCommentPinned = false;
  private accountCommentHoverTimer: any = null;
  private accountCommentLeaveTimer: any = null;
  /** Texto de la nota tal como estaba guardada al abrir el popup: sólo se guarda en el servidor si cambió. */
  private accountCommentBaseline = '';
  items: CashFlowItem[] = [];

  summary: MonthlySummary = {
    totalSystemIncome: 0,
    totalAdvancePayments: 0,
    totalManualExpenses: 0,
    netBalance: 0,
    pendingCollection: 0,
    abono: 0,
    ivaFacturaA: 0,
    ivaFacturaB: 0
  };

  accounts: FinancialAccount[] = [];
  
  // Totales estáticos para el Panel Izquierdo (Siempre es el mes seleccionado)
  totals = { depo: 0, casa: 0, pagado: 0, retiros: 0, extras: 0, iaia: 0, aPagar: 0, faltaPagar: 0 };
  
  // Array de columnas visibles guardado en localstorage para recordar la selección
  visibleColumns: string[] = ['depo', 'casa', 'iaia', 'retiros'];

  // Para evitar que el scroll salte al recargar los datos
  trackById(index: number, item: any): number | string {
    if (item?.id !== undefined && item?.id !== null && item.id !== 0) {
      return `cash-item-${item.id}`;
    }

    const clientKey = item?.__cashClientKey;
    return clientKey ? `cash-new-${clientKey}` : `cash-index-${index}`;
  }
  
  // Totales dinámicos para el Footer de la Tabla (Cambian con la búsqueda)
  tableTotals = { depo: 0, casa: 0, retiros: 0, extras: 0, iaia: 0, pagado: 0 };

  accountTotals = { 
    ars: { total: 0, banks: 0, cash: 0, others: 0 },
    usd: { total: 0, banks: 0, cash: 0, others: 0 }
  };

  usdExchangeRate: number = 1;
  private saveSubject = new Subject<CashFlowItem>();
  isLoading = false;
  
  // --- VARIABLES DE BÚSQUEDA Y RANGO ---
  searchTerm: string = '';
  searchDateFrom: string = '';
  searchDateTo: string = '';
  cashDatePickerField: 'from' | 'to' | null = null;
  cashDatePickerMonth = this.selectedMonth;
  cashDatePickerYear = this.selectedYear;
  itemDatePickerItem: CashFlowItem | null = null;
  itemDatePickerPosition = { top: 0, left: 0 };
  readonly cashCalendarWeekdays = ['Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá', 'Do'];
  readonly cashCalendarMonths = [
    'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
  ];
  isHistoricalView: boolean = false; 
  filteredItems: any[] = [];
  private historicalFilterRequestSequence = 0;

  // --- FILTROS INCLUSIVOS / EXCLUYENTES DE CAJA ---
  showCashFilters = false;
  cashFiltersPopoverReady = false;
  cashFiltersPopoverPosition = { top: 0, left: 0, maxHeight: 820 };
  public readonly cashPaymentFilterOptions = [
    { value: 'paid', label: 'Pagó' },
    { value: 'unpaid', label: 'No pagó' },
    { value: 'partial', label: 'Parcial' }
  ];
  public readonly cashAmountFilterOptions = [
    { value: 'depo', label: 'Depo' },
    { value: 'casa', label: 'Casa' },
    { value: 'retiros', label: 'Retiros' },
    { value: 'extras', label: 'Extras' },
    { value: 'iaia', label: 'Iaia' }
  ];
  public readonly cashReplicationFilterOptions = [
    { value: 'none', label: 'No replicado' },
    { value: 'partial', label: 'Parcial' },
    { value: 'replicated', label: 'Replicado' }
  ];
  public selectedCashPaymentFilters: string[] = [];
  public excludedCashPaymentFilters: string[] = [];
  public selectedCashAmountFilters: string[] = [];
  public excludedCashAmountFilters: string[] = [];
  public selectedCashReplicationFilters: string[] = [];
  public excludedCashReplicationFilters: string[] = [];
  public cashAmountMin: number | null = null;
  public cashAmountMax: number | null = null;

  @ViewChild('topAnchor') topAnchor!: ElementRef;
  @ViewChild('bottomAnchor') bottomAnchor!: ElementRef;
  @ViewChild('cashFiltersButtonRef') cashFiltersButtonRef!: ElementRef;
  @ViewChild('cashFiltersPopoverRef') cashFiltersPopoverRef!: ElementRef;
  
  isScrolledDown: boolean = false;
  private scrollObserver!: IntersectionObserver;
  private scrollCleanup?: () => void;
  private readonly cashMainScrollHandler = (): void => {
    this.repositionCashNote();
    if (this.showCashFilters) {
      this.positionCashFiltersPopover();
    }
  };

  // --- VARIABLES SISTEMA CTRL+Z / CTRL+Y ---
  public undoStack: UndoAction[] = [];
  public redoStack: UndoAction[] = [];
  private capturedAccountState: string = '';
  private capturedItemState: string = '';

  // --- VARIABLES IVA COMPRAS ---
  showIvaComprasModal: boolean = false;
  ivaCompras: any[] = [];
  totalIvaCompras: number = 0;
  newIvaCompra = { date: '', amount: null as any, comment: '' };

  // --- VARIABLES ADELANTOS ---
  showAdvancesModal: boolean = false;
  selectedItemForAdvances: CashFlowItem | null = null;
  advances: any[] = [];
  newAdvance = { date: '', amount: null as any, comment: '' };
  advancesTotalAmount: number = 0;

  private signalRSubscription?: Subscription;

  // --- HISTORIAL DE SALDOS Y PRESENCIA EN LOS SALDOS ---
  /** Cuenta cuyo historial de saldo está abierto (null = cerrado). */
  balanceHistoryAccount: FinancialAccount | null = null;
  /** Otras pestañas editando el saldo de cada cuenta (accountId → quiénes). */
  accountEditors = new Map<number, CashPresenceEntry[]>();
  /** Otras personas mirando la Caja del mismo mes (una por usuario). */
  cashViewers: CashPresenceEntry[] = [];
  private presenceSubscription?: Subscription;
  private presenceEntries: CashPresenceEntry[] = [];
  private joinedPeriodKey: string | null = null;

  constructor(
    private cashService: CashService,
    private cashSignalrService: CashSignalrService,
    private deleteConfirmation: DeleteConfirmationService,
    private router: Router,
    private ngZone: NgZone,
    private cdr: ChangeDetectorRef,
  ) {
    this.saveSubject.pipe(
      groupBy(item => item), 
      mergeMap(group => group.pipe(debounceTime(400))) 
    ).subscribe(item => this.saveItem(item));
  }

  // --- VARIABLES PARA SELECCIÓN MÚLTIPLE DE FILAS (GASTOS) ---
  selectedItemIds: number[] = [];

  toggleItemSelection(item: CashFlowItem): void {
    if (this.isHistoricalView) {
      this.showHistoricalReadOnlyNotice();
      return;
    }
    if (!item.id || item.id === 0) return; 
    
    const index = this.selectedItemIds.indexOf(item.id);
    if (index > -1) {
      this.selectedItemIds.splice(index, 1);
    } else {
      this.selectedItemIds.push(item.id);
    }
  }

  clearItemSelection(): void {
    this.selectedItemIds = [];
  }

  get selectedItemsSumARS(): number {
    let sum = 0;
    this.filteredItems.forEach(item => {
      if (item.id && this.selectedItemIds.includes(item.id)) {
        const depo = Number(item.depo) || 0;
        const casa = Number(item.casa) || 0;
        const iaia = Number(item.iaia) || 0;
        const retiros = Number(item.retiros) || 0;
        sum += (depo + casa + iaia + retiros);
      }
    });
    return sum;
  }
  private saveHistory(): void {
    sessionStorage.setItem('cash_undo_stack', JSON.stringify(this.undoStack));
    sessionStorage.setItem('cash_redo_stack', JSON.stringify(this.redoStack));
  }

  private loadHistory(): void {
    const savedUndo = sessionStorage.getItem('cash_undo_stack');
    const savedRedo = sessionStorage.getItem('cash_redo_stack');

    if (savedUndo) {
      this.undoStack = JSON.parse(savedUndo);
    }

    if (savedRedo) {
      this.redoStack = JSON.parse(savedRedo);
    }
  }

  private recordHistoryAction(action: UndoAction): void {
    this.undoStack.push(action);
    this.redoStack = [];
    this.saveHistory();
  }

  @HostListener('window:keydown', ['$event'])
  handleKeyDown(event: KeyboardEvent): void {
    // Las pantallas principales se conservan en caché al navegar. El listener
    // de Caja sigue existiendo en ese estado, pero no debe actuar fuera de
    // /cash.
    if (!this.isCashRouteActive()) return;
    if (this.showReceivablesModal || this.balanceHistoryAccount) return;

    if (event.key === 'Escape') {
      if (this.showAdvancesModal) {
        this.closeAdvancesModal();
      } else if (this.showIvaComprasModal) {
        this.closeIvaComprasModal();
      } else if (this.showCashFilters) {
        this.closeCashFilters();
      } else if (this.activeCommentItem) {
        this.activeCommentItem = null;
      } else if (this.activeCommentAccount) {
        this.closeAccountComment(this.activeCommentAccount);
      }
      return;
    }

    if (this.isHistoricalView) return; // Desactivar Ctrl+Z si está en modo reporte

    if (event.altKey || this.isEditableTarget(event)) return;

    const hasModifier = event.ctrlKey || event.metaKey;
    if (!hasModifier) return;

    const key = event.key.toLowerCase();
    const isUndoShortcut = key === 'z' && !event.shiftKey;
    const isRedoShortcut = (key === 'y' && !event.shiftKey) || (key === 'z' && event.shiftKey);

    if (isUndoShortcut && this.undoStack.length > 0) {
      event.preventDefault();
      this.undoLastAction();
      return;
    }

    if (isRedoShortcut && this.redoStack.length > 0) {
      event.preventDefault();
      this.redoLastAction();
    }
  }

  private isCashRouteActive(): boolean {
    const currentUrl = this.router.url.split(/[?#]/, 1)[0];
    return currentUrl === '/cash' || currentUrl.startsWith('/cash/');
  }

  private isEditableTarget(event: KeyboardEvent): boolean {
    return this.isEditableElement(event.target) || this.isEditableElement(document.activeElement);
  }

  private isEditableElement(element: EventTarget | null): boolean {
    const htmlElement = element as HTMLElement | null;
    if (!htmlElement?.tagName) return false;

    return ['INPUT', 'TEXTAREA', 'SELECT'].includes(htmlElement.tagName)
      || htmlElement.isContentEditable;
  }

  // --- CAPTURADORES DE ESTADOS ---
  captureAccount(acc: FinancialAccount) {
    this.capturedAccountState = JSON.stringify(acc);
  }

  checkAccountChange(acc: FinancialAccount) {
    if (!this.capturedAccountState) return;
    const oldState = JSON.parse(this.capturedAccountState);
    // El estado capturado puede ser de otra cuenta (se enfocó un campo de una y se cierra la nota de otra): no mezclarlas.
    if (oldState.id !== acc.id) return;
    if (oldState.name !== acc.name || oldState.color !== acc.color || oldState.balance !== acc.balance
        || (oldState.comment ?? '') !== (acc.comment ?? '')) {
      this.recordHistoryAction({
        type: 'ACCOUNT_EDIT', 
        targetId: acc.id,
        oldState,
        newState: JSON.parse(JSON.stringify(acc)),
        anchorMonth: this.selectedMonth,
        anchorYear: this.selectedYear
      });
    }
    this.capturedAccountState = '';
  }

  captureItem(item: CashFlowItem) {
    this.capturedItemState = JSON.stringify(item);
  }

  checkItemChange(item: CashFlowItem) {
    if (!this.capturedItemState) return;
    const oldState = JSON.parse(this.capturedItemState);
    if (JSON.stringify(oldState) !== JSON.stringify(item)) {
      this.recordHistoryAction({
        type: 'ITEM_EDIT', 
        targetId: item.id, 
        oldState,
        newState: JSON.parse(JSON.stringify(item)),
        anchorMonth: this.selectedMonth,
        anchorYear: this.selectedYear
      });
    }
    this.capturedItemState = '';
  }

  // --- EJECUCIÓN DEL DESHACER / REHACER ---
  undoLastAction(): void {
    if (this.undoStack.length === 0) return;

    const action = this.undoStack[this.undoStack.length - 1];
    this.captureCurrentStateForRedo(action);
    this.undoStack.pop();
    this.redoStack.push(action);
    this.saveHistory();
    this.applyHistoryAction(action, 'undo');
  }

  redoLastAction(): void {
    if (this.redoStack.length === 0) return;

    const action = this.redoStack.pop()!;
    this.undoStack.push(action);
    this.saveHistory();
    this.applyHistoryAction(action, 'redo');
  }

  private captureCurrentStateForRedo(action: UndoAction): void {
    if (action.newState) return;
    if (action.anchorMonth !== this.selectedMonth || action.anchorYear !== this.selectedYear) return;

    if (action.type === 'ACCOUNT_EDIT' || action.type === 'ACCOUNT_CREATE') {
      const account = this.accounts.find(item => item.id === action.targetId);
      if (account) action.newState = JSON.parse(JSON.stringify(account));
      return;
    }

    if (action.type === 'ITEM_EDIT') {
      const item = this.items.find(currentItem => currentItem.id === action.targetId);
      if (item) action.newState = JSON.parse(JSON.stringify(item));
      return;
    }

    if (action.type === 'IVA_CREATE') {
      const ivaCompra = this.ivaCompras.find(currentIva => currentIva.id === action.targetId);
      if (ivaCompra) action.newState = JSON.parse(JSON.stringify(ivaCompra));
      return;
    }

    if (action.type === 'ADVANCE_CREATE') {
      const advance = this.advances.find(currentAdvance => currentAdvance.id === action.targetId);
      if (advance) action.newState = JSON.parse(JSON.stringify(advance));
    }
  }

  private applyHistoryAction(action: UndoAction, direction: 'undo' | 'redo'): void {
    const isUndo = direction === 'undo';
    const m = action.anchorMonth;
    const y = action.anchorYear;
    const isCurrentMonth = (m === this.selectedMonth && y === this.selectedYear);

    switch (action.type) {
      case 'ACCOUNT_EDIT': {
        const state = isUndo ? action.oldState : action.newState;
        if (!state) return;

        this.cashService.updateAccountName(action.targetId!, state.name).subscribe();
        this.cashService.updateAccountColor(action.targetId!, state.color).subscribe();
        this.cashService.updateAccountBalance(action.targetId!, state.balance, m, y, direction).subscribe();
        // La nota sólo se toca si esa edición la cambió (los historiales guardados antes de las notas no la traen).
        if ((action.oldState?.comment ?? '') !== (action.newState?.comment ?? '')) {
          this.cashService.updateAccountComment(action.targetId!, state.comment ?? '').subscribe({
            next: res => {
              const acc = isCurrentMonth ? this.accounts.find(a => a.id === action.targetId) : undefined;
              if (acc) acc.commentUpdatedAt = res?.commentUpdatedAt ?? null;
            }
          });
        }

        if (isCurrentMonth) {
          const acc = this.accounts.find(a => a.id === action.targetId);
          if (acc) Object.assign(acc, state);
          this.calculateAccountTotals();
        }
        this.showHistoryToast(direction, `Cuenta ${isUndo ? 'revertida' : 'restaurada'} al estado de ${this.getMonthNameByNum(m)}`);
        break;
      }

      case 'ACCOUNT_CREATE': {
        if (isUndo) {
          this.cashService.deleteAccount(action.targetId!).subscribe({
            next: () => {
              if (isCurrentMonth) {
                this.accounts = this.accounts.filter(a => a.id !== action.targetId);
                this.calculateAccountTotals();
              }
              this.showHistoryToast(direction, 'Creación de cuenta deshecha');
            }
          });
          break;
        }

        if (!action.newState) return;
        const accountToRestore = { ...action.newState };
        delete accountToRestore.id;

        this.cashService.createAccount(accountToRestore, m, y).subscribe({
          next: (newId) => {
            action.targetId = newId;
            action.newState = { ...accountToRestore, id: newId };
            this.saveHistory();

            if (isCurrentMonth) {
              this.accounts.push(action.newState);
              this.accounts.sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0));
              this.calculateAccountTotals();
            }
            this.showHistoryToast(direction, 'Creación de cuenta rehecha');
          }
        });
        break;
      }

      case 'ACCOUNT_DELETE': {
        if (isUndo) {
          const accToRestore = { ...action.oldState };
          delete accToRestore.id;

          this.cashService.createAccount(accToRestore, m, y).subscribe({
            next: (newId) => {
              action.targetId = newId;
              action.oldState = { ...accToRestore, id: newId };
              this.saveHistory();

              if (isCurrentMonth) {
                this.accounts.push(action.oldState);
                this.accounts.sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0));
                this.calculateAccountTotals();
              }
              this.showHistoryToast(direction, `Cuenta restaurada en ${this.getMonthNameByNum(m)}`);
            }
          });
          break;
        }

        this.cashService.deleteAccount(action.targetId!).subscribe({
          next: () => {
            if (isCurrentMonth) {
              this.accounts = this.accounts.filter(a => a.id !== action.targetId);
              this.calculateAccountTotals();
            }
            this.showHistoryToast(direction, 'Eliminación de cuenta rehecha');
          }
        });
        break;
      }

      case 'ITEM_EDIT': {
        const state = isUndo ? action.oldState : action.newState;
        if (!state) return;

        const restoredItem = { ...state, id: action.targetId };
        this.saveItemGlobal(restoredItem, m, y);

        if (isCurrentMonth) {
          const itemMem = this.items.find(i => i.id === action.targetId);
          if (itemMem) {
            Object.assign(itemMem, state);
            this.items = [...this.items];
            this.filterItems();
            this.calculateMonthlyTotals();
          }
        }
        this.showHistoryToast(direction, `Gasto ${isUndo ? 'revertido' : 'restaurado'} en ${this.getMonthNameByNum(m)}`);
        break;
      }

      case 'IVA_CREATE': {
        if (isUndo) {
          this.cashService.deleteIvaCompra(action.targetId!).subscribe({
            next: () => {
              if (isCurrentMonth) this.removeIvaCompraLocally(action.targetId!);
              this.showHistoryToast(direction, 'Alta de compra de IVA deshecha');
            }
          });
          break;
        }

        if (!action.newState) return;
        const ivaToCreate = { ...action.newState };
        delete ivaToCreate.id;

        this.cashService.addIvaCompra(ivaToCreate).subscribe({
          next: (newId) => {
            action.targetId = newId;
            action.newState = { ...ivaToCreate, id: newId };
            if (isCurrentMonth) this.addIvaCompraLocally(action.newState);
            this.saveHistory();
            this.showHistoryToast(direction, 'Alta de compra de IVA rehecha');
          }
        });
        break;
      }

      case 'IVA_DELETE': {
        if (isUndo) {
          if (!action.oldState) return;
          const ivaToRestore = { ...action.oldState };
          delete ivaToRestore.id;

          this.cashService.addIvaCompra(ivaToRestore).subscribe({
            next: (newId) => {
              action.targetId = newId;
              action.oldState = { ...ivaToRestore, id: newId };
              if (isCurrentMonth) this.addIvaCompraLocally(action.oldState);
              this.saveHistory();
              this.showHistoryToast(direction, 'Compra de IVA restaurada');
            }
          });
          break;
        }

        this.cashService.deleteIvaCompra(action.targetId!).subscribe({
          next: () => {
            if (isCurrentMonth) this.removeIvaCompraLocally(action.targetId!);
            this.showHistoryToast(direction, 'Eliminación de compra de IVA rehecha');
          }
        });
        break;
      }

      case 'ADVANCE_CREATE': {
        if (isUndo) {
          this.cashService.deleteAdvance(action.targetId!).subscribe({
            next: () => {
              this.syncAdvanceLocally(action.newState, false);
              this.showHistoryToast(direction, 'Alta de adelanto deshecha');
            }
          });
          break;
        }

        if (!action.newState) return;
        const advanceToCreate = { ...action.newState };
        delete advanceToCreate.id;

        this.cashService.addAdvance(advanceToCreate.itemId, advanceToCreate).subscribe({
          next: (newId) => {
            action.targetId = newId;
            action.newState = { ...advanceToCreate, id: newId };
            this.syncAdvanceLocally(action.newState, true);
            this.saveHistory();
            this.showHistoryToast(direction, 'Alta de adelanto rehecha');
          }
        });
        break;
      }

      case 'ADVANCE_DELETE': {
        if (isUndo) {
          if (!action.oldState) return;
          const advanceToRestore = { ...action.oldState };
          delete advanceToRestore.id;

          this.cashService.addAdvance(advanceToRestore.itemId, advanceToRestore).subscribe({
            next: (newId) => {
              action.targetId = newId;
              action.oldState = { ...advanceToRestore, id: newId };
              this.syncAdvanceLocally(action.oldState, true);
              this.saveHistory();
              this.showHistoryToast(direction, 'Adelanto restaurado');
            }
          });
          break;
        }

        this.cashService.deleteAdvance(action.targetId!).subscribe({
          next: () => {
            this.syncAdvanceLocally(action.oldState, false);
            this.showHistoryToast(direction, 'Eliminación de adelanto rehecha');
          }
        });
        break;
      }

      case 'ITEM_DELETE': {
        if (isUndo) {
          const itemToRestore = { ...action.oldState, id: 0 };
          const payload: CashFlowItem = {
            ...itemToRestore,
            depo: itemToRestore.depo || 0,
            casa: itemToRestore.casa || 0,
            retiros: itemToRestore.retiros || 0,
            extras: itemToRestore.extras || 0,
            iaia: itemToRestore.iaia || 0
          };

          this.cashService.upsertItem(payload, m, y).subscribe({
            next: (newId) => {
              action.targetId = newId;
              action.oldState = { ...action.oldState, id: newId };
              this.saveHistory();

              if (isCurrentMonth) {
                this.items.push(action.oldState);
                this.items = [...this.items];
                this.sortItems();
                this.filterItems();
                this.calculateMonthlyTotals();
              }
              this.showHistoryToast(direction, `Gasto restaurado en ${this.getMonthNameByNum(m)}`);
            }
          });
          break;
        }

        this.cashService.deleteItem(action.targetId!).subscribe({
          next: () => {
            if (isCurrentMonth) {
              const itemIndex = this.items.findIndex(item => item.id === action.targetId);
              if (itemIndex !== -1) this.items.splice(itemIndex, 1);
              this.filterItems();
              this.calculateMonthlyTotals();
              this.calculateTableTotals();
            }
            this.showHistoryToast(direction, 'Eliminación de gasto rehecha');
          }
        });
        break;
      }
    }
  }

  private addIvaCompraLocally(ivaCompra: any): void {
    const id = ivaCompra?.id ?? ivaCompra?.Id;
    const existingIndex = this.ivaCompras.findIndex(currentIva =>
      Number(currentIva.id ?? currentIva.Id) === Number(id)
    );

    if (existingIndex === -1) {
      this.ivaCompras.unshift({ ...ivaCompra, id });
    } else {
      this.ivaCompras[existingIndex] = { ...ivaCompra, id };
    }

    this.calculateTotalIvaCompras();
  }

  private removeIvaCompraLocally(id: number): void {
    const existingIndex = this.ivaCompras.findIndex(currentIva =>
      Number(currentIva.id ?? currentIva.Id) === Number(id)
    );

    if (existingIndex !== -1) {
      this.ivaCompras.splice(existingIndex, 1);
      this.calculateTotalIvaCompras();
    }
  }

  private syncAdvanceLocally(advance: any, exists: boolean): void {
    if (!advance) return;

    const advanceId = Number(advance.id ?? advance.Id);
    const itemId = Number(advance.itemId ?? advance.ItemId);
    const amount = Number(advance.amount ?? advance.Amount) || 0;
    const isSelectedItem = Number(this.selectedItemForAdvances?.id) === itemId;

    if (isSelectedItem) {
      const existingIndex = this.advances.findIndex(currentAdvance =>
        Number(currentAdvance.id ?? currentAdvance.Id) === advanceId
      );

      if (exists) {
        const normalizedAdvance = { ...advance, id: advanceId, itemId };
        if (existingIndex === -1) {
          this.advances.unshift(normalizedAdvance);
        } else {
          this.advances[existingIndex] = normalizedAdvance;
        }
      } else if (existingIndex !== -1) {
        this.advances.splice(existingIndex, 1);
      }

      this.calculateAdvancesTotal();
    }

    const item = this.items.find(currentItem => Number(currentItem.id) === itemId);
    const total = isSelectedItem
      ? this.advancesTotalAmount
      : Math.max(0, (Number(item?.totalAdvances) || 0) + (exists ? amount : -amount));

    if (item) {
      item.totalAdvances = total;
      item.hasAdvances = total > 0;
      item.isPaid = this.isAdvancesComplete(item);
    }

    if (isSelectedItem && this.selectedItemForAdvances && this.selectedItemForAdvances !== item) {
      this.selectedItemForAdvances.totalAdvances = total;
      this.selectedItemForAdvances.hasAdvances = total > 0;
      this.selectedItemForAdvances.isPaid = this.isAdvancesComplete(this.selectedItemForAdvances);
    }

    this.calculateMonthlyTotals();
    this.calculateTableTotals();
  }

  private saveItemGlobal(item: CashFlowItem, month: number, year: number): void {
    const payloadToSave: CashFlowItem = {
      ...item,
      depo: item.depo || 0,
      casa: item.casa || 0,
      retiros: item.retiros || 0,
      extras: item.extras || 0,
      iaia : item.iaia || 0
    };
    this.cashService.upsertItem(payloadToSave, month, year).subscribe();
  }

  private getMonthNameByNum(m: number): string {
    const date = new Date(2000, m - 1, 1);
    return date.toLocaleString('es-ES', { month: 'long' });
  }

  private showHistoryToast(direction: 'undo' | 'redo', msg: string): void {
    const title = direction === 'undo' ? 'Deshecho (Ctrl+Z)' : 'Rehecho (Ctrl+Y)';
    Swal.fire({ toast: true, position: 'bottom-end', icon: 'success', title, text: msg, showConfirmButton: false, timer: 3500 });
  }

  ngAfterViewInit() {
    const container = document.getElementById('main-scroll');
    this.ngZone.runOutsideAngular(() => {
      this.scrollObserver = new IntersectionObserver(([entry]) => {
        const next = !entry.isIntersecting;
        if (next !== this.isScrolledDown) this.ngZone.run(() => {
          this.isScrolledDown = next;
          this.cdr.markForCheck();
        });
      }, { threshold: 0 });
      if (this.topAnchor) this.scrollObserver.observe(this.topAnchor.nativeElement);
      container?.addEventListener('scroll', this.cashMainScrollHandler, { passive: true });
      window.addEventListener('scroll', this.cashMainScrollHandler, { passive: true });
    });
    this.scrollCleanup = () => {
      container?.removeEventListener('scroll', this.cashMainScrollHandler);
      window.removeEventListener('scroll', this.cashMainScrollHandler);
    };
  }

  @HostListener('window:resize')
  onCashFiltersResize(): void {
    this.cashNotesDesktop = window.innerWidth >= 768;
    if (this.showCashFilters) {
      this.positionCashFiltersPopover();
    }
  }

  attachCashNote(overlay: CdkConnectedOverlay, origin: CdkOverlayOrigin): void {
    this.activeNoteOverlay = overlay;
    this.activeNoteOrigin = origin;
  }

  detachCashNote(overlay: CdkConnectedOverlay): void {
    if (this.activeNoteOverlay !== overlay) return;
    this.activeNoteOverlay = undefined;
    this.activeNoteOrigin = undefined;
  }

  private repositionCashNote(): void {
    if (!this.activeNoteOverlay || !this.activeNoteOrigin) return;
    const element = this.activeNoteOrigin.elementRef.nativeElement as HTMLElement;
    const rect = element.getBoundingClientRect();
    const viewport = document.getElementById('main-scroll')?.getBoundingClientRect();
    if (viewport && (rect.bottom < viewport.top || rect.top > viewport.bottom)) {
      this.ngZone.run(() => {
        if (this.activeCommentItem) this.closeComment(this.activeCommentItem);
        if (this.activeCommentAccount) this.closeAccountComment(this.activeCommentAccount);
        this.cdr.markForCheck();
      });
      return;
    }
    this.activeNoteOverlay.overlayRef?.updatePosition();
  }

  onCashFiltersScroll(): void {
    if (this.showCashFilters) {
      this.positionCashFiltersPopover();
    }
  }

  ngOnDestroy() {
    if (this.scrollObserver) {
      this.scrollObserver.disconnect();
    }
    if (this.signalRSubscription) {
      this.signalRSubscription.unsubscribe();
    }
    this.scrollCleanup?.();
    this.presenceSubscription?.unsubscribe();
    this.cashSignalrService.stopConnection();
  }

  toggleScroll() {
    if (this.isScrolledDown) {
      this.topAnchor.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      this.bottomAnchor.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }

  ngOnInit(): void {
    const savedMonth = localStorage.getItem('cash_selected_month');
    const savedYear = localStorage.getItem('cash_selected_year');

    if (savedMonth && savedYear) {
      this.selectedMonth = parseInt(savedMonth, 10);
      this.selectedYear = parseInt(savedYear, 10);
    } else {
      const today = new Date();
      this.selectedMonth = today.getMonth() + 1;
      this.selectedYear = today.getFullYear();
    }

    this.loadHistory();
    this.loadData();

    // Iniciar SignalR y escuchar eventos
    this.cashSignalrService.startConnection();
    this.presenceSubscription = this.cashSignalrService.presence$.subscribe(entries => {
      this.presenceEntries = entries;
      this.refreshPresence();
    });
    this.signalRSubscription = this.cashSignalrService.onCashUpdated$.subscribe(() => {
      // Evitar interrumpir al usuario si está editando activamente
      const activeEl = document.activeElement as HTMLElement;
      if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.isContentEditable)) {
        console.log('[Cash] Actualización recibida pero ignorada porque el usuario está editando.');
        return;
      }

      // Una fila recién insertada todavía no tiene ID. Si recargamos por el
      // evento de SignalR antes de que el usuario la complete, la respuesta
      // del servidor reemplaza el array local y la fila desaparece o queda
      // visualmente asociada a otra posición.
      if (this.items.some(item => !item.id || item.id === 0)) {
        console.log('[Cash] Actualización recibida pero ignorada porque hay una fila nueva sin guardar.');
        return;
      }

      console.log('[Cash] Actualización recibida, recargando datos...');
      this.loadData();
    });
  }

  loadData(): void {
    this.isLoading = true;
    this.announceCashPeriod();
    
    this.cashService.getItems(this.selectedMonth, this.selectedYear).subscribe(data => {

      this.items = data.map(item => {
        if (item.date && item.date.includes('T')) {
          item.date = item.date.split('T')[0];
        }
        item.depo = item.depo === 0 ? null as any : item.depo;
        item.casa = item.casa === 0 ? null as any : item.casa;
        item.retiros = item.retiros === 0 ? null as any : item.retiros;
        item.extras = item.extras === 0 ? null as any : item.extras;
        item.iaia = item.iaia === 0 ? null as any : item.iaia;
        return item;
      });

      this.cashService.getIvaCompras(this.selectedMonth, this.selectedYear).subscribe(ivaData => {
        this.ivaCompras = ivaData.map(iva => ({
          id: iva.id || iva.Id,
          date: iva.date || iva.Date,
          amount: iva.amount || iva.Amount,
          comment: iva.comment || iva.Comment
        }));
        this.calculateTotalIvaCompras();
      });

      this.sortItems();
      this.filterItems(); 
      if (this.items.length === 0) this.addNewRow(); 
      
      // Calculamos los totales fijos de la izquierda
      this.calculateMonthlyTotals();
      
      this.cashService.getUsdRate(this.selectedMonth, this.selectedYear).subscribe(rate => {
        this.usdExchangeRate = rate;

        this.cashService.getAccounts(this.selectedMonth, this.selectedYear).subscribe(acc => {
            this.accounts = acc.sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0));
            this.calculateAccountTotals();
        });
      });

      this.cashService.getMonthlySummary(this.selectedMonth, this.selectedYear).subscribe(sum => {
        this.summary = sum;
        this.calculateNetBalance();
      });

      this.isLoading = false;
    });
  }

  sortItems(): void {
    this.items.sort((a, b) => {
      const orderA = a.displayOrder || 0;
      const orderB = b.displayOrder || 0;

      if (orderA !== orderB) return orderA - orderB;
      
      const dateA = (a.date && a.date !== '') ? new Date(a.date).getTime() : 0;
      const dateB = (b.date && b.date !== '') ? new Date(b.date).getTime() : 0;
      return dateA - dateB; 
    });
  }

  private createNewCashRow(): CashFlowItem {
    const newItem: CashFlowItem = {
      date: null as any,
      description: '',
      comment: '',
      depo: null as any,
      casa: null as any,
      isPaid: false,
      retiros: null as any,
      extras: null as any,
      iaia: null as any,
      // null explícito: el estado que guarda deshacer/rehacer incluye la moneda de cada celda.
      usdDepo: null,
      usdCasa: null,
      usdRetiros: null,
      usdIaia: null,
      replicationState: 0,
      color: null as any
    };

    (newItem as any).__cashClientKey = ++this.nextCashClientRowKey;
    return newItem;
  }

  private persistCurrentCashItemOrder(): void {
    // Normalizar también las filas creadas con el botón inferior, que todavía
    // pueden tener displayOrder = 0 (valor que el backend interpreta como
    // "agregar al final" durante el upsert).
    this.items.forEach((item, index) => {
      item.displayOrder = index + 1;
      item.rowNum = index + 1;
    });

    const reorderedItems = this.items
      .filter(item => item.id && item.id > 0)
      .map(item => ({ id: item.id!, displayOrder: item.displayOrder ?? 0 }));

    if (reorderedItems.length > 0) {
      this.cashService.updateItemsOrder(reorderedItems).subscribe();
    }
  }

  addNewRow(): void {
    const newItem = this.createNewCashRow();

    this.items.push(newItem);
    this.searchTerm = '';
    this.searchDateFrom = '';
    this.searchDateTo = '';
    this.filterItems();
  }

  insertRowBelow(afterItem: CashFlowItem): void {
    const newItem = this.createNewCashRow();

    // Buscar en el array principal usando referencia directa o por id
    let indexInItems = this.items.indexOf(afterItem);
    if (indexInItems === -1 && afterItem.id) {
      indexInItems = this.items.findIndex(i => i.id === afterItem.id);
    }

    if (indexInItems !== -1) {
      this.items.splice(indexInItems + 1, 0, newItem);
    } else {
      this.items.push(newItem);
    }

    // Reasignar displayOrder y rowNum secuencialmente. El orden persistido es
    // 1-based porque el backend usa 0 como señal de "agregar al final".
    // IMPORTANTE: no llamar sortItems() acá porque reordenaría el array
    // y deshace el splice. El array ya está en el orden visual correcto.
    this.items.forEach((item, idx) => {
      item.displayOrder = idx + 1;
      item.rowNum = idx + 1;
    });

    this.searchTerm = '';
    this.searchDateFrom = '';
    this.searchDateTo = '';
    this.filterItems();
  }

  toggleReplication(item: CashFlowItem): void {
    if (this.isHistoricalView) {
      this.showHistoricalReadOnlyNotice();
      return;
    }
    this.captureItem(item);
    item.replicationState = (item.replicationState + 1) % 3;
    this.checkItemChange(item);
    this.onItemChange(item);
  }

  togglePaid(item: CashFlowItem): void {
    if (this.isHistoricalView) {
      this.showHistoricalReadOnlyNotice();
      return;
    }
    this.captureItem(item);
    item.isPaid = !item.isPaid;
    this.checkItemChange(item);
    this.onItemChange(item);
  }

  async clearItemField(item: CashFlowItem, field: keyof CashFlowItem): Promise<void> {
    if (this.isHistoricalView) {
      this.showHistoricalReadOnlyNotice();
      return;
    }
    const fieldLabels: Partial<Record<keyof CashFlowItem, string>> = {
      depo: 'Depósito',
      casa: 'Casa',
      retiros: 'Retiros',
      iaia: 'Ingresos adicionales'
    };
    const confirmed = await this.deleteConfirmation.confirm({
      title: '¿Vaciar este monto?',
      message: 'Se eliminará el monto cargado en',
      highlightedText: fieldLabels[field] || 'esta columna',
      messageSuffix: '.'
    });
    if (!confirmed) return;

    this.captureItem(item);
    (item as any)[field] = null;
    const usdKey = CashComponent.USD_FIELDS[field as CashAmountField];
    if (usdKey) item[usdKey] = null;
    this.checkItemChange(item);
    this.onItemChange(item);
  }

  // --- MONTOS EN DÓLARES POR CELDA ---
  // Una celda en dólares guarda el monto en usdX y su equivalente en pesos (el campo de
  // siempre) se calcula con la cotización del mes. Los totales siguen sumando pesos.
  private static readonly USD_FIELDS: Record<CashAmountField, CashUsdField> = {
    depo: 'usdDepo',
    casa: 'usdCasa',
    retiros: 'usdRetiros',
    iaia: 'usdIaia'
  };

  private static readonly IVA_DESCRIPTION = 'IVA (21% Transferencias)';

  private get usdRate(): number {
    return Number(this.usdExchangeRate) || 1;
  }

  private roundMoney(value: number): number {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  isUsdAmount(item: CashFlowItem, field: CashAmountField): boolean {
    const value = item[CashComponent.USD_FIELDS[field]];
    return value !== null && value !== undefined;
  }

  canToggleCurrency(item: CashFlowItem): boolean {
    return !this.isHistoricalView && item.description !== CashComponent.IVA_DESCRIPTION;
  }

  /** Valor que muestra y edita la celda: dólares si está en USD, pesos si no. */
  amountValue(item: CashFlowItem, field: CashAmountField): number | null | undefined {
    if (!this.isUsdAmount(item, field)) return item[field];
    // Una celda recién pasada a dólares (0 USD) se ve vacía para tipear directo.
    const usd = item[CashComponent.USD_FIELDS[field]];
    return usd === 0 ? null : usd;
  }

  setAmountValue(item: CashFlowItem, field: CashAmountField, value: number | null): void {
    if (this.isUsdAmount(item, field)) {
      // Mientras la celda siga en dólares, vaciarla deja 0 USD (no la pasa a pesos).
      item[CashComponent.USD_FIELDS[field]] = value ?? 0;
      item[field] = this.roundMoney((value ?? 0) * this.usdRate);
    } else {
      // El modelo tipa los montos como number, pero una celda vaciada guarda null.
      item[field] = value as number;
    }
  }

  /** Clic en el equivalente: intercambia la moneda principal de esa celda. */
  toggleAmountCurrency(item: CashFlowItem, field: CashAmountField, focusAfter?: HTMLInputElement): void {
    if (!this.canToggleCurrency(item)) return;
    const usdKey = CashComponent.USD_FIELDS[field];

    this.captureItem(item);
    if (this.isUsdAmount(item, field)) {
      // Vuelve a pesos: queda fijo el monto en pesos que había.
      item[usdKey] = null;
    } else {
      const usd = this.roundMoney((Number(item[field]) || 0) / this.usdRate);
      item[usdKey] = usd;
      item[field] = this.roundMoney(usd * this.usdRate);
    }
    this.checkItemChange(item);
    this.onItemChange(item);
    if (focusAfter) setTimeout(() => focusAfter.focus());
  }

  /** Recalcula los pesos de las celdas en dólares con la cotización actual. */
  private syncUsdAmounts(item: CashFlowItem): void {
    (Object.keys(CashComponent.USD_FIELDS) as CashAmountField[]).forEach(field => {
      if (this.isUsdAmount(item, field)) {
        const usd = Number(item[CashComponent.USD_FIELDS[field]]) || 0;
        item[field] = this.roundMoney(usd * this.usdRate);
      }
    });
  }

  async clearAccountBalance(account: FinancialAccount): Promise<void> {
    const confirmed = await this.deleteConfirmation.confirm({
      title: '¿Vaciar saldo?',
      message: 'Se eliminará el saldo actual de la cuenta',
      highlightedText: account.name,
      messageSuffix: '.'
    });
    if (!confirmed) return;

    this.captureAccount(account);
    account.balance = 0;
    this.checkAccountChange(account);
    this.onAccountChange(account, 'clear');
  }

  get filterMinDate(): string {
    const y = this.selectedYear;
    const m = this.selectedMonth.toString().padStart(2, '0');
    return `${y}-${m}-01`;
  }

  get filterMaxDate(): string {
    const y = this.selectedYear;
    const m = this.selectedMonth;
    const lastDay = new Date(y, m, 0).getDate(); 
    const mStr = m.toString().padStart(2, '0');
    return `${y}-${mStr}-${lastDay.toString().padStart(2, '0')}`;
  }

  toggleCashFilters(): void {
    this.showCashFilters = !this.showCashFilters;
    this.cashFiltersPopoverReady = false;
    if (this.showCashFilters) {
      requestAnimationFrame(() => this.positionCashFiltersPopover());
    }
  }

  closeCashFilters(): void {
    this.showCashFilters = false;
    this.cashFiltersPopoverReady = false;
  }

  private positionCashFiltersPopover(): void {
    if (!this.showCashFilters) return;

    const button = this.cashFiltersButtonRef?.nativeElement as HTMLElement | undefined;
    const popover = this.cashFiltersPopoverRef?.nativeElement as HTMLElement | undefined;
    if (!button || !popover) {
      requestAnimationFrame(() => this.positionCashFiltersPopover());
      return;
    }

    const buttonRect = button.getBoundingClientRect();
    if (buttonRect.bottom < 0 || buttonRect.top > window.innerHeight) {
      this.ngZone.run(() => { this.closeCashFilters(); this.cdr.markForCheck(); });
      return;
    }

    const viewportMargin = 12;
    const gap = 8;
    const viewportHeight = window.innerHeight;
    const viewportWidth = window.innerWidth;
    const spaceBelow = viewportHeight - buttonRect.bottom - viewportMargin - gap;
    const spaceAbove = buttonRect.top - viewportMargin - gap;
    // La altura máxima depende solamente del viewport. Si se recalcula con el
    // espacio disponible junto al botón, cada scroll vuelve a medir un panel
    // ya recortado y lo achica progresivamente.
    const availableHeight = Math.max(180, viewportHeight - viewportMargin * 2);
    const renderedHeight = Math.min(popover.scrollHeight, availableHeight);
    const opensAbove = spaceBelow < renderedHeight && spaceAbove > spaceBelow;
    const top = opensAbove
      ? Math.max(viewportMargin, buttonRect.top - gap - renderedHeight)
      : Math.max(
          viewportMargin,
          Math.min(buttonRect.bottom + gap, viewportHeight - viewportMargin - renderedHeight)
        );
    const popoverWidth = Math.min(900, viewportWidth - viewportMargin * 2);
    const left = Math.max(
      viewportMargin,
      Math.min(buttonRect.left, viewportWidth - viewportMargin - popoverWidth)
    );

    if (!this.cashFiltersPopoverReady || this.cashFiltersPopoverPosition.top !== top ||
        this.cashFiltersPopoverPosition.left !== left || this.cashFiltersPopoverPosition.maxHeight !== availableHeight) {
      this.ngZone.run(() => {
        this.cashFiltersPopoverPosition = { top, left, maxHeight: availableHeight };
        this.cashFiltersPopoverReady = true;
        this.cdr.markForCheck();
      });
    }
  }

  private cycleCashFilterSelection(
    value: string,
    included: string[],
    excluded: string[]
  ): { included: string[]; excluded: string[] } {
    if (included.includes(value)) {
      return {
        included: included.filter(item => item !== value),
        excluded: [...excluded, value]
      };
    }

    if (excluded.includes(value)) {
      return {
        included: [...included],
        excluded: excluded.filter(item => item !== value)
      };
    }

    return {
      included: [...included, value],
      excluded: [...excluded]
    };
  }

  public toggleCashFilter(group: CashFilterTagGroup, value: string): void {
    const collections = this.getCashFilterCollections(group);
    const next = this.cycleCashFilterSelection(value, collections.included, collections.excluded);

    switch (group) {
      case 'payment':
        this.selectedCashPaymentFilters = next.included;
        this.excludedCashPaymentFilters = next.excluded;
        break;
      case 'amount':
        this.selectedCashAmountFilters = next.included;
        this.excludedCashAmountFilters = next.excluded;
        break;
      case 'replication':
        this.selectedCashReplicationFilters = next.included;
        this.excludedCashReplicationFilters = next.excluded;
        break;
    }

    this.filterItems();
  }

  public getCashFilterTagState(group: CashFilterTagGroup, value: string): CashFilterTagState {
    const collections = this.getCashFilterCollections(group);
    if (collections.included.includes(value)) return 'include';
    if (collections.excluded.includes(value)) return 'exclude';
    return 'none';
  }

  public getCashFilterTagClasses(group: CashFilterTagGroup, value: string): string {
    const state = this.getCashFilterTagState(group, value);
    if (state === 'include') return 'bg-blue-600 text-white border-blue-600 font-medium shadow-sm';
    if (state === 'exclude') return 'bg-red-600 text-white border-red-600 font-medium shadow-sm';
    return 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50';
  }

  public getActiveCashFilterTagClasses(group: CashFilterTagGroup, value: string): string {
    return this.getCashFilterTagState(group, value) === 'exclude'
      ? 'bg-red-50 text-red-700 border-red-200'
      : 'bg-blue-50 text-blue-700 border-blue-200';
  }

  public getCashFilterTagTitle(group: CashFilterTagGroup, value: string): string {
    const label = this.getCashFilterTagLabel(group, value);
    const state = this.getCashFilterTagState(group, value);
    if (state === 'include') return `${label}: incluido. Segundo click para excluirlo.`;
    if (state === 'exclude') return `${label}: excluido. Tercer click para desmarcarlo.`;
    return `${label}: primer click para incluirlo.`;
  }

  public getCashFilterTagLabel(group: CashFilterTagGroup, value: string): string {
    const options = group === 'payment'
      ? this.cashPaymentFilterOptions
      : group === 'amount'
        ? this.cashAmountFilterOptions
        : this.cashReplicationFilterOptions;
    return options.find(option => option.value === value)?.label || value;
  }

  private getCashFilterCollections(group: CashFilterTagGroup): { included: string[]; excluded: string[] } {
    switch (group) {
      case 'payment':
        return { included: this.selectedCashPaymentFilters, excluded: this.excludedCashPaymentFilters };
      case 'amount':
        return { included: this.selectedCashAmountFilters, excluded: this.excludedCashAmountFilters };
      case 'replication':
        return { included: this.selectedCashReplicationFilters, excluded: this.excludedCashReplicationFilters };
    }
  }

  public clearCashFilterTag(group: CashFilterTagGroup, value: string): void {
    const collections = this.getCashFilterCollections(group);
    const included = collections.included.filter(item => item !== value);
    const excluded = collections.excluded.filter(item => item !== value);

    switch (group) {
      case 'payment':
        this.selectedCashPaymentFilters = included;
        this.excludedCashPaymentFilters = excluded;
        break;
      case 'amount':
        this.selectedCashAmountFilters = included;
        this.excludedCashAmountFilters = excluded;
        break;
      case 'replication':
        this.selectedCashReplicationFilters = included;
        this.excludedCashReplicationFilters = excluded;
        break;
    }

    this.filterItems();
  }

  public clearAllCashFilters(): void {
    this.selectedCashPaymentFilters = [];
    this.excludedCashPaymentFilters = [];
    this.selectedCashAmountFilters = [];
    this.excludedCashAmountFilters = [];
    this.selectedCashReplicationFilters = [];
    this.excludedCashReplicationFilters = [];
    this.cashAmountMin = null;
    this.cashAmountMax = null;
    this.searchDateFrom = '';
    this.searchDateTo = '';
    this.filterItems();
  }

  get totalActiveCashFiltersCount(): number {
    return this.selectedCashPaymentFilters.length +
      this.excludedCashPaymentFilters.length +
      this.selectedCashAmountFilters.length +
      this.excludedCashAmountFilters.length +
      this.selectedCashReplicationFilters.length +
      this.excludedCashReplicationFilters.length +
      (this.cashAmountMin !== null ? 1 : 0) +
      (this.cashAmountMax !== null ? 1 : 0) +
      (this.searchDateFrom ? 1 : 0) +
      (this.searchDateTo ? 1 : 0);
  }

  private getCashPaymentFilterValue(item: CashFlowItem): 'paid' | 'unpaid' | 'partial' {
    if (item.hasAdvances || (Number(item.totalAdvances) || 0) > 0) return 'partial';
    return item.isPaid ? 'paid' : 'unpaid';
  }

  private cashAmountColumnHasValue(item: CashFlowItem, column: string): boolean {
    const amount = Number((item as any)?.[column]);
    return Number.isFinite(amount) && Math.abs(amount) > 0.000001;
  }

  private getCashReplicationFilterValue(item: CashFlowItem): string {
    const state = Number(item.replicationState);
    if (state === 2) return 'replicated';
    if (state === 1) return 'partial';
    return 'none';
  }

  public normalizeCashAmountRange(): void {
    if (this.cashAmountMin !== null && this.cashAmountMax !== null && this.cashAmountMin > this.cashAmountMax) {
      [this.cashAmountMin, this.cashAmountMax] = [this.cashAmountMax, this.cashAmountMin];
    }
    this.filterItems();
  }

  public clearCashAmountRange(): void {
    this.cashAmountMin = null;
    this.cashAmountMax = null;
    this.filterItems();
  }

  private matchesCashAmountRange(item: CashFlowItem): boolean {
    if (this.cashAmountMin === null && this.cashAmountMax === null) return true;

    const columns = this.selectedCashAmountFilters.length > 0
      ? this.selectedCashAmountFilters
      : this.cashAmountFilterOptions.map(option => option.value);

    return columns.some(column => {
      const rawAmount = Number((item as any)?.[column]);
      if (!Number.isFinite(rawAmount) || Math.abs(rawAmount) <= 0.000001) return false;

      const amount = Math.abs(rawAmount);
      return (this.cashAmountMin === null || amount >= this.cashAmountMin) &&
        (this.cashAmountMax === null || amount <= this.cashAmountMax);
    });
  }

  private matchesCashFilters(item: CashFlowItem): boolean {
    const matchesAny = (values: string[], matcher: (value: string) => boolean): boolean =>
      values.length === 0 || values.some(matcher);

    const matchesPayment = (value: string): boolean =>
      value === this.getCashPaymentFilterValue(item);
    if (!matchesAny(this.selectedCashPaymentFilters, matchesPayment)) return false;
    if (this.excludedCashPaymentFilters.some(matchesPayment)) return false;

    const matchesAmount = (value: string): boolean => this.cashAmountColumnHasValue(item, value);
    if (!matchesAny(this.selectedCashAmountFilters, matchesAmount)) return false;
    if (this.excludedCashAmountFilters.some(matchesAmount)) return false;
    if (!this.matchesCashAmountRange(item)) return false;

    const replicationState = this.getCashReplicationFilterValue(item);
    const matchesReplication = (value: string): boolean => replicationState === value;
    if (!matchesAny(this.selectedCashReplicationFilters, matchesReplication)) return false;
    if (this.excludedCashReplicationFilters.some(matchesReplication)) return false;

    return true;
  }

  private normalizeCashItemDate(value: unknown): string {
    if (!value) return '';
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    const normalized = String(value);
    return normalized.includes('T') ? normalized.split('T')[0] : normalized.slice(0, 10);
  }

  private matchesCashDate(item: CashFlowItem, allowMissingDate: boolean): boolean {
    if (!this.searchDateFrom && !this.searchDateTo) return true;

    const itemDate = this.normalizeCashItemDate(item.date);
    // El reporte histórico ya viene limitado por el rango y agrupa conceptos,
    // por eso sus filas no tienen una fecha propia para comparar.
    if (!itemDate) return allowMissingDate;

    // Una sola fecha representa un día específico. El período histórico se
    // activa únicamente cuando Desde y Hasta están completos.
    if (this.searchDateFrom && !this.searchDateTo) return itemDate === this.searchDateFrom;
    if (!this.searchDateFrom && this.searchDateTo) return itemDate === this.searchDateTo;

    return (!this.searchDateFrom || itemDate >= this.searchDateFrom) &&
      (!this.searchDateTo || itemDate <= this.searchDateTo);
  }

  private matchesCashItem(item: CashFlowItem, term: string, allowMissingDate: boolean): boolean {
    const searchStr = `${item.rowNum || ''} ${item.description || ''} ${item.depo || ''} ${item.casa || ''} ${item.retiros || ''} ${item.extras || ''} ${item.iaia || ''}`.toLowerCase();
    const matchesText = !term || searchStr.includes(term);
    return matchesText && this.matchesCashDate(item, allowMissingDate) && this.matchesCashFilters(item);
  }

  onItemChange(item: CashFlowItem): void {
    if (this.isHistoricalView) return;
    if (item.date === '') item.date = null as any;
    this.syncUsdAmounts(item);
    
    // Si el usuario pone el color blanco, lo interpretamos como "sin color"
    if (item.color && item.color.toLowerCase() === '#ffffff') {
      item.color = null as any;
    }
    
    // Al modificar, actualizamos ambos paneles
    this.calculateMonthlyTotals(); 
    this.calculateTableTotals();
    
    this.saveSubject.next(item); 
  }

  saveItem(item: CashFlowItem): void {
    if (this.isHistoricalView) return;
    const isNewItem = !item.id || item.id === 0;
    const payloadToSave: CashFlowItem = {
      ...item,
      depo: item.depo || 0,
      casa: item.casa || 0,
      retiros: item.retiros || 0,
      extras: item.extras || 0,
      iaia : item.iaia || 0
    };

    this.cashService.upsertItem(payloadToSave, this.selectedMonth, this.selectedYear).subscribe(id => {
      item.id = id;

      // Recién ahora la fila tiene una identidad persistida. Guardamos el
      // orden completo para que la inserción quede exactamente debajo de la
      // fila desde la que se accionó el botón.
      if (isNewItem) {
        this.persistCurrentCashItemOrder();
      }
    });
  }

  async deleteItem(item: any): Promise<void> {
    if (this.isHistoricalView) {
      this.showHistoricalReadOnlyNotice();
      return;
    }
    const confirmed = await this.deleteConfirmation.confirm({
      message: 'Esta acción eliminará el concepto contable.'
    });
    if (!confirmed) return;

    const oldState = JSON.parse(JSON.stringify(item));
    const realIndex = this.items.indexOf(item);

    if (!item.id) {
      if (realIndex !== -1) {
        this.recordHistoryAction({ type: 'ITEM_DELETE', oldState, anchorMonth: this.selectedMonth, anchorYear: this.selectedYear });
        this.items.splice(realIndex, 1);
        this.filterItems();
        this.calculateMonthlyTotals();
      }
      return;
    }

    this.cashService.deleteItem(item.id).subscribe(() => {
      if (realIndex !== -1) {
        this.recordHistoryAction({ type: 'ITEM_DELETE', targetId: item.id, oldState, anchorMonth: this.selectedMonth, anchorYear: this.selectedYear });
        this.items.splice(realIndex, 1);
        this.filterItems();
        this.calculateMonthlyTotals();
      }
    });
  }

filterItems(): void {
  const requestSequence = ++this.historicalFilterRequestSequence;
  const term = this.searchTerm.toLowerCase().trim();
  
  if (this.searchDateFrom && this.searchDateTo) {
    const requestedDateFrom = this.searchDateFrom;
    const requestedDateTo = this.searchDateTo;
    if (!this.isHistoricalView) this.clearItemSelection();
    this.isHistoricalView = true;
    this.isLoading = true;
    
    this.cashService.getHistoricalReport(requestedDateFrom, requestedDateTo).subscribe({
      next: (data) => {
        if (
          requestSequence !== this.historicalFilterRequestSequence ||
          requestedDateFrom !== this.searchDateFrom ||
          requestedDateTo !== this.searchDateTo
        ) return;

        data.forEach((item, index) => {
          item.id = -(index + 1);
          item.rowNum = index + 1; 
        });
        
        // El backend ya limita el período del reporte; se aplican aquí el
        // texto y todos los filtros inclusivos/excluyentes de la planilla.
        this.filteredItems = data.filter(item => this.matchesCashItem(item, term, true));
        
        this.calculateTableTotals();
        this.isLoading = false;
      },
      error: () => {
        if (requestSequence !== this.historicalFilterRequestSequence) return;
        this.isLoading = false;
        Swal.fire('Error', 'No se pudo generar el reporte histórico', 'error');
      }
    });
  } 
  else {
    if (this.isHistoricalView) this.clearItemSelection();
    this.isHistoricalView = false;
    this.isLoading = false;

    this.items.forEach((item, index) => {
      item.rowNum = index + 1;
    });

    this.filteredItems = this.items.filter(item => this.matchesCashItem(item, term, false));
    this.calculateTableTotals();
  }
}

  toggleCashDatePicker(field: 'from' | 'to', event: Event): void {
    event.stopPropagation();

    if (this.cashDatePickerField === field) {
      this.cashDatePickerField = null;
      return;
    }

    const selectedDate = field === 'from' ? this.searchDateFrom : this.searchDateTo;
    if (selectedDate) {
      const [year, month] = selectedDate.split('-').map(Number);
      this.cashDatePickerYear = year;
      this.cashDatePickerMonth = month;
    } else {
      this.cashDatePickerYear = this.selectedYear;
      this.cashDatePickerMonth = this.selectedMonth;
    }

    this.cashDatePickerField = field;
  }

  changeCashDatePickerMonth(delta: number, event: Event): void {
    event.stopPropagation();
    const nextMonth = new Date(this.cashDatePickerYear, this.cashDatePickerMonth - 1 + delta, 1);
    this.cashDatePickerYear = nextMonth.getFullYear();
    this.cashDatePickerMonth = nextMonth.getMonth() + 1;
  }

  get cashDatePickerTitle(): string {
    return `${this.cashCalendarMonths[this.cashDatePickerMonth - 1]} ${this.cashDatePickerYear}`;
  }

  get cashDatePickerDays(): Array<{
    date: string;
    day: number;
    currentMonth: boolean;
    selected: boolean;
    disabled: boolean;
  }> {
    const firstDay = new Date(this.cashDatePickerYear, this.cashDatePickerMonth - 1, 1);
    const mondayOffset = (firstDay.getDay() + 6) % 7;
    const gridStart = new Date(this.cashDatePickerYear, this.cashDatePickerMonth - 1, 1 - mondayOffset);
    const selectedDate = this.cashDatePickerField === 'to' ? this.searchDateTo : this.searchDateFrom;

    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + index);
      const year = date.getFullYear();
      const month = String(date.getMonth() + 1).padStart(2, '0');
      const day = String(date.getDate()).padStart(2, '0');
      const isoDate = `${year}-${month}-${day}`;

      return {
        date: isoDate,
        day: date.getDate(),
        currentMonth: date.getMonth() + 1 === this.cashDatePickerMonth,
        selected: isoDate === selectedDate,
        disabled: this.cashDatePickerField === 'to' && !!this.searchDateFrom && isoDate < this.searchDateFrom
      };
    });
  }

  selectCashDate(day: { date: string; disabled: boolean }, event: Event): void {
    event.stopPropagation();
    if (day.disabled || !this.cashDatePickerField) return;

    if (this.cashDatePickerField === 'from') {
      this.searchDateFrom = day.date;
      if (this.searchDateTo && this.searchDateTo < day.date) {
        this.searchDateTo = '';
      }
    } else {
      this.searchDateTo = day.date;
    }

    this.cashDatePickerField = null;
    this.filterItems();
  }

  openItemDatePicker(item: CashFlowItem, event: MouseEvent): void {
    event.stopPropagation();
    if (this.isHistoricalView) {
      this.showHistoricalReadOnlyNotice();
      return;
    }

    if (this.itemDatePickerItem === item) {
      this.closeItemDatePicker();
      return;
    }

    const trigger = event.currentTarget as HTMLElement;
    const rect = trigger.getBoundingClientRect();
    const popupWidth = 292;
    const popupHeight = 326;
    const viewportMargin = 12;
    const preferredTop = rect.bottom + 8;

    this.itemDatePickerPosition = {
      top: preferredTop + popupHeight <= window.innerHeight - viewportMargin
        ? preferredTop
        : Math.max(viewportMargin, rect.top - popupHeight - 8),
      left: Math.min(
        window.innerWidth - popupWidth - viewportMargin,
        Math.max(viewportMargin, rect.left - 12)
      )
    };

    this.captureItem(item);
    this.itemDatePickerItem = item;
  }

  closeItemDatePicker(): void {
    this.itemDatePickerItem = null;
    this.capturedItemState = '';
  }

  get itemDatePickerTitle(): string {
    return `${this.cashCalendarMonths[this.selectedMonth - 1]} ${this.selectedYear}`;
  }

  get itemDatePickerDays(): Array<{
    date: string;
    day: number;
    selected: boolean;
    gridColumnStart: number | null;
  }> {
    const month = String(this.selectedMonth).padStart(2, '0');
    const lastDay = new Date(this.selectedYear, this.selectedMonth, 0).getDate();
    const firstDayColumn = (new Date(this.selectedYear, this.selectedMonth - 1, 1).getDay() + 6) % 7 + 1;
    const selectedDate = this.normalizeCashItemDate(this.itemDatePickerItem?.date);

    return Array.from({ length: lastDay }, (_, index) => {
      const day = index + 1;
      const date = `${this.selectedYear}-${month}-${String(day).padStart(2, '0')}`;
      return {
        date,
        day,
        selected: date === selectedDate,
        gridColumnStart: index === 0 ? firstDayColumn : null
      };
    });
  }

  selectItemDate(day: { date: string }, event: Event): void {
    event.stopPropagation();
    const item = this.itemDatePickerItem;
    if (!item) return;

    item.date = day.date;
    this.itemDatePickerItem = null;
    this.checkItemChange(item);
    this.onItemChange(item);
  }

  async clearItemDate(item: CashFlowItem, event: Event): Promise<void> {
    event.stopPropagation();
    const confirmed = await this.deleteConfirmation.confirm({
      title: '¿Borrar fecha?',
      message: 'El movimiento quedará sin una fecha asignada',
      highlightedText: item.description || 'este movimiento',
      messageSuffix: '.'
    });
    if (!confirmed) return;

    item.date = null as any;
    this.itemDatePickerItem = null;
    this.checkItemChange(item);
    this.onItemChange(item);
  }

  formatCashFilterDate(value: string): string {
    if (!value) return 'dd/mm/aaaa';
    const [year, month, day] = value.split('-');
    return `${day}/${month}/${year}`;
  }

  showHistoricalReadOnlyNotice(): void {
    Swal.fire({
      toast: true,
      position: 'top-end',
      icon: 'info',
      titleText: 'Período histórico: solo lectura',
      text: 'Quitá el rango de fechas para volver a modificar movimientos.',
      showConfirmButton: false,
      showCloseButton: true,
      closeButtonAriaLabel: 'Cerrar aviso de solo lectura',
      closeButtonHtml: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
      backdrop: false,
      focusConfirm: false,
      returnFocus: false,
      customClass: {
        container: 'guarde-result-container',
        popup: 'guarde-result-toast cash-readonly-toast',
      },
      timer: 3200,
      timerProgressBar: false,
      didOpen: (toast) => {
        toast.addEventListener('mouseenter', () => Swal.stopTimer());
        toast.addEventListener('mouseleave', () => {
          if (!toast.contains(document.activeElement)) Swal.resumeTimer();
        });
        toast.addEventListener('focusin', () => Swal.stopTimer());
        toast.addEventListener('focusout', () => {
          if (!toast.matches(':hover')) Swal.resumeTimer();
        });
      },
    });
  }

  clearDateFilter(): void {
    this.searchDateFrom = '';
    this.searchDateTo = '';
    this.cashDatePickerField = null;
    this.filterItems();
  }

  // --- MATEMÁTICAS SEPARADAS ---
  
  // 1. Calcula siempre sobre 'this.items' (Panel Izquierdo - Datos Reales del Mes)
  calculateMonthlyTotals(): void {
    this.totals = { depo: 0, casa: 0, retiros: 0, extras: 0, iaia: 0, pagado: 0, aPagar: 0, faltaPagar: 0 };

    this.items.forEach(item => {
      this.totals.depo += Number(item.depo) || 0;
      this.totals.casa += Number(item.casa) || 0;
      this.totals.retiros += Number(item.retiros) || 0;
      this.totals.extras += Number(item.extras) || 0;
      this.totals.iaia += Number(item.iaia) || 0;

      const costoFila = (Number(item.depo) || 0) + (Number(item.casa) || 0);
      if (item.hasAdvances) {
        this.totals.pagado += Number(item.totalAdvances) || 0;
      } else if (item.isPaid) {
        this.totals.pagado += costoFila;
      }
    });

    this.totals.aPagar = this.totals.depo + this.totals.casa;
    this.totals.faltaPagar = this.totals.aPagar - this.totals.pagado; 
  }

  // 2. Calcula siempre sobre 'this.filteredItems' (Pie de la Tabla - Cambia con búsquedas)
  calculateTableTotals(): void {
    this.tableTotals = { depo: 0, casa: 0, retiros: 0, extras: 0, iaia: 0, pagado: 0 };

    this.filteredItems.forEach(item => {
      this.tableTotals.depo += Number(item.depo) || 0;
      this.tableTotals.casa += Number(item.casa) || 0;
      this.tableTotals.retiros += Number(item.retiros) || 0;
      this.tableTotals.extras += Number(item.extras) || 0;
      this.tableTotals.iaia += Number(item.iaia) || 0;

      const costoFila = (Number(item.depo) || 0) + (Number(item.casa) || 0);
      if (item.hasAdvances) {
        this.tableTotals.pagado += Number(item.totalAdvances) || 0;
      } else if (item.isPaid) {
        this.tableTotals.pagado += costoFila;
      }
    });
  }

  calculateNetBalance(): void {
    const totalRealIncome = (this.summary.totalSystemIncome || 0) + 
                            (this.summary.totalAdvancePayments || 0);
                            
    this.summary.netBalance = totalRealIncome - this.summary.totalManualExpenses;
  }

  /** Las flechas del selector de meses: un mes hacia atrás (-1) o hacia adelante (+1). */
  changeMonth(delta: number): void {
    let m = this.selectedMonth + delta;
    let y = this.selectedYear;

    if (m > 12) {
        m = 1;
        y++;
    }
    if (m < 1) {
        m = 12;
        y--;
    }

    this.goToMonth(m, y);
  }

  /**
   * Va a un mes (1-12) de un año, tanto desde las flechas como desde el panel de meses. Pide confirmación antes de
   * recargar. Los filtros y la selección sólo se limpian si se confirma: cancelar no pierde lo que se estaba mirando.
   */
  goToMonth(m: number, y: number): void {
    if (m === this.selectedMonth && y === this.selectedYear) return;

    if (y < 2026) {
        Swal.fire('Atención', 'No se pueden consultar o planificar datos anteriores al 2026.', 'warning');
        return;
    }

    const targetDate = new Date(y, m - 1, 1);
    const targetMonthName = targetDate.toLocaleString('es-ES', { month: 'long', year: 'numeric' });

    Swal.fire({
      title: `¿Ir a ${targetMonthName}?`,
      text: 'Se cargarán todos los movimientos y estadísticas de ese mes.',
      icon: 'question',
      showCancelButton: true,
      confirmButtonText: 'Sí, cambiar',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#2563eb',
      cancelButtonColor: '#9ca3af'
    }).then((result) => {
      if (result.isConfirmed) {
        // La nota de una cuenta que se estaba escribiendo se guarda antes de cambiar de mes.
        if (this.activeCommentAccount) this.closeAccountComment(this.activeCommentAccount);
        this.searchDateFrom = '';
        this.searchDateTo = '';
        this.searchTerm = '';
        this.isHistoricalView = false;
        this.clearItemSelection();
        this.selectedMonth = m;
        this.selectedYear = y;
        localStorage.setItem('cash_selected_month', this.selectedMonth.toString());
        localStorage.setItem('cash_selected_year', this.selectedYear.toString());
        this.loadData();
      }
    });
  }

  // --- HISTORIAL DE SALDOS ---
  openBalanceHistory(account: FinancialAccount): void {
    this.balanceHistoryAccount = account;
  }

  closeBalanceHistory(): void {
    this.balanceHistoryAccount = null;
  }

  // --- PRESENCIA EN LOS SALDOS (quién está editando cada cuenta) ---
  onAccountBalanceFocus(account: FinancialAccount): void {
    this.cashSignalrService.focusAccount(account.id);
  }

  onAccountBalanceBlur(account: FinancialAccount): void {
    this.cashSignalrService.blurAccount(account.id);
  }

  get cashViewersTitle(): string {
    return 'También en Caja: ' + this.cashViewers.map(v => v.displayName).join(', ');
  }

  /** Otras personas con el saldo de esa cuenta en foco. */
  editorsOf(account: FinancialAccount): CashPresenceEntry[] {
    return (account.id && this.accountEditors.get(account.id)) || [];
  }

  private announceCashPeriod(): void {
    const key = `${this.selectedYear}-${this.selectedMonth}`;
    if (this.joinedPeriodKey === key) return;
    this.joinedPeriodKey = key;
    this.cashSignalrService.joinCash(this.selectedMonth, this.selectedYear);
  }

  private refreshPresence(): void {
    const ownConnection = this.cashSignalrService.connectionId;
    const others = this.presenceEntries.filter(e => e.connectionId !== ownConnection);

    const editors = new Map<number, CashPresenceEntry[]>();
    for (const entry of others) {
      if (!entry.editingAccountId) continue;
      const list = editors.get(entry.editingAccountId) ?? [];
      if (!list.some(e => e.userKey === entry.userKey)) list.push(entry);
      editors.set(entry.editingAccountId, list);
    }
    this.accountEditors = editors;

    const seen = new Set<string>();
    this.cashViewers = others.filter(e =>
      e.month === this.selectedMonth && e.year === this.selectedYear && !seen.has(e.userKey) && !!seen.add(e.userKey));
    this.cdr.markForCheck();
  }

  onAccountChange(account: FinancialAccount, source: 'edit' | 'clear' = 'edit'): void {
    this.calculateAccountTotals();
    this.cashService.updateAccountBalance(account.id!, account.balance, this.selectedMonth, this.selectedYear, source).subscribe({
        error: () => Swal.fire('Error', 'No se pudo actualizar el saldo', 'error')
    });
  }

  onAccountNameChange(account: FinancialAccount): void {
    if (!account.name || account.name.trim() === '') {
      Swal.fire('Atención', 'El nombre de la cuenta no puede quedar vacío.', 'warning');
      return;
    }

    this.cashService.updateAccountName(account.id!, account.name).subscribe({
        error: () => Swal.fire('Error', 'No se pudo guardar el nuevo nombre de la cuenta', 'error')
    });
  }

  addAccount(): void {
    Swal.fire({
      title: `<span class="cash-account-heading"><span class="cash-account-heading__icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5h16v14H3zM3 9h16M15 13h6v4h-6z"/></svg></span>Nueva cuenta</span>`,
      width: '34rem',
      customClass: { popup: 'cash-account-dialog' },
      html: `
        <div class="cash-account-form">
          <p class="cash-account-form__intro">Agregá un banco, una caja u otra cuenta a tus saldos disponibles.</p>
          <div class="cash-account-form__field">
            <label class="g-label" for="acc-name">Nombre de la cuenta</label>
            <input id="acc-name" name="account-name" class="g-field" placeholder="Ej.: Banco Galicia" aria-required="true">
          </div>
          <div class="cash-account-form__grid">
            <div class="cash-account-form__field">
              <label class="g-label" for="acc-type">Tipo de cuenta</label>
              <select id="acc-type" name="account-type" class="g-field">
                <option value="Banco">Banco</option>
                <option value="Caja">Caja</option>
                <option value="Otro">Otro</option>
              </select>
            </div>
            <div class="cash-account-form__field">
              <label class="g-label" for="acc-currency">Moneda</label>
              <select id="acc-currency" name="account-currency" class="g-field">
                <option value="ARS">Pesos (ARS)</option>
                <option value="USD">Dólares (USD)</option>
              </select>
            </div>
          </div>
          <div class="cash-account-form__opening"><span>Saldo inicial</span><strong>0,00</strong></div>
        </div>
      `,
      didOpen: () => document.getElementById('acc-name')?.focus(),
      showCancelButton: true,
      confirmButtonText: 'Crear cuenta',
      preConfirm: () => {
        const name = (document.getElementById('acc-name') as HTMLInputElement).value;
        const type = (document.getElementById('acc-type') as HTMLSelectElement).value;
        const currency = (document.getElementById('acc-currency') as HTMLSelectElement).value;
        if (!name) Swal.showValidationMessage('El nombre es requerido');
        return { name, type, balance: 0, currency } as FinancialAccount;
      }
    }).then((result) => {
      if (result.isConfirmed) {
        this.cashService.createAccount(result.value, this.selectedMonth, this.selectedYear).subscribe(id => {
          const newAcc = { ...result.value, id };
          this.recordHistoryAction({
            type: 'ACCOUNT_CREATE',
            targetId: newAcc.id,
            newState: JSON.parse(JSON.stringify(newAcc)),
            anchorMonth: this.selectedMonth,
            anchorYear: this.selectedYear
          });
          this.accounts.push(newAcc);
          this.calculateAccountTotals(); 
          Swal.success('Cuenta creada', 'La cuenta se agregó correctamente.');
        });
      }
    });
  }

  async deleteAccount(account: FinancialAccount, index: number): Promise<void> {
    const confirmed = await this.deleteConfirmation.confirm({
      message: 'Se borrará la cuenta',
      highlightedText: account.name,
      messageSuffix: 'y su saldo actual.'
    });
    if (!confirmed) return;

    const oldState = JSON.parse(JSON.stringify(account));
    // Si el saldo de esta cuenta tenía el foco, el input desaparece sin blur: avisar que ya no se edita.
    this.cashSignalrService.blurAccount(account.id);
    this.cashService.deleteAccount(account.id!).subscribe(() => {
      this.recordHistoryAction({ type: 'ACCOUNT_DELETE', targetId: account.id, oldState, anchorMonth: this.selectedMonth, anchorYear: this.selectedYear });
      this.accounts.splice(index, 1);
      this.calculateAccountTotals();
    });
  }

  calculateAccountTotals(): void {
    this.accountTotals = {
      ars: { total: 0, banks: 0, cash: 0, others: 0 },
      usd: { total: 0, banks: 0, cash: 0, others: 0 }
    };

    this.accounts.forEach(curr => {
      const bal = Number(curr.balance) || 0;
      const currency = curr.currency === 'USD' ? 'usd' : 'ars';
      this.accountTotals[currency].total += bal;

      if (curr.type === 'Banco') {
        this.accountTotals[currency].banks += bal;
      } else if (['Caja Fuerte', 'Billetera', 'Caja'].includes(curr.type)) {
        this.accountTotals[currency].cash += bal;
      } else if (curr.type === 'Otro') { 
        this.accountTotals[currency].others += bal;
      }
    });
  } 

  onCommentMouseEnter(item: CashFlowItem): void {
    if (this.commentLeaveTimer) {
      clearTimeout(this.commentLeaveTimer);
      this.commentLeaveTimer = null;
    }

    if (this.activeCommentItem === item) return;

    if (this.commentHoverTimer) {
      clearTimeout(this.commentHoverTimer);
    }

    this.commentHoverTimer = setTimeout(() => {
      // Hover must never replace a note that the operator pinned for editing.
      if ((this.activeCommentItem && this.isCommentPinned) ||
          (this.activeCommentAccount && this.isAccountCommentPinned)) return;
      if (this.activeCommentItem && !this.isCommentPinned && this.activeCommentItem !== item) {
        this.closeComment(this.activeCommentItem);
      }
      if (this.activeCommentAccount) this.closeAccountComment(this.activeCommentAccount);
      this.activeCommentItem = item;
      this.isCommentPinned = false;
      setTimeout(() => {
        const activeTextarea = document.getElementById('excel-comment-' + item.id) as HTMLTextAreaElement;
        if (activeTextarea) {
          activeTextarea.style.height = 'auto';
          activeTextarea.style.height = activeTextarea.scrollHeight + 'px';
        }
      }, 0);
    }, 400);
  }

  onCommentMouseLeave(item: CashFlowItem): void {
    if (this.commentHoverTimer) {
      clearTimeout(this.commentHoverTimer);
      this.commentHoverTimer = null;
    }

    if (this.activeCommentItem === item && !this.isCommentPinned) {
      if (this.commentLeaveTimer) {
        clearTimeout(this.commentLeaveTimer);
      }
      this.commentLeaveTimer = setTimeout(() => {
        if (this.activeCommentItem === item && !this.isCommentPinned) {
          this.closeComment(item);
        }
      }, 100);
    }
  }

  pinComment(item: CashFlowItem): void {
    if (this.commentLeaveTimer) {
      clearTimeout(this.commentLeaveTimer);
      this.commentLeaveTimer = null;
    }
    if (this.activeCommentItem === item) {
      this.isCommentPinned = true;
      setTimeout(() => {
        const activeTextarea = document.getElementById('excel-comment-' + item.id) as HTMLTextAreaElement;
        if (activeTextarea && document.activeElement !== activeTextarea) {
          activeTextarea.focus();
        }
      }, 0);
    }
  }

  toggleComment(item: CashFlowItem): void {
    if (this.commentHoverTimer) {
      clearTimeout(this.commentHoverTimer);
      this.commentHoverTimer = null;
    }
    if (this.commentLeaveTimer) {
      clearTimeout(this.commentLeaveTimer);
      this.commentLeaveTimer = null;
    }

    if (this.activeCommentItem === item) {
      if (this.isCommentPinned) {
        this.closeComment(item);
      } else {
        this.isCommentPinned = true;
        setTimeout(() => {
          const activeTextarea = document.getElementById('excel-comment-' + item.id) as HTMLTextAreaElement;
          if (activeTextarea) {
            activeTextarea.focus();
          }
        }, 0);
      }
    } else {
      if (this.activeCommentItem) {
        this.closeComment(this.activeCommentItem);
      }
      if (this.activeCommentAccount) this.closeAccountComment(this.activeCommentAccount);
      this.activeCommentItem = item;
      this.isCommentPinned = true;
      setTimeout(() => {
        const activeTextarea = document.getElementById('excel-comment-' + item.id) as HTMLTextAreaElement;
        if (activeTextarea) {
          activeTextarea.style.height = 'auto';
          activeTextarea.style.height = activeTextarea.scrollHeight + 'px';
          activeTextarea.focus();
        }
      }, 0);
    }
  }

  closeComment(item: CashFlowItem): void {
    if (this.commentHoverTimer) {
      clearTimeout(this.commentHoverTimer);
      this.commentHoverTimer = null;
    }
    if (this.commentLeaveTimer) {
      clearTimeout(this.commentLeaveTimer);
      this.commentLeaveTimer = null;
    }
    this.checkItemChange(item);
    this.activeCommentItem = null;
    this.isCommentPinned = false;
    this.onItemChange(item); 
  }

  autoResizeTextarea(event: Event): void {
    const textarea = event.target as HTMLTextAreaElement;
    textarea.style.height = 'auto';
    textarea.style.height = textarea.scrollHeight + 'px';
  }

  blurInput(event: Event): void {
    (event.target as HTMLElement).blur();
  }

  onCommentEnter(event: Event, item: CashFlowItem): void {
    event.preventDefault();
    this.closeComment(item);
  }

  // ===== Notas de las cuentas =====
  // Misma mecánica que la nota de un movimiento: el botón abre el popup (con el mouse encima, a los 400 ms; con un clic
  // queda fijo y toma el foco), se cierra con la X, Enter, Escape o un clic afuera, y al cerrar se guarda si cambió.

  hasAccountComment(account: FinancialAccount): boolean {
    return !!account.comment && account.comment.trim() !== '';
  }

  private clearAccountCommentTimers(): void {
    if (this.accountCommentHoverTimer) {
      clearTimeout(this.accountCommentHoverTimer);
      this.accountCommentHoverTimer = null;
    }
    if (this.accountCommentLeaveTimer) {
      clearTimeout(this.accountCommentLeaveTimer);
      this.accountCommentLeaveTimer = null;
    }
  }

  private openAccountComment(account: FinancialAccount, pinned: boolean): void {
    // Un solo popup de nota a la vez: el de un movimiento o el de otra cuenta se cierran (y se guardan) primero.
    if (this.activeCommentItem) this.closeComment(this.activeCommentItem);
    if (this.activeCommentAccount && this.activeCommentAccount !== account) this.closeAccountComment(this.activeCommentAccount);

    this.activeCommentAccount = account;
    this.isAccountCommentPinned = pinned;
    this.accountCommentBaseline = account.comment ?? '';
    setTimeout(() => {
      const textarea = document.getElementById('account-comment-' + account.id) as HTMLTextAreaElement | null;
      if (!textarea) return;
      textarea.style.height = 'auto';
      textarea.style.height = textarea.scrollHeight + 'px';
      if (pinned) textarea.focus();
    }, 0);
  }

  onAccountCommentMouseEnter(account: FinancialAccount): void {
    if (this.accountCommentLeaveTimer) {
      clearTimeout(this.accountCommentLeaveTimer);
      this.accountCommentLeaveTimer = null;
    }
    if (this.activeCommentAccount === account) return;
    if (this.accountCommentHoverTimer) clearTimeout(this.accountCommentHoverTimer);

    this.accountCommentHoverTimer = setTimeout(() => {
      this.accountCommentHoverTimer = null;
      // Una nota que se está escribiendo (fija) no se reemplaza por pasar el mouse sobre otra cuenta.
      if ((this.activeCommentAccount && this.isAccountCommentPinned) ||
          (this.activeCommentItem && this.isCommentPinned)) return;
      this.openAccountComment(account, false);
    }, 400);
  }

  onAccountCommentMouseLeave(account: FinancialAccount): void {
    if (this.accountCommentHoverTimer) {
      clearTimeout(this.accountCommentHoverTimer);
      this.accountCommentHoverTimer = null;
    }
    if (this.activeCommentAccount === account && !this.isAccountCommentPinned) {
      if (this.accountCommentLeaveTimer) clearTimeout(this.accountCommentLeaveTimer);
      this.accountCommentLeaveTimer = setTimeout(() => {
        if (this.activeCommentAccount === account && !this.isAccountCommentPinned) this.closeAccountComment(account);
      }, 100);
    }
  }

  /** Un clic o el foco en el popup lo deja fijo (no se cierra al sacar el mouse) y pone el cursor en la nota. */
  pinAccountComment(account: FinancialAccount): void {
    if (this.accountCommentLeaveTimer) {
      clearTimeout(this.accountCommentLeaveTimer);
      this.accountCommentLeaveTimer = null;
    }
    if (this.activeCommentAccount !== account) return;
    this.isAccountCommentPinned = true;
    setTimeout(() => {
      const textarea = document.getElementById('account-comment-' + account.id) as HTMLTextAreaElement | null;
      if (textarea && document.activeElement !== textarea) textarea.focus();
    }, 0);
  }

  toggleAccountComment(account: FinancialAccount): void {
    this.clearAccountCommentTimers();

    if (this.activeCommentAccount === account) {
      if (this.isAccountCommentPinned) {
        this.closeAccountComment(account);
      } else {
        this.pinAccountComment(account);
      }
      return;
    }
    this.openAccountComment(account, true);
  }

  closeAccountComment(account: FinancialAccount): void {
    this.clearAccountCommentTimers();
    // Historial (Ctrl+Z) primero: compara contra el estado capturado cuando el texto tomó el foco.
    this.checkAccountChange(account);
    const changed = (account.comment ?? '') !== this.accountCommentBaseline;
    if (this.activeCommentAccount === account) {
      this.activeCommentAccount = null;
      this.isAccountCommentPinned = false;
    }
    if (changed) this.saveAccountComment(account);
  }

  private saveAccountComment(account: FinancialAccount): void {
    const text = (account.comment ?? '').trim();
    const previous = this.accountCommentBaseline;
    account.comment = text;
    this.accountCommentBaseline = text;
    this.cashService.updateAccountComment(account.id!, text).subscribe({
      next: res => { account.commentUpdatedAt = res?.commentUpdatedAt ?? null; },
      error: () => {
        // Que la pantalla no muestre como guardada una nota que el servidor no tiene.
        account.comment = previous;
        this.accountCommentBaseline = previous;
        Swal.fire('Error', 'No se pudo guardar la nota de la cuenta.', 'error');
      }
    });
  }

  onAccountCommentInput(event: Event, account: FinancialAccount): void {
    this.autoResizeTextarea(event);
    account.commentUpdatedAt = new Date();
  }

  /** Enter guarda y cierra (como en los movimientos); Shift+Enter agrega un salto de línea. */
  onAccountCommentEnter(event: Event, account: FinancialAccount): void {
    if ((event as KeyboardEvent).shiftKey) return;
    event.preventDefault();
    this.closeAccountComment(account);
  }

  async deleteAccountComment(account: FinancialAccount): Promise<void> {
    const confirmed = await this.deleteConfirmation.confirm({
      title: '¿Borrar nota?',
      message: 'Se eliminará la nota de la cuenta',
      highlightedText: account.name || 'esta cuenta',
      messageSuffix: '.'
    });
    if (!confirmed) return;

    this.captureAccount(account);
    account.comment = '';
    account.commentUpdatedAt = new Date();
    this.checkAccountChange(account);
    this.activeCommentAccount = null;
    this.isAccountCommentPinned = false;
    this.saveAccountComment(account);
  }

  dropItem(event: CdkDragDrop<CashFlowItem[]>) {
    if (this.isHistoricalView) return; 

    const draggedItem = this.filteredItems[event.previousIndex];
    const isMultiDrag = this.selectedItemIds.length > 1 && this.selectedItemIds.includes(draggedItem.id!);

    if (isMultiDrag) {
      const itemsToMove = this.filteredItems.filter(item => this.selectedItemIds.includes(item.id!));
      const remainingItems = this.filteredItems.filter(item => !this.selectedItemIds.includes(item.id!));
      
      // Simulamos el movimiento del ítem que el usuario agarró
      const simulated = [...this.filteredItems];
      moveItemInArray(simulated, event.previousIndex, event.currentIndex);
      
      // Contamos cuántos ítems "NO seleccionados" quedaron por encima de la posición de destino
      let unselectedBeforeTarget = 0;
      for (let i = 0; i < event.currentIndex; i++) {
          if (!this.selectedItemIds.includes(simulated[i].id!)) {
              unselectedBeforeTarget++;
          }
      }

      // Insertamos el bloque completo justo después de esos elementos
      remainingItems.splice(unselectedBeforeTarget, 0, ...itemsToMove);
      this.filteredItems = remainingItems;
    } else {
      moveItemInArray(this.filteredItems, event.previousIndex, event.currentIndex);
    }

    // Reasignamos el orden y estampamos el nuevo N° de fila para que se actualice visualmente
    const reorderedItems = this.filteredItems.map((item, index) => {
      item.displayOrder = index;
      (item as any).rowNum = index + 1; 

      const originalItem = this.items.find(i => i.id === item.id);
      if (originalItem) {
          originalItem.displayOrder = index;
          (originalItem as any).rowNum = index + 1; 
      }

      return { id: item.id!, displayOrder: index };
    });
    
    this.sortItems(); 
    this.cashService.updateItemsOrder(reorderedItems).subscribe();
  }

  getSelectedAccountsList(): FinancialAccount[] {
  return this.accounts.filter(acc => this.selectedAccountIds.includes(acc.id!));
}

// 2. Método dropAccount con soporte de multi-drag y cálculo milimétrico de inserción
dropAccount(event: CdkDragDrop<FinancialAccount[]>) {
  const draggedAccount = this.accounts[event.previousIndex];
  const isMultiDrag = this.selectedAccountIds.length > 1 && this.selectedAccountIds.includes(draggedAccount.id!);

  if (isMultiDrag) {
    const accountsToMove = this.accounts.filter(acc => this.selectedAccountIds.includes(acc.id!));
    const remainingAccounts = this.accounts.filter(acc => !this.selectedAccountIds.includes(acc.id!));
    
    // Simulamos el movimiento del ítem que el usuario agarró
    const simulated = [...this.accounts];
    moveItemInArray(simulated, event.previousIndex, event.currentIndex);
    
    // Contamos cuántas cuentas "NO seleccionadas" quedaron por encima de la posición de destino
    let unselectedBeforeTarget = 0;
    for (let i = 0; i < event.currentIndex; i++) {
        if (!this.selectedAccountIds.includes(simulated[i].id!)) {
            unselectedBeforeTarget++;
        }
    }

    // Insertamos el bloque completo justo después de esos elementos
    remainingAccounts.splice(unselectedBeforeTarget, 0, ...accountsToMove);
    this.accounts = remainingAccounts;
  } else {
    moveItemInArray(this.accounts, event.previousIndex, event.currentIndex);
  }

  // Reasignamos el orden de display
  const reorderedAccounts = this.accounts.map((acc, index) => {
    acc.displayOrder = index;
    return { id: acc.id!, displayOrder: index };
  });
  
  this.cashService.updateAccountsOrder(reorderedAccounts).subscribe();
}

  onExchangeRateChange(): void {
    this.cashService.updateUsdRate(this.usdExchangeRate, this.selectedMonth, this.selectedYear).subscribe();
    this.calculateAccountTotals();
    // Las celdas en dólares mantienen sus dólares y recalculan sus pesos. El backend
    // hace lo mismo al guardar la cotización, así que no hace falta reenviar cada fila.
    if (!this.isHistoricalView && this.items.some(item => this.hasUsdAmounts(item))) {
      this.items.forEach(item => this.syncUsdAmounts(item));
      this.calculateMonthlyTotals();
      this.calculateTableTotals();
    }
  }

  private hasUsdAmounts(item: CashFlowItem): boolean {
    return (Object.keys(CashComponent.USD_FIELDS) as CashAmountField[]).some(field => this.isUsdAmount(item, field));
  }

  async deleteComment(item: CashFlowItem): Promise<void> {
    const confirmed = await this.deleteConfirmation.confirm({
      title: '¿Borrar nota?',
      message: 'Se eliminará la nota del concepto',
      highlightedText: item.description || 'este concepto',
      messageSuffix: '.'
    });
    if (!confirmed) return;

    this.captureItem(item);
    item.comment = '';
    item.commentUpdatedAt = new Date();
    this.checkItemChange(item);
    this.closeComment(item); 
  }

  onAccountColorChange(account: FinancialAccount): void {
    if (!account.color || account.color.toLowerCase() === '#ffffff') {
      account.color = null as any; // Volver a la normalidad
    }

    this.cashService.updateAccountColor(account.id!, account.color).subscribe({
        error: () => Swal.fire('Error', 'No se pudo guardar el color de la cuenta', 'error')
    });
  }

  onItemCommentInput(item: CashFlowItem): void {
    item.commentUpdatedAt = new Date();
  }

  getFormattedUpdatedDate(date?: Date | string | null, fallbackItem?: any): string {
    const rawDate = date || (fallbackItem?.CommentUpdatedAt) || (fallbackItem?.comment_updated_at);
    if (!rawDate) return '';
    const d = new Date(rawDate);
    if (isNaN(d.getTime())) return '';
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    return `Modif: ${day}/${month}/${year} ${hours}:${minutes}`;
  }

  @ViewChild('saldosContainer') saldosContainer!: ElementRef;
  @ViewChild('planillaContainer') planillaContainer!: ElementRef; 
  selectedAccountIds: number[] = [];

  @HostListener('document:click', ['$event'])
  onClickOutside(event: Event) {
    const clickedElement = event.target as HTMLElement;
    if (this.cashDatePickerField && !clickedElement.closest('.cash-date-picker-container')) {
      this.cashDatePickerField = null;
    }
    if (this.itemDatePickerItem && !clickedElement.closest('.cash-item-date-picker')) {
      this.closeItemDatePicker();
    }

    if (this.showCashFilters) {
      const target = event.target as HTMLElement;
      const clickedInsidePopover = this.cashFiltersPopoverRef?.nativeElement?.contains(target);
      const clickedInsideButton = this.cashFiltersButtonRef?.nativeElement?.contains(target);
      if (!clickedInsidePopover && !clickedInsideButton) {
        this.closeCashFilters();
      }
    }

    if (this.activeCommentItem) {
      const target = event.target as HTMLElement;
      if (!target.closest('.note-popup-container') && !target.closest('.note-toggle-btn')) {
        this.closeComment(this.activeCommentItem);
      }
    }

    if (this.activeCommentAccount) {
      const target = event.target as HTMLElement;
      if (!target.closest('.note-popup-container') && !target.closest('.note-toggle-btn')) {
        this.closeAccountComment(this.activeCommentAccount);
      }
    }

    if (this.selectedAccountIds.length > 0 && this.saldosContainer) {
      const clickedInside = this.saldosContainer.nativeElement.contains(event.target);
      if (!clickedInside && !clickedElement.closest('.cash-account-note')) this.selectedAccountIds = [];
    }

    if (this.selectedItemIds.length > 0 && this.planillaContainer) {
      const clickedInside = this.planillaContainer.nativeElement.contains(event.target);
      if (!clickedInside && !clickedElement.closest('.cash-item-note')) this.selectedItemIds = [];
    }
  }

  toggleAccountSelection(account: FinancialAccount): void {
    if (!account.id) return;
    const index = this.selectedAccountIds.indexOf(account.id);
    if (index > -1) {
      this.selectedAccountIds.splice(index, 1);
    } else {
      this.selectedAccountIds.push(account.id);
    }
  }

  get selectedAccountsSumARS(): number {
    let sum = 0;
    this.accounts.forEach(acc => {
      if (acc.id && this.selectedAccountIds.includes(acc.id)) {
        const balance = Number(acc.balance) || 0;
        sum += acc.currency === 'USD' ? balance * (this.usdExchangeRate || 1) : balance;
      }
    });
    return sum;
  }

  get monthName(): string {
    const date = new Date(this.selectedYear, this.selectedMonth - 1, 1);
    return date.toLocaleString('es-ES', { month: 'long', year: 'numeric' });
  }

  calculateTotalIvaCompras() {
    this.totalIvaCompras = this.ivaCompras.reduce((sum, item) => {
      const val = item.amount ?? item.Amount ?? 0;
      return sum + (Number(val) || 0);
    }, 0);
  }

  openIvaComprasModal() {
    this.showIvaComprasModal = true;
    const today = new Date();
    let initialDate: Date;

    if (this.selectedYear === today.getFullYear() && this.selectedMonth === (today.getMonth() + 1)) {
      initialDate = today;
    } else {
      initialDate = new Date(this.selectedYear, this.selectedMonth - 1, 1);
    }

    const yyyy = initialDate.getFullYear();
    const mm = String(initialDate.getMonth() + 1).padStart(2, '0');
    const dd = String(initialDate.getDate()).padStart(2, '0');

    this.newIvaCompra = { date: `${yyyy}-${mm}-${dd}`, amount: null as any, comment: '' };
  }

  closeIvaComprasModal() {
    this.showIvaComprasModal = false;
  }

  saveIvaCompra() {
    if (!this.newIvaCompra.amount || this.newIvaCompra.amount <= 0) {
      Swal.fire('Atención', 'Ingresa un monto válido.', 'warning');
      return;
    }
    if (!this.newIvaCompra.date) {
      Swal.fire('Atención', 'La fecha es obligatoria.', 'warning');
      return;
    }

    const payload = {
      month: this.selectedMonth,
      year: this.selectedYear,
      date: this.newIvaCompra.date,
      amount: this.newIvaCompra.amount,
      comment: this.newIvaCompra.comment
    };

    this.cashService.addIvaCompra(payload).subscribe({
      next: (newId) => {
        const createdIvaCompra = { ...payload, id: newId };
        this.ivaCompras.unshift(createdIvaCompra);
        this.recordHistoryAction({
          type: 'IVA_CREATE',
          targetId: newId,
          newState: JSON.parse(JSON.stringify(createdIvaCompra)),
          anchorMonth: this.selectedMonth,
          anchorYear: this.selectedYear
        });
        this.calculateTotalIvaCompras();
        this.newIvaCompra.amount = null as any;
        this.newIvaCompra.comment = '';
        Swal.success('Compra de IVA agregada', 'La factura se registró correctamente y el total de IVA Compras se actualizó.');
      },
      error: (err) => {
        console.error('Error al agregar compra de IVA:', err);
        Swal.fire({
          title: 'No se pudo agregar la factura',
          text: err.error?.message || 'Revisá los datos e intentá nuevamente.',
          icon: 'error'
        });
      }
    });
  }

  async deleteIvaCompra(id: number, index: number): Promise<void> {
    const ivaCompra = this.ivaCompras[index];
    const amount = Number(ivaCompra?.amount) || 0;
    const amountLabel = amount.toLocaleString('es-AR', {
      style: 'currency',
      currency: 'ARS',
      maximumFractionDigits: 2
    });
    const detail = ivaCompra?.comment?.trim() || amountLabel;
    const oldState = ivaCompra ? JSON.parse(JSON.stringify(ivaCompra)) : null;
    const confirmed = await this.deleteConfirmation.confirm({
      title: '¿Eliminar factura de IVA?',
      message: 'Esta acción eliminará la compra de IVA',
      highlightedText: detail,
      messageSuffix: 'de forma permanente.'
    });

    if (!confirmed) return;

    this.cashService.deleteIvaCompra(id).subscribe({
      next: () => {
        this.ivaCompras.splice(index, 1);
        if (oldState) {
          this.recordHistoryAction({
            type: 'IVA_DELETE',
            targetId: id,
            oldState,
            anchorMonth: this.selectedMonth,
            anchorYear: this.selectedYear
          });
        }
        this.calculateTotalIvaCompras();
        Swal.success('Compra de IVA eliminada', 'La factura se eliminó correctamente y el total de IVA Compras se actualizó.');
      },
      error: (err) => {
        console.error('Error al eliminar compra de IVA:', err);
        Swal.fire({
          title: 'No se pudo eliminar la factura',
          text: err.error?.message || 'Intentá nuevamente en unos instantes.',
          icon: 'error'
        });
      }
    });
  }

// --- GRAB MULTIPLE ITEMS
  getSelectedItemsList(): CashFlowItem[] {
    return this.filteredItems.filter(item => this.selectedItemIds.includes(item.id!));
  }

  isAllItemsSelected(): boolean {
    if (!this.filteredItems || this.filteredItems.length === 0) return false;
    const validItems = this.filteredItems.filter(item => item.id);
    if (validItems.length === 0) return false;
    return validItems.every(item => this.selectedItemIds.includes(item.id!));
  }

  toggleSelectAllItems(): void {
    if (this.isHistoricalView) {
      this.showHistoricalReadOnlyNotice();
      return;
    }
    if (this.selectedItemIds.length > 0) {
      this.selectedItemIds = [];
    } else {
      this.selectedItemIds = this.filteredItems
        .filter(item => item.id)
        .map(item => item.id!);
    }
  }

  isAllAccountsSelected(): boolean {
    if (!this.accounts || this.accounts.length === 0) return false;
    const validAccounts = this.accounts.filter(acc => acc.id);
    if (validAccounts.length === 0) return false;
    return validAccounts.every(acc => this.selectedAccountIds.includes(acc.id!));
  }

  toggleSelectAllAccounts(): void {
    if (this.selectedAccountIds.length > 0) {
      this.selectedAccountIds = [];
    } else {
      this.selectedAccountIds = this.accounts
        .filter(acc => acc.id)
        .map(acc => acc.id!);
    }
  }

  // Evalúa si todos los elementos actualmente listados con monto en esa columna ya están seleccionados
isColumnAllSelected(field: string): boolean {
  const itemsWithValues = this.filteredItems.filter(
    item => item.id && item[field] !== null && item[field] !== undefined && item[field] !== 0 && item[field] !== ''
  );
  if (itemsWithValues.length === 0) return false;
  return itemsWithValues.every(item => this.selectedItemIds.includes(item.id));
}

// Selecciona o deselecciona en bloque solo los elementos visibles que tengan valor en la columna
toggleSelectAllColumn(field: string): void {
  if (this.isHistoricalView) {
    this.showHistoricalReadOnlyNotice();
    return;
  }
  const itemsWithValues = this.filteredItems.filter(
    item => item.id && item[field] !== null && item[field] !== undefined && item[field] !== 0 && item[field] !== ''
  );
  
  const allSelected = itemsWithValues.every(item => this.selectedItemIds.includes(item.id));

  if (allSelected) {
    // Si ya estaban todos marcados, removemos sus IDs del listado de selección global
    const idsToRemove = itemsWithValues.map(item => item.id);
    this.selectedItemIds = this.selectedItemIds.filter(id => !idsToRemove.includes(id));
  } else {
    // Si faltaba alguno, los agregamos asegurando no duplicar IDs existentes
    itemsWithValues.forEach(item => {
      if (!this.selectedItemIds.includes(item.id)) {
        this.selectedItemIds.push(item.id);
      }
    });
  }
}

// --- ADELANTOS (Pagos Parciales) ---

openAdvancesModal(item: CashFlowItem): void {
  if (this.isHistoricalView) {
    this.showHistoricalReadOnlyNotice();
    return;
  }
  if (!item.id || item.id === 0) {
    // Guardar primero el item si no tiene ID
    const payloadToSave: CashFlowItem = {
      ...item,
      depo: item.depo || 0,
      casa: item.casa || 0,
      retiros: item.retiros || 0,
      extras: item.extras || 0,
      iaia: item.iaia || 0
    };
    this.cashService.upsertItem(payloadToSave, this.selectedMonth, this.selectedYear).subscribe(id => {
      item.id = id;
      this.loadAdvancesAndOpenModal(item);
    });
  } else {
    this.loadAdvancesAndOpenModal(item);
  }
}

private loadAdvancesAndOpenModal(item: CashFlowItem): void {
  this.selectedItemForAdvances = item;
  this.cashService.getAdvances(item.id!).subscribe(data => {
    this.advances = data.map(adv => ({
      id: adv.id || adv.Id,
      itemId: adv.itemId || adv.ItemId,
      date: adv.date || adv.Date,
      amount: adv.amount || adv.Amount,
      comment: adv.comment || adv.Comment || ''
    }));
    this.calculateAdvancesTotal();
    this.showAdvancesModal = true;

    const today = new Date();
    let initialDate: Date;
    if (this.selectedYear === today.getFullYear() && this.selectedMonth === (today.getMonth() + 1)) {
      initialDate = today;
    } else {
      initialDate = new Date(this.selectedYear, this.selectedMonth - 1, 1);
    }
    const yyyy = initialDate.getFullYear();
    const mm = String(initialDate.getMonth() + 1).padStart(2, '0');
    const dd = String(initialDate.getDate()).padStart(2, '0');
    this.newAdvance = { date: `${yyyy}-${mm}-${dd}`, amount: null as any, comment: '' };
  });
}

closeAdvancesModal(): void {
  this.showAdvancesModal = false;
  this.selectedItemForAdvances = null;
  this.advances = [];
}

  isAdvancesComplete(item: CashFlowItem): boolean {
    if (!item || !item.hasAdvances) return false;
    const itemTotal = (Number(item.depo) || 0) + (Number(item.casa) || 0) + (Number(item.retiros) || 0) + (Number(item.iaia) || 0);
    const totalAdvances = Number(item.totalAdvances) || 0;
    if (itemTotal <= 0 && totalAdvances > 0) return true;
    return totalAdvances >= itemTotal - 0.01 && itemTotal > 0;
  }

  calculateAdvancesTotal(): void {
    this.advancesTotalAmount = this.advances.reduce((sum, adv) => {
      return sum + (Number(adv.amount) || 0);
    }, 0);
  }

  getAdvancesItemTotal(): number {
    if (!this.selectedItemForAdvances) return 0;
    return (Number(this.selectedItemForAdvances.depo) || 0) + 
           (Number(this.selectedItemForAdvances.casa) || 0) + 
           (Number(this.selectedItemForAdvances.retiros) || 0) + 
           (Number(this.selectedItemForAdvances.iaia) || 0);
  }

  getAdvancesRemaining(): number {
    return this.getAdvancesItemTotal() - this.advancesTotalAmount;
  }

  getAdvancesProgress(): number {
    const total = this.getAdvancesItemTotal();
    if (total <= 0) return 0;
    return Math.min((this.advancesTotalAmount / total) * 100, 100);
  }

  saveAdvance(): void {
    if (!this.newAdvance.amount || this.newAdvance.amount <= 0) {
      Swal.fire('Atención', 'Ingresa un monto válido.', 'warning');
      return;
    }
    if (!this.newAdvance.date) {
      Swal.fire('Atención', 'La fecha es obligatoria.', 'warning');
      return;
    }

    const payload = {
      itemId: this.selectedItemForAdvances!.id,
      date: this.newAdvance.date,
      amount: this.newAdvance.amount,
      comment: this.newAdvance.comment
    };

    this.cashService.addAdvance(this.selectedItemForAdvances!.id!, payload).subscribe({
      next: (newId) => {
        const advanceComment = this.newAdvance.comment?.trim();
        const createdAdvance = { ...payload, id: newId };
        this.advances.unshift(createdAdvance);
        this.recordHistoryAction({
          type: 'ADVANCE_CREATE',
          targetId: newId,
          newState: JSON.parse(JSON.stringify(createdAdvance)),
          anchorMonth: this.selectedMonth,
          anchorYear: this.selectedYear
        });
        this.calculateAdvancesTotal();

        // Actualizar el item en la tabla principal
        this.selectedItemForAdvances!.hasAdvances = true;
        this.selectedItemForAdvances!.totalAdvances = this.advancesTotalAmount;
        this.selectedItemForAdvances!.isPaid = this.isAdvancesComplete(this.selectedItemForAdvances!);
        this.calculateMonthlyTotals();
        this.calculateTableTotals();

        this.newAdvance.amount = null as any;
        this.newAdvance.comment = '';
        Swal.success('Adelanto registrado', advanceComment ? `El adelanto “${advanceComment}” se guardó correctamente.` : 'El pago parcial se guardó correctamente.');
      },
      error: (err) => {
        console.error('Error al registrar adelanto:', err);
        Swal.fire({
          title: 'No se pudo registrar el adelanto',
          text: err.error?.message || 'Revisá los datos e intentá nuevamente.',
          icon: 'error'
        });
      }
    });
  }

  async deleteAdvance(id: number, index: number): Promise<void> {
    const advance = this.advances[index];
    const amount = Number(advance?.amount) || 0;
    const amountLabel = amount.toLocaleString('es-AR', {
      style: 'currency',
      currency: 'ARS',
      maximumFractionDigits: 2
    });
    const detail = advance?.comment?.trim() || amountLabel;
    const oldState = advance ? JSON.parse(JSON.stringify(advance)) : null;
    const confirmed = await this.deleteConfirmation.confirm({
      title: '¿Eliminar pago parcial?',
      message: 'Esta acción eliminará el adelanto',
      highlightedText: detail,
      messageSuffix: 'de forma permanente.'
    });

    if (!confirmed) return;

    this.cashService.deleteAdvance(id).subscribe({
      next: () => {
        this.advances.splice(index, 1);
        if (oldState) {
          this.recordHistoryAction({
            type: 'ADVANCE_DELETE',
            targetId: id,
            oldState,
            anchorMonth: this.selectedMonth,
            anchorYear: this.selectedYear
          });
        }
        this.calculateAdvancesTotal();

        // Actualizar el item en la tabla principal
        this.selectedItemForAdvances!.totalAdvances = this.advancesTotalAmount;
        this.selectedItemForAdvances!.hasAdvances = this.advances.length > 0;
        this.selectedItemForAdvances!.isPaid = this.isAdvancesComplete(this.selectedItemForAdvances!);
        this.calculateMonthlyTotals();
        this.calculateTableTotals();
        Swal.success('Adelanto eliminado', 'El pago parcial se eliminó correctamente.');
      },
      error: (err) => {
        console.error('Error al eliminar adelanto:', err);
        Swal.fire({
          title: 'No se pudo eliminar el adelanto',
          text: err.error?.message || 'Intentá nuevamente en unos instantes.',
          icon: 'error'
        });
      }
    });
  }
}
