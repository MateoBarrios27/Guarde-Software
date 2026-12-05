import { roundRentToPaymentStep } from '../../shared/utils/payment-planning.util';
import { Component, ElementRef, OnDestroy, OnInit, HostListener, ViewChild } from '@angular/core';
import { CdkConnectedOverlay, CdkOverlayOrigin, ConnectedPosition, Overlay, OverlayModule } from '@angular/cdk/overlay';
import { PaymentService } from '../../core/services/payment-service/payment.service';
import { PaymentMethodService } from '../../core/services/paymentMethod-service/payment-method.service';
import { PendingRentalDTO } from '../../core/dtos/rental/PendingRentalDTO';
import { PaymentMethod } from '../../core/models/payment-method';
import { DetailedPaymentDTO } from '../../core/dtos/payment/DetailedPaymentDTO';
import { FormsModule } from '@angular/forms';
import { CommonModule } from '@angular/common';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { PaymentIncreaseModalComponent } from '../../shared/components/payment-increase-modal/payment-increase-modal.component';
import { NgxPaginationModule } from 'ngx-pagination';
import { ClientService } from '../../core/services/client-service/client.service';
import { Client } from '../../core/models/client';
import { CreatePaymentDTO } from '../../core/dtos/payment/CreatePaymentDTO';
import Swal from '../../shared/services/ui-alert.service';
import { CurrencyFormatDirective } from '../../shared/directives/currency-format.directive';
import { ActivatedRoute, NavigationCancel, NavigationEnd, NavigationError, NavigationStart, Router } from '@angular/router';
import { PdfGeneratorService } from '../../core/services/pdfGenerator-service/pdf-generator.service';
import { OfflineService } from '../../core/services/offline-service/offline.service';
import { IndexedDbService } from '../../core/services/offline-service/indexed-db.service';
import { SyncService } from '../../core/services/offline-service/sync.service';
import { v4 as uuidv4 } from 'uuid';
import { firstValueFrom, Subscription } from 'rxjs';
import { DeleteConfirmationService } from '../../shared/services/delete-confirmation.service';
import { PaymentCompletedNotice, PaymentPresenceService, PaymentPresenceUser } from '../../core/services/payment-presence/payment-presence.service';
import { DataRefreshService } from '../../core/services/data-refresh-service/data-refresh.service';
import { CommunicationService, ReceiptDeliveryResult } from '../../core/services/communication-service/communication.service';
import { projectLatePaymentSurcharge } from '../../core/utils/late-payment-surcharge';
import { advanceCreditToApply, buildReceiptLines, buildRentPreviewConcept, countIssuedMonths, resolveCoverageStart, PaymentConceptLine } from '../../shared/utils/payment-concept.util';
import { MonthlyInterestService } from '../../core/services/monthlyInterest-service/monthly-interest.service';
import { MonthlyInterestRule } from '../../core/utils/interest-rule';
import { AuthService } from '../../core/services/auth-service/auth.service';

export interface DetailedPaymentView extends DetailedPaymentDTO {
  groupPos?: 'start' | 'middle' | 'end' | 'none';
  isGrouped?: boolean;
  _clientNameLower?: string;
  _paymentIdentifierSearch?: string;
  _paymentMethodNameLower?: string;
  _paymentDayKey?: string;
  _paymentMonthKey?: string;
  _paymentMonthIndex?: number;
  _paymentTimestamp?: number;
  _paymentIdentifierNumber?: number;
  _sortId?: number;
}

interface PaymentMonthBreakdown {
  year: number;
  month: number;
  label: string;
  amount: number;
}

interface ReceiptPaymentInfo {
  clientId: number;
  clientName: string;
  paymentIdentifier: string;
  amount: number;
  paymentDate: Date;
}

interface ReceiptDestinationOption {
  value: string;
  selected: boolean;
  temporary: boolean;
}

interface ReceiptDeliveryConfig {
  emails: string[];
}

@Component({
  selector: 'app-finances',
  imports: [FormsModule, CommonModule, IconComponent, PaymentIncreaseModalComponent, NgxPaginationModule, CurrencyFormatDirective, OverlayModule],
  templateUrl: './finances.component.html',
  styleUrl: './finances.component.css',
  host: {
    class: 'block w-full min-w-0'
  }
})
export class FinancesComponent implements OnInit, OnDestroy {

  constructor(
    private paymentService: PaymentService,
    private paymentMethodService: PaymentMethodService,
    private clientService: ClientService,
    private route: ActivatedRoute,
    private router: Router,
    private pdfGeneratorService: PdfGeneratorService,
    public offlineService: OfflineService,
    private idb: IndexedDbService,
    private syncService: SyncService,
    private paymentPresenceService: PaymentPresenceService,
    private deleteConfirmation: DeleteConfirmationService,
    private dataRefresh: DataRefreshService,
    private communicationService: CommunicationService,
    public authService: AuthService,
    overlay: Overlay,
    private monthlyInterestService: MonthlyInterestService,
  ){
    this.clientStatsScrollStrategy = overlay.scrollStrategies.close();
    this.monthPickerScrollStrategy = overlay.scrollStrategies.reposition();
    this.paymentPresenceSubscriptions.add(this.router.events.subscribe(event => {
      if (event instanceof NavigationStart) {
        this.clientStatsNavigationPending = true;
        this.closeClientStats();
      } else if (event instanceof NavigationEnd || event instanceof NavigationCancel || event instanceof NavigationError) {
        this.clientStatsNavigationPending = false;
      }
    }));
  }

  clientStatsOrigin: CdkOverlayOrigin | null = null;
  clientStatsPayment: DetailedPaymentView | null = null;
  clientStatsOpen = false;
  @ViewChild('clientStatsOverlay') private clientStatsOverlay?: CdkConnectedOverlay;
  private clientStatsNavigationPending = false;
  readonly clientStatsScrollStrategy;
  readonly clientStatsPositions: ConnectedPosition[] = [
    { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 0 },
    { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetY: 0 },
    { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 0 },
    { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: 0 },
  ];
  private clientStatsOpenTimer?: ReturnType<typeof setTimeout>;
  private clientStatsCloseTimer?: ReturnType<typeof setTimeout>;

  get clientStats(): Client | undefined {
    return this.clientStatsPayment ? this.findPaymentClient(this.clientStatsPayment) : undefined;
  }

  isClientNextPaymentFuture(client: Client | undefined): boolean {
    if (!client?.nextPaymentDay) return false;
    const nextPayment = new Date(client.nextPaymentDay);
    if (Number.isNaN(nextPayment.getTime())) return false;
    const current = new Date();
    return (nextPayment.getFullYear() * 12 + nextPayment.getMonth())
      > (current.getFullYear() * 12 + current.getMonth());
  }

  clientInitials(name: string): string {
    return (name || '').trim().split(/\s+/).slice(0, 2).map(part => part.charAt(0)).join('').toUpperCase();
  }

  showClientStats(payment: DetailedPaymentView, origin: CdkOverlayOrigin): void {
    if (!this.canShowClientStats(origin)) return;
    this.keepClientStatsOpen();
    clearTimeout(this.clientStatsOpenTimer);
    if (this.clientStatsPayment === payment && this.clientStatsOpen) return;
    this.clientStatsOpen = false;
    this.clientStatsOpenTimer = setTimeout(() => {
      if (!this.canShowClientStats(origin)) return;
      this.clientStatsPayment = payment;
      this.clientStatsOrigin = origin;
      this.clientStatsOpen = true;
    }, 250);
  }

  keepClientStatsOpen(): void {
    clearTimeout(this.clientStatsCloseTimer);
  }

  scheduleClientStatsClose(): void {
    clearTimeout(this.clientStatsOpenTimer);
    this.keepClientStatsOpen();
    this.clientStatsCloseTimer = setTimeout(() => this.closeClientStats(), 180);
  }

  closeClientStats(): void {
    clearTimeout(this.clientStatsOpenTimer);
    clearTimeout(this.clientStatsCloseTimer);
    this.clientStatsOpen = false;
    this.clientStatsPayment = null;
    // Cached routes stop rendering before Angular necessarily applies the binding.
    // The CDK pane lives under body, so detach it synchronously as well.
    this.clientStatsOverlay?.overlayRef?.detach();
  }

  private canShowClientStats(origin: CdkOverlayOrigin): boolean {
    return !this.clientStatsNavigationPending
      && this.router.url.split(/[?#]/)[0] === '/finances'
      && origin.elementRef.nativeElement.isConnected;
  }

  private findPaymentClient(payment: DetailedPaymentView): Client | undefined {
    if (payment.clientId) return this.clientsById.get(Number(payment.clientId));
    const name = (payment.clientName || '').trim().toLowerCase();
    const matches = this.clients.filter(client => client.fullName.trim().toLowerCase() === name
      && (!payment.paymentIdentifier || String(client.paymentIdentifier ?? '') === String(payment.paymentIdentifier)));
    return matches.length === 1 ? matches[0] : undefined;
  }

  clients: Client[] = [];
  private clientsById = new Map<number, Client>();
  private paymentMethodsById = new Map<number, PaymentMethod>();
  private filteredClientsCache: Client[] = [];
  private filteredClientsCacheTerm = '';
  private filteredClientsCacheSource: Client[] | null = null;
  showClientModal = false;
  selectedClientId: number | 0 = 0;
  selectedClientName: string = '';
  selectedClientIdentifier: number | 0 = 0;
  selectedClientBalance: number | 0 = 0;
  selectedClientPreviousBalance: number | 0 = 0;
  selectedClientRentAmount: number | 0 = 0;
  selectedClientDepartureStatus: string | null = null;
  selectedPreferredPaymentId: number = 1;
  

  pendingRentals: PendingRentalDTO[] = [];
  payments: DetailedPaymentView[] = [];
  paymentMethods: PaymentMethod[] = [];

  filteredPayments: DetailedPaymentView[] = [];
  totals = {
    count: 0,
    amount: 0,
    amountWithPaymentIdentifiers: 0
  };
  searchPayment: string = '';
  sortField: string = 'paymentDate';
  sortDirection: 'asc' | 'desc' = 'desc';

  page: number = 1;
  itemsPerPage: number = 100;

  manualDateEnabled = false;
  dateString: string = '';
  searchClient: string = '';
  amountOriginal = 0;
  selectedClientIncreaseAnchorDate: string | null = null;
  
  // Banderas de lógica
  hasIncreaseInPeriod: boolean = false;
  public isIncreaseNextMonth: boolean = false;

  // Bandera para saber en toda la clase si el cliente ya pagó su mes
  public isCurrentMonthPaidFlag: boolean = false;
  
  // Índice para saber en qué etapa del modal múltiple estamos
  public currentIncreaseStep: number = 0;

  // --- VARIABLES PARA EL MODAL DE AUMENTO ---
  public showIncreaseOverlay: boolean = false;
  public increaseResolved: boolean = false;
  public projectedNewRent: number = 0;
  public projectedNextIncreaseDate: Date | null = null;
  public increasePromptReason: string = '';
  public increasePercentage: number = 0;
  public currentIncreaseFlow: 'advance' | 'normal' | 'none' = 'none';
  public isPreviousBalanceSelected: boolean = false;
  public selectedPendingSurcharge: number = 0;
  public selectedInterestAmount: number = 0;
  public selectedSurchargeAction: string = 'next_payment';
  public applyScenarioCInterest: boolean = true;
  public selectedClientLastMonth: string = '';
  public selectedClientLastRentPending: boolean | undefined;
  public selectedClientFirstOpenRentMonth: string = '';
  /** Saldo a favor descontado del monto sugerido de un adelanto. */
  public advanceCreditApplied = 0;
  public paymentMonthBreakdown: PaymentMonthBreakdown[] = [];
  public selectedClientNextPaymentDay: Date | string | null = null;
  public selectedClientNextIncreaseDay: Date | string | null = null;
  public selectedPlannedPaymentAmount = 0;
  public hasSelectedPlannedPayment = false;
  public customScenarioCInterest: number | null = null;
  public surchargeAmountWasOverridden = false;
  private paymentAmountManuallyEdited = false;
  otherPaymentViewers: PaymentPresenceUser[] = [];
  paymentCollision: PaymentCompletedNotice | null = null;
  isSubmittingPayment = false;
  private activePresenceClientId = 0;
  private readonly paymentPresenceSubscriptions = new Subscription();

  returnToUrl: string | null = null;

  autoOpenClientId: number | null = null;
  private clientsLoaded = false;

  // --- VARIABLES PARA EL MODAL DE RECIBO ---
  showReceiptModal = false;
  receiptPaymentInfo: ReceiptPaymentInfo | null = null;
  receiptConcepts: { description: string, amount: number }[] = [];
  receiptDateStr: string = '';
  receiptTotalAmountCustom: number = 0;
  showReceiptDeliveryModal = false;
  receiptDeliveryLoading = false;
  receiptDeliveryError = '';
  receiptEmailOptions: ReceiptDestinationOption[] = [];
  temporaryReceiptEmail = '';
  receiptDeliveryConfig: ReceiptDeliveryConfig = { emails: [] };
  isSendingReceipt = false;
  pendingReturnUrl: string | null = null;
  pendingReturnClientId: number | null = null;

  private totalRecaudado = 0;
  private pagosMesActual = 0;
  private pagosPorMetodo = new Map<string, number>();
  private clientesDistintos = 0;

  paymentDto: CreatePaymentDTO = {
      clientId: 0,
      movementType: 'CREDITO',
      concept: 'Pago de alquiler',
      amount: 0,
      paymentMethodId: 1,
      date: new Date(),
      isAdvancePayment: false,
      advanceMonths: 0
    };

    // --- VARIABLES DE COLA DE AUMENTOS ---
  increaseQueue: any[] = [];
  confirmedIncreases: any[] = [];
  currentPendingIncrease: any = null;
  selectedClientFrequency: number = 4; // Frecuencia de aumento del cliente (ej: 4 meses)
  originalBaseRentCopy: number = 0; // Para no perder el precio original en la UI

  public returnSearchTerm: string = '';

  private navigateToReturn(url: string): void {
    const queryParams: any = {};
    if (this.returnSearchTerm) {
      queryParams.searchTerm = this.returnSearchTerm;
    }

    // Clientes se conserva en memoria mediante RouteReuseStrategy. Un valor
    // cambiante obliga a emitir queryParams y dispara su recarga completa.
    if (url === 'clients') {
      queryParams.refreshClients = Date.now();
    }

    this.router.navigate(['/' + url], { queryParams });
  }

  ngOnInit(): void {
    this.monthlyInterestService.refresh();
    let previousConnection = this.offlineService.isOnline;
    this.paymentPresenceSubscriptions.add(this.offlineService.isOnline$.subscribe(online => {
      if (online === previousConnection) return;
      previousConnection = online;
      this.loadPaymentMethods(); this.loadClients();
      this.monthlyInterestService.refresh();
      if (online) this.loadPayments();
    }));
    this.paymentPresenceSubscriptions.add(
      this.paymentPresenceService.onPresenceChanged$.subscribe(event => this.handlePaymentPresenceChanged(event.clientId, event.viewers))
    );
    this.paymentPresenceSubscriptions.add(
      this.paymentPresenceService.onPaymentCompleted$.subscribe(event => this.handleExternalPayment(event))
    );
    this.paymentPresenceSubscriptions.add(
      this.paymentPresenceService.onPaymentRegistered$.subscribe(event => this.handlePaymentRegistered(event))
    );
    this.paymentPresenceSubscriptions.add(
      this.dataRefresh.watch(['clients', 'finances', 'catalog'], 'finances').subscribe(event => {
        if (event.domains.includes('catalog')) {
          this.loadPaymentMethods();
          this.monthlyInterestService.refresh();
        }
        if (event.domains.includes('finances')) {
          this.loadPayments();
        }
        if (event.domains.includes('clients') || event.domains.includes('finances')) {
          this.loadClients();
        }
      }),
    );
    if (!this.authService.isObserver()) {
      void this.paymentPresenceService.startConnection().catch(() => undefined);
    }
    this.route.queryParams.subscribe(params => {
      if (params['autoOpenPayment'] && !this.authService.isObserver()) {
        this.autoOpenClientId = Number(params['autoOpenPayment']);
        // Finanzas puede quedar reutilizada al volver desde Clientes. En ese
        // caso forzamos una lectura fresca antes de abrir el selector para no
        // usar el cliente que quedÃ³ en memoria.
        if (this.clientsLoaded) {
          this.loadClients();
        } else {
          this.openAutoPaymentClientIfReady();
        }
      } else {
        this.autoOpenClientId = null;
      }
      if (params['returnTo']) {
        this.returnToUrl = params['returnTo'];
      }
      if (params['searchTerm']) {
        this.returnSearchTerm = params['searchTerm'];
      }
    });

    this.loadPayments();
    this.loadPaymentMethods();
    this.loadClients();
  }

  ngOnDestroy(): void {
    this.closeClientStats();
    if (this.activePresenceClientId) {
      void this.paymentPresenceService.leaveClientRoom(this.activePresenceClientId);
    }
    this.paymentPresenceSubscriptions.unsubscribe();
  }

  private preparePaymentViews(data: DetailedPaymentDTO[]): DetailedPaymentView[] {
    return data.map(payment => {
      const date = payment.paymentDate ? new Date(payment.paymentDate) : null;
      const timestamp = date ? date.getTime() : NaN;
      const hasValidDate = date !== null && !Number.isNaN(timestamp);
      const dayKey = hasValidDate
        ? `${date!.getFullYear()}-${String(date!.getMonth() + 1).padStart(2, '0')}-${String(date!.getDate()).padStart(2, '0')}`
        : '';
      const monthKey = hasValidDate
        ? `${date!.getFullYear()}-${String(date!.getMonth() + 1).padStart(2, '0')}`
        : '';
      const paymentIdentifierSearch = (payment.paymentIdentifier?.toString() || '').toLowerCase().replace(',', '.');

      return {
        ...payment,
        _clientNameLower: payment.clientName?.toLowerCase() || '',
        _paymentIdentifierSearch: paymentIdentifierSearch,
        _paymentMethodNameLower: payment.paymentMethodName?.toLowerCase() || '',
        _paymentDayKey: dayKey,
        _paymentMonthKey: monthKey,
        _paymentMonthIndex: hasValidDate ? date!.getMonth() : undefined,
        _paymentTimestamp: timestamp,
        _paymentIdentifierNumber: Number(paymentIdentifierSearch) || 0,
        _sortId: Number(payment.movementId || payment.paymentId || 0)
      };
    });
  }

  private sortPaymentsDesc(payments: DetailedPaymentView[]): DetailedPaymentView[] {
    return payments.sort((a, b) => {
      const dayA = a._paymentDayKey || '';
      const dayB = b._paymentDayKey || '';

      if (dayB !== dayA) {
        return dayB.localeCompare(dayA);
      }

      const idA = a._sortId || 0;
      const idB = b._sortId || 0;
      return idB - idA;
    });
  }

  loadPayments(): void {
    if (!this.offlineService.isOnline) { this.payments = []; this.calculatePaymentStats(); this.filterPayments(); return; }
    this.paymentService.getDetailedPayment().subscribe({
      next: (data) => {
        this.payments = this.sortPaymentsDesc(this.preparePaymentViews(data));
        this.calculatePaymentStats();
        this.filterPayments();
      },
      error: (err) => console.error('Error al cargar payments:', err)
    });
  }

  loadPaymentMethods(): void {
    if (!this.offlineService.isOnline) {
      // Load from IndexedDB cache when offline
      this.idb.getCachedPaymentMethods().then(cached => {
          this.paymentMethods = cached.map(pm => ({
            id: pm.id,
            name: pm.name,
            commission: pm.commission
          } as PaymentMethod));
          this.paymentMethodsById = new Map(this.paymentMethods.map(method => [method.id, method]));
      }).catch(() => Swal.fire({ icon: 'error', title: 'No se pudieron cargar los medios locales', text: 'Revisá el almacenamiento del navegador.' }));
      return;
    }
    this.paymentMethodService.getPaymentMethods().subscribe({
      next: (data) => {
        this.paymentMethods = data;
        this.paymentMethodsById = new Map(data.map(method => [method.id, method]));
      },
      error: (err) => console.error('error al cargar los metodos de pago',err)
    });
  }

  loadClients(): void {
    if (!this.offlineService.isOnline) {
      // Load from IndexedDB cache when offline
      this.idb.getCachedClients().then(async cached => {
          await this.monthlyInterestService.loadCachedRules();
          this.clients = cached.map(c => ({
            id: c.id,
            fullName: c.fullName,
            paymentIdentifier: c.paymentIdentifier ?? 0,
            balance: c.balance,
            currentRent: c.currentRent,
            previousBalance: c.previousBalance,
            pendingSurcharge: c.pendingSurcharge,
            interestAmount: c.interestAmount,
            lastGeneratedMonthYear: c.lastGeneratedMonthYear,
            lastRentPending: c.lastRentPending,
            color: c.color,
            active: c.active,
            departureStatus: c.departureStatus ?? null,
            preferredPaymentMethodId: c.preferredPaymentMethodId ?? 0,
            preferredPaymentMethod: c.preferredPaymentMethodId ?? 0,
            // Enriched offline fields — keep dates as ISO strings for compatibility
            nextPaymentDay: c.nextPaymentDay ?? undefined,
            increaseAnchorDate: c.increaseAnchorDate ?? undefined,  // string ISO, NOT Date object
            increaseFrequencyMonths: c.increaseFrequencyMonths ?? 1,
            plannedPaymentAmount: c.plannedPaymentAmount ?? 0,
            hasPlannedPayment: c.hasPlannedPayment ?? false,
            // Required but not critical offline
            registrationDate: new Date(),
            notes: '',
            dni: c.dni ?? '',
            cuit: c.cuit ?? '',
            ivaCondition: c.ivaCondition ?? ''
          } as Client));
          this.clientsById = new Map(this.clients.map(client => [client.id, client]));
          this.invalidateFilteredClientsCache();
          this.clientsLoaded = true;

          this.openAutoPaymentClientIfReady();
      }).catch(() => Swal.fire({ icon: 'error', title: 'No se pudieron cargar los clientes locales', text: 'Importá un respaldo válido y revisá el almacenamiento del navegador.' }));
      return;
    }
    this.clientService.getClients().subscribe({
      next: (data) => {
        this.clients = data;
        this.clientsById = new Map(data.map(client => [client.id, client]));
        this.invalidateFilteredClientsCache();
        this.clientsLoaded = true;
        this.openAutoPaymentClientIfReady();
        
        // MAGIA: Si tenemos una orden de auto-apertura pendiente
        if (this.autoOpenClientId) {
          const clientToPay = this.clients.find(c => c.id === this.autoOpenClientId);
          
          if (clientToPay) {
            // 1. Abrimos el modal
            this.OpenPaymentModal();
            // 2. Llenamos el buscador visualmente (opcional pero queda bien)
            this.searchClient = clientToPay.fullName;
            // 3. Ejecutamos tu función exacta que carga toda la deuda y comisiones
            this.selectClient(clientToPay);
          }

          // Limpiamos la URL para que si el usuario aprieta F5, no se vuelva a abrir solo
          this.router.navigate([], { queryParams: { autoOpenPayment: null }, queryParamsHandling: 'merge' });
          this.autoOpenClientId = null;
        }
      },
      error: (err) => console.log('error cargando clientes: ',err)
    });
  }

  /**
   * Abre el selector de cliente cuando la navegaciÃ³n viene desde la tabla de
   * clientes. Finanzas se conserva mediante RouteReuseStrategy, por lo que
   * este flujo tambiÃ©n debe ejecutarse cuando cambia la query string y no solo
   * durante ngOnInit.
   */
  private openAutoPaymentClientIfReady(): void {
    if (this.authService.isObserver()) {
      this.autoOpenClientId = null;
      return;
    }

    const clientId = Number(this.autoOpenClientId ?? 0);
    if (!clientId || this.clients.length === 0) return;

    const clientToPay = this.clients.find(client => Number(client.id) === clientId);
    if (!clientToPay) return;

    this.OpenPaymentModal();
    this.searchClient = clientToPay.fullName;
    this.selectClient(clientToPay);

    this.router.navigate([], {
      queryParams: { autoOpenPayment: null },
      queryParamsHandling: 'merge'
    });
    this.autoOpenClientId = null;
  }

  getNamePaymentMethodById(id: number | string | null | undefined): string {
    if (id === null || id === undefined) return 'Desconocido';
    const numericId = Number(id);
    if (Number.isNaN(numericId)) return 'Desconocido';
    const method = this.paymentMethodsById.get(numericId);
    return method ? method.name : 'Desconocido';
  }

  getClientNameById(id: number): string {
    const client = this.clientsById.get(id);
    return client ? client.fullName: ' ';
  }

  getClientIdentifierById(id: number): string {
    const client = this.clientsById.get(id);
    return client && client.paymentIdentifier !== null && client.paymentIdentifier !== undefined 
      ? String(client.paymentIdentifier) 
      : '';
  }

  selectedMethodFilter: string = '';
  // Por defecto se muestran los pagos del mes en curso (misma clave local que _paymentMonthKey).
  selectedMonth: string = this.getCurrentMonthKey();
  selectedDay: string = '';
  dateFilterType: string = 'month';

  private getCurrentMonthKey(): string {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  }

  clearSearch(): void {
    this.searchPayment = '';
    this.filterPayments();
  }

  resetFilters(): void {
    this.searchPayment = '';
    this.selectedMethodFilter = '';
    this.selectedMonth = this.getCurrentMonthKey();
    this.selectedDay = '';
    this.dateFilterType = 'month';
    this.monthPickerOpen = false;
    this.syncRailYear();
    this.filterPayments();
  }

  /**
   * Botones Mes / Día / Todo del bloque azul (reemplazan al select «Tipo de filtro de fecha»). Al pasar a Mes se usa
   * el mes del día que se estaba viendo, o el mes en curso; al pasar a Día, el día ya elegido o hoy. Así nunca queda
   * un mes o día vacío, que equivale a no filtrar.
   */
  setDateMode(mode: 'month' | 'day' | 'none'): void {
    const day = this.dateFilterType === 'day' ? this.parseDayKey(this.selectedDay) : null;
    const keepMonth = this.dateFilterType === 'month' && this.parseMonthKey(this.selectedMonth);
    const keepDay = this.dateFilterType === 'day' && day;

    this.dateFilterType = mode;
    if (mode === 'month') {
      this.selectedMonth = keepMonth ? this.selectedMonth
        : day ? this.toMonthKey(new Date(day.year, day.month - 1, 1)) : this.getCurrentMonthKey();
      this.selectedDay = '';
    } else if (mode === 'day') {
      this.selectedDay = keepDay ? this.selectedDay : this.toDayKey(new Date());
      this.selectedMonth = '';
    } else {
      this.selectedMonth = '';
      this.selectedDay = '';
    }
    this.monthPickerOpen = false;
    this.onDateInputChange();
  }

  // === Encabezado de período: el mes (o día) que se muestra arriba de la tabla ===
  // Sólo presentación y atajos sobre el mismo estado de filtro (dateFilterType, selectedMonth,
  // selectedDay); el criterio de filtrado de filterPayments() no cambia.
  readonly monthNames = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  readonly monthShortNames = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
  private readonly weekdayNames = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
  /** Año que recorre el selector de meses; sigue al mes elegido pero se puede navegar sin filtrar. */
  railYear: number = new Date().getFullYear();

  private parseMonthKey(key: string): { year: number; month: number } | null {
    const match = /^(\d{4})-(\d{2})$/.exec(key || '');
    if (!match) return null;
    const month = Number(match[2]);
    return month >= 1 && month <= 12 ? { year: Number(match[1]), month } : null;
  }

  private parseDayKey(key: string): { year: number; month: number; day: number } | null {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || '');
    if (!match) return null;
    const month = Number(match[2]);
    const day = Number(match[3]);
    return month >= 1 && month <= 12 && day >= 1 && day <= 31
      ? { year: Number(match[1]), month, day }
      : null;
  }

  private toMonthKey(date: Date): string {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
  }

  private toDayKey(date: Date): string {
    return `${this.toMonthKey(date)}-${String(date.getDate()).padStart(2, '0')}`;
  }

  /** Qué período está filtrando la tabla. Un mes o día vacío equivale a no filtrar por fecha. */
  get dateScope(): 'month' | 'day' | 'all' {
    if (this.dateFilterType === 'month' && this.parseMonthKey(this.selectedMonth)) return 'month';
    if (this.dateFilterType === 'day' && this.parseDayKey(this.selectedDay)) return 'day';
    return 'all';
  }

  get dateBanner(): { eyebrow: string; title: string; subtitle: string; badge: string | null; returnLabel: string | null } {
    const month = this.dateScope === 'month' ? this.parseMonthKey(this.selectedMonth) : null;
    if (month) {
      const isCurrent = this.selectedMonth === this.getCurrentMonthKey();
      return {
        eyebrow: 'Pagos de',
        title: this.monthNames[month.month - 1],
        subtitle: String(month.year),
        badge: isCurrent ? 'Mes en curso' : null,
        returnLabel: isCurrent ? null : 'Volver al mes actual'
      };
    }
    const day = this.dateScope === 'day' ? this.parseDayKey(this.selectedDay) : null;
    if (day) {
      const isToday = this.selectedDay === this.toDayKey(new Date());
      const weekday = this.weekdayNames[new Date(day.year, day.month - 1, day.day).getDay()];
      return {
        eyebrow: 'Pagos del día',
        title: weekday,
        subtitle: `${day.day} de ${this.monthNames[day.month - 1].toLowerCase()} de ${day.year}`,
        badge: isToday ? 'Hoy' : null,
        returnLabel: isToday ? null : 'Volver a hoy'
      };
    }
    return { eyebrow: 'Pagos', title: 'Todos', subtitle: 'Sin filtro de fecha', badge: null, returnLabel: null };
  }

  /** Flechas del bloque azul: avanzan o retroceden un mes (o un día) según el filtro activo. */
  shiftDateScope(delta: number): void {
    const month = this.dateScope === 'month' ? this.parseMonthKey(this.selectedMonth) : null;
    const day = this.dateScope === 'day' ? this.parseDayKey(this.selectedDay) : null;
    if (month) {
      this.selectedMonth = this.toMonthKey(new Date(month.year, month.month - 1 + delta, 1));
    } else if (day) {
      this.selectedDay = this.toDayKey(new Date(day.year, day.month - 1, day.day + delta));
    } else {
      return;
    }
    this.onDateInputChange();
  }

  goToCurrentPeriod(): void {
    if (this.dateScope === 'month') {
      this.selectedMonth = this.getCurrentMonthKey();
    } else if (this.dateScope === 'day') {
      this.selectedDay = this.toDayKey(new Date());
    } else {
      return;
    }
    this.onDateInputChange();
  }

  selectRailMonth(monthIndex: number): void {
    this.dateFilterType = 'month';
    this.selectedDay = '';
    this.selectedMonth = `${this.railYear}-${String(monthIndex + 1).padStart(2, '0')}`;
    this.closeMonthPicker(true);
    this.onDateInputChange();
  }

  // === Panel desplegable de meses (se abre desde el título del bloque azul) ===
  monthPickerOpen = false;
  readonly monthPickerScrollStrategy;
  readonly monthPickerPositions: ConnectedPosition[] = [
    { originX: 'center', originY: 'bottom', overlayX: 'center', overlayY: 'top', offsetY: 8 },
    { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 8 },
    { originX: 'center', originY: 'top', overlayX: 'center', overlayY: 'bottom', offsetY: -8 },
  ];
  @ViewChild('monthPickerTitle') private monthPickerTitle?: ElementRef<HTMLButtonElement>;

  /** Título del bloque azul en Mes o Todo: abre o cierra el panel de meses (en Día lo cubre el campo de fecha). */
  toggleMonthPicker(): void {
    if (this.monthPickerOpen) {
      this.closeMonthPicker();
      return;
    }
    this.syncRailYear();
    this.monthPickerOpen = true;
  }

  closeMonthPicker(restoreFocus = false): void {
    if (!this.monthPickerOpen) return;
    this.monthPickerOpen = false;
    if (restoreFocus) setTimeout(() => this.monthPickerTitle?.nativeElement.focus());
  }

  /** Un clic afuera cierra el panel, salvo en el propio título: ese clic ya lo abre o lo cierra. */
  onMonthPickerOutsideClick(event: MouseEvent, origin: HTMLElement): void {
    if (event.target instanceof Node && origin.contains(event.target)) return;
    this.closeMonthPicker();
  }

  /** Al abrir, el foco va al mes elegido (o al mes en curso, o al primero) para seguir con el teclado. */
  focusMonthPanel(): void {
    setTimeout(() => {
      const panel = document.querySelector<HTMLElement>('.finance-month-panel');
      if (!panel) return;
      const target = panel.querySelector<HTMLElement>('.finance-month-panel-month-active')
        ?? panel.querySelector<HTMLElement>('.finance-month-panel-month-current')
        ?? panel.querySelector<HTMLElement>('.finance-month-panel-month');
      target?.focus();
    });
  }

  /**
   * En Día, el título lo cubre un campo de fecha transparente: el toque abre el selector del sistema (la rueda en
   * iPhone). En escritorio un clic en el campo sólo enfocaría una parte de la fecha, así que se abre el selector.
   */
  openDayPicker(event: Event): void {
    const input = event.target as HTMLInputElement & { showPicker?: () => void };
    try {
      input.showPicker?.();
    } catch {
      // Sin soporte o ya abierto: queda el comportamiento nativo del campo.
    }
  }

  shiftRailYear(delta: number): void {
    this.railYear += delta;
  }

  isRailMonthActive(monthIndex: number): boolean {
    const month = this.dateScope === 'month' ? this.parseMonthKey(this.selectedMonth) : null;
    return !!month && month.year === this.railYear && month.month === monthIndex + 1;
  }

  isRailMonthCurrent(monthIndex: number): boolean {
    const now = new Date();
    return now.getFullYear() === this.railYear && now.getMonth() === monthIndex;
  }

  /** Cambio de mes/día desde los inputs nativos, las flechas o el selector de meses. */
  onDateInputChange(): void {
    this.syncRailYear();
    this.page = 1;
    this.filterPayments();
  }

  private syncRailYear(): void {
    const month = this.dateFilterType === 'month' ? this.parseMonthKey(this.selectedMonth) : null;
    const day = this.dateFilterType === 'day' ? this.parseDayKey(this.selectedDay) : null;
    if (month) this.railYear = month.year;
    else if (day) this.railYear = day.year;
  }

  // === Métodos de pago: color sólido e ícono por método (filtro y columna Método) ===
  // El color agrupa visualmente el método; no indica estado ni importancia. Los métodos que no
  // se reconocen por nombre usan el tono neutro.
  private readonly paymentMethodToneCache = new Map<string, { cls: string; icon: string }>();

  getPaymentMethodTone(name: string | null | undefined): { cls: string; icon: string } {
    const key = name || '';
    const cached = this.paymentMethodToneCache.get(key);
    if (cached) return cached;
    const normalized = key.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    let tone = { cls: 'finance-method-other', icon: 'wallet' };
    if (normalized.includes('efectivo')) tone = { cls: 'finance-method-cash', icon: 'banknote' };
    // «Banco» es el nombre de la transferencia en producción: misma estética que «Transferencia».
    else if (normalized.includes('transfer') || /\bbanc(?:o|aria|ario)\b/.test(normalized)) tone = { cls: 'finance-method-transfer', icon: 'bank' };
    else if (/mercado\s*pago|^mp$/.test(normalized)) tone = { cls: 'finance-method-mp', icon: 'mercado-pago' };
    else if (normalized.includes('ajuste') || normalized.includes('manual')) tone = { cls: 'finance-method-manual', icon: 'sliders' };
    this.paymentMethodToneCache.set(key, tone);
    return tone;
  }

  selectMethodFilter(name: string): void {
    this.selectedMethodFilter = this.selectedMethodFilter === name ? '' : name;
    this.page = 1;
    this.filterPayments();
  }

  formatIdentifier(value: number | string | null | undefined): string {
    if (value === null || value === undefined) return '';
    const strVal = String(value).trim().replace(',', '.');
    if (strVal === '') return '';
    const num = Number(strVal);
    if (isNaN(num)) return String(value);
    return num.toFixed(2).replace('.', ',');
  }

  formatARSInput(value: number): string {
    return new Intl.NumberFormat('es-AR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(value || 0);
  }

  formatARS(value: number): string {
    return new Intl.NumberFormat('es-AR', {
      style: 'currency',
      currency: 'ARS',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(value || 0);
  }

  attachCurrencyFormatListener(inputEl: HTMLInputElement, onChangeCallback: (val: number) => void) {
    inputEl.addEventListener('input', (event: any) => {
      const input = event.target as HTMLInputElement;
      let val = input.value;
      let cursorPosition = input.selectionStart || 0;
      const originalLength = val.length;
      const isNegative = val.startsWith('-');

      val = val.replace(/[^0-9,]/g, '');
      let parts = val.split(',');
      if (parts.length > 2) {
        parts.pop(); 
        val = parts.join(',');
      }
      if (parts.length === 2 && parts[1].length > 2) {
        parts[1] = parts[1].substring(0, 2);
      }
      let integerPart = parts[0];
      if (integerPart) {
        integerPart = integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
      }
      let formattedStr = integerPart;
      if (parts.length > 1) {
        formattedStr += ',' + parts[1];
      } else if (val.endsWith(',')) {
        formattedStr += ',';
      }
      if (isNegative) {
        formattedStr = formattedStr !== '' ? '-' + formattedStr : '-';
      }
      input.value = formattedStr;
      const newLength = formattedStr.length;
      cursorPosition = cursorPosition + (newLength - originalLength);
      if (cursorPosition < 0) cursorPosition = 0;
      setTimeout(() => input.setSelectionRange(cursorPosition, cursorPosition), 0);

      const cleanValue = formattedStr.replace(/\./g, '').replace(',', '.');
      const numberValue = parseFloat(cleanValue);
      onChangeCallback(isNaN(numberValue) ? 0 : numberValue);
    });

    inputEl.addEventListener('blur', () => {
      const val = inputEl.value;
      if (val === '-' || !val) {
        onChangeCallback(0);
        inputEl.value = '';
        return;
      }
      const cleanValue = val.replace(/\./g, '').replace(',', '.');
      const numberValue = parseFloat(cleanValue);
      if (!isNaN(numberValue)) {
        onChangeCallback(numberValue);
        inputEl.value = this.formatARSInput(numberValue);
      } else {
        onChangeCallback(0);
        inputEl.value = '';
      }
    });
  }

  private calculatePaymentStats(): void {
    this.totalRecaudado = 0;
    this.pagosMesActual = 0;
    this.pagosPorMetodo.clear();

    const currentMonth = new Date().getMonth();
    const uniqueClients = new Set<string>();

    for (const payment of this.payments) {
      this.totalRecaudado += payment.amount;
      if (payment._paymentMonthIndex === currentMonth) {
        this.pagosMesActual++;
      }
      const method = payment.paymentMethodName;
      this.pagosPorMetodo.set(method, (this.pagosPorMetodo.get(method) || 0) + 1);
      uniqueClients.add(payment.clientName);
    }

    this.clientesDistintos = uniqueClients.size;
  }

  getTotalRecaudado(): number {
    return this.totalRecaudado;
  }

  getPagosMesActual(): number {
    return this.pagosMesActual;
  }

  getPagosPorMetodo(method: string): number {
    return this.pagosPorMetodo.get(method) || 0;
  }

  uniqueClientsCount(): number {
    return this.clientesDistintos;
  }

  filterPayments(): void {
    const term = this.searchPayment.toLowerCase().trim();
    const termForId = term.replace(',', '.');
    
    const method = this.selectedMethodFilter.toLowerCase();

    let filtered = this.payments.filter(p => {
      const matchesSearch = p._clientNameLower!.includes(term) || p._paymentIdentifierSearch!.includes(termForId);
      const matchesMethod = !method || p._paymentMethodNameLower === method;
      
      let matchesDate = true;
      if (p.paymentDate) {
        if (this.dateFilterType === 'month' && this.selectedMonth) {
          matchesDate = p._paymentMonthKey === this.selectedMonth;
        } else if (this.dateFilterType === 'day' && this.selectedDay) {
          matchesDate = p._paymentDayKey === this.selectedDay;
        }
      } else {
        if ((this.dateFilterType === 'month' && this.selectedMonth) || (this.dateFilterType === 'day' && this.selectedDay)) {
          matchesDate = false;
        }
      }

      return matchesSearch && matchesMethod && matchesDate;
    });

    this.sortFilteredPayments(filtered);
    
    this.filteredPayments = filtered;
    this.processGroups();
    this.calculateTotals();
  }

  handleSort(field: string): void {
    if (this.sortField === field) {
      this.sortDirection = this.sortDirection === 'asc' ? 'desc' : 'asc';
    } else {
      this.sortField = field;
      this.sortDirection = field === 'paymentDate' ? 'desc' : 'asc';
    }
    this.filterPayments();
  }

  getSortIcon(field: string): string {
    if (this.sortField !== field) {
      return 'arrow-up-down';
    }
    return this.sortDirection === 'asc' ? 'arrow-up' : 'arrow-down';
  }

  trackByPayment(index: number, payment: DetailedPaymentView): number | string {
    return payment.movementId || payment.paymentId || index;
  }

  trackByClient(_index: number, client: Client): number {
    return client.id;
  }

  openClientInClients(payment: DetailedPaymentView): void {
    this.closeClientStats();
    const normalizedName = (payment.clientName || '').trim().toLowerCase();
    const matchingClient = this.clients.find(client =>
      client.fullName.trim().toLowerCase() === normalizedName
      && (!payment.paymentIdentifier
        || String(client.paymentIdentifier ?? '') === String(payment.paymentIdentifier))
    ) ?? this.clients.find(client => client.fullName.trim().toLowerCase() === normalizedName);
    const clientId = Number(payment.clientId ?? matchingClient?.id ?? 0);
    if (!clientId) {
      console.warn('No se pudo identificar el cliente de este movimiento financiero.', payment);
      return;
    }

    this.router.navigate(['/clients'], {
      queryParams: { clientId }
    });
  }

  private sortFilteredPayments(payments: DetailedPaymentView[]): void {
    payments.sort((a, b) => {
      let comparison = 0;

      if (this.sortField === 'paymentDate') {
        const dayA = a._paymentDayKey || '';
        const dayB = b._paymentDayKey || '';

        if (dayB !== dayA) {
          comparison = dayA.localeCompare(dayB);
        } else {
          const idA = a._sortId || 0;
          const idB = b._sortId || 0;
          comparison = idA - idB;
        }
      } else if (this.sortField === 'amount') {
        comparison = (Number(a.amount) || 0) - (Number(b.amount) || 0);
      } else if (this.sortField === 'paymentIdentifier') {
        const idA = a._paymentIdentifierNumber || 0;
        const idB = b._paymentIdentifierNumber || 0;
        comparison = idA - idB;
      } else if (this.sortField === 'clientName') {
        comparison = (a.clientName || '').localeCompare(b.clientName || '', 'es');
      } else if (this.sortField === 'paymentMethodName') {
        comparison = (a.paymentMethodName || '').localeCompare(b.paymentMethodName || '', 'es');
      } else if (this.sortField === 'concept') {
        comparison = (a.concept || '').localeCompare(b.concept || '', 'es');
      }

      if (comparison === 0 && this.sortField !== 'paymentDate') {
        const dateA = a._paymentTimestamp || 0;
        const dateB = b._paymentTimestamp || 0;
        if (dateB !== dateA) {
          return dateB - dateA;
        }
        const idA = a._sortId || 0;
        const idB = b._sortId || 0;
        return idB - idA;
      }

      return this.sortDirection === 'asc' ? comparison : -comparison;
    });
  }

  private processGroups(): void {
    for (let i = 0; i < this.filteredPayments.length; i++) {
      const p = this.filteredPayments[i];
      const prev = this.filteredPayments[i - 1];
      const next = this.filteredPayments[i + 1];

      if (p.paymentId && p.paymentId > 0) {
        const sameAsPrev = prev && prev.paymentId === p.paymentId;
        const sameAsNext = next && next.paymentId === p.paymentId;

        if (!sameAsPrev && sameAsNext) {
          p.groupPos = 'start';
        } else if (sameAsPrev && sameAsNext) {
          p.groupPos = 'middle';
        } else if (sameAsPrev && !sameAsNext) {
          p.groupPos = 'end';
        } else {
          p.groupPos = 'none';
        }
      } else {
        p.groupPos = 'none';
      }
      p.isGrouped = p.groupPos !== 'none';
    }
  }

  calculateTotals(): void {
    this.totals = {
      count: this.filteredPayments.length,
      amount: 0,
      amountWithPaymentIdentifiers: 0
    };

    this.filteredPayments.forEach(p => {
      const amount = Number(p.amount) || 0;
      const paymentIdentifier = p._paymentIdentifierNumber ?? 0;

      this.totals.amount += amount;
      this.totals.amountWithPaymentIdentifiers += amount + paymentIdentifier;
    });
  }

  @HostListener('document:keydown.escape', ['$event'])
  onEscapeKey(event: KeyboardEvent): void {
    if (this.showIncreaseOverlay) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.closeIncreaseModal();
      return;
    }
    if (this.showReceiptDeliveryModal) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.closeReceiptDeliveryModal();
      return;
    }
    if (this.showReceiptModal && !this.isSendingReceipt) {
      this.closeReceiptModal();
      return;
    }
    if (this.showClientModal) {
      this.closeClientModal();
      return;
    }
  }

  closeClientModal() {
    const presenceClientId = this.activePresenceClientId;
    if (presenceClientId) {
      void this.paymentPresenceService.leaveClientRoom(presenceClientId);
      this.activePresenceClientId = 0;
    }

    this.showClientModal = false;
    this.searchClient = '';
    this.selectedClientId = 0;
    this.selectedClientIdentifier = 0;
    this.selectedClientName = '';
    this.selectedClientBalance = 0;
    this.selectedClientPreviousBalance = 0;
    this.selectedClientRentAmount = 0;
    this.selectedClientDepartureStatus = null;
    this.selectedClientIncreaseAnchorDate = null;
    this.selectedClientLastMonth = '';
    this.selectedClientLastRentPending = undefined;
    this.selectedClientFirstOpenRentMonth = '';
    this.advanceCreditApplied = 0;
    this.selectedClientNextPaymentDay = null;
    this.selectedClientNextIncreaseDay = null;
    this.selectedPlannedPaymentAmount = 0;
    this.hasSelectedPlannedPayment = false;
    this.paymentMonthBreakdown = [];
    this.paymentAmountManuallyEdited = false;
    this.manualDateEnabled = false;
    this.showIncreaseOverlay = false;
    this.currentIncreaseFlow = 'none';
    this.otherPaymentViewers = [];
    this.paymentCollision = null;
    this.isSubmittingPayment = false;
    
    const now = new Date();
    this.dateString = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().split('T')[0];

    const returnClientId = this.paymentDto.clientId || this.selectedClientId;

    this.applyPaymentAdjustment = true;
    this.paymentDto = {
      clientId: 0, movementType: 'CREDITO', concept: ` `, amount: 0, paymentMethodId: 1, date: now, isAdvancePayment: false, advanceMonths: 0,
      skipFutureProjection: false 
    };
    this.updateConceptFromDate(now);

    if (this.returnToUrl) {
      const url = this.returnToUrl;
      this.returnToUrl = null;
      this.navigateToReturn(url);
    }
  }

  private updateProjectedDate() {
    // Calculamos el salto real en meses según la frecuencia del cliente (ej: 4 - 1 = 3)
    const stepMonths = (this.selectedClientFrequency || 4) - 1;

    if (this.currentIncreaseFlow === 'advance' && this.currentPendingIncrease) {
      // FIX CRÍTICO: Si estamos en la cola de aumentos, calculamos la proyección
      // partiendo desde el año y mes del elemento que se está resolviendo en este modal
      const baseYear = this.currentPendingIncrease.year;
      const baseMonth = this.currentPendingIncrease.month; // Formato 1 al 12

      const nextDate = this.addMonths(baseYear, baseMonth, stepMonths);
      
      // En JavaScript los meses van de 0 a 11, por eso restamos 1
      this.projectedNextIncreaseDate = new Date(nextDate.year, nextDate.month - 1, 1);
    } 
    else if (this.selectedClientIncreaseAnchorDate) {
      // Flujo normal o de un solo mes: mantenemos el cálculo base tradicional
      let currentAnchor = new Date(this.selectedClientIncreaseAnchorDate);
      this.projectedNextIncreaseDate = new Date(currentAnchor.getFullYear(), currentAnchor.getMonth() + stepMonths, 1);
    }
  }

  OpenPaymentModal() {
    if (this.authService.isObserver()) return;

    this.showClientModal = true;
    this.searchClient = '';
    this.selectedClientId = 0;
    this.selectedClientIdentifier = 0;
    this.selectedClientDepartureStatus = null;
    this.showIncreaseOverlay = false;
    this.currentIncreaseFlow = 'none';
    this.otherPaymentViewers = [];
    this.paymentCollision = null;
    this.isSubmittingPayment = false;
    const now = new Date();
    this.manualDateEnabled = false;
    this.dateString = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().split('T')[0];
    this.applyPaymentAdjustment = true;
    this.paymentDto = {
      clientId: 0, movementType: 'CREDITO', concept: ` `, amount: 0, paymentMethodId: 1, date: now, isAdvancePayment: false, advanceMonths: 0,
      skipFutureProjection: false 
    };
    this.updateConceptFromDate(now);
  }

  private async joinPaymentPresence(clientId: number): Promise<void> {
    try {
      const snapshot = await this.paymentPresenceService.joinClientRoom(clientId);
      if (!snapshot || this.selectedClientId !== clientId) {
        if (snapshot) {
          await this.paymentPresenceService.leaveClientRoom(clientId);
        }
        return;
      }

      this.activePresenceClientId = clientId;
      this.paymentDto.expectedPaymentStateToken = snapshot.stateToken;
      this.handlePaymentPresenceChanged(clientId, snapshot.viewers);
    } catch (error) {
      console.warn('No se pudo iniciar la presencia de pago.', error);
    }
  }

  private async ensurePaymentStateToken(): Promise<boolean> {
    const clientId = this.paymentDto.clientId;
    if (!clientId) {
      return false;
    }

    if (this.paymentDto.expectedPaymentStateToken) {
      return true;
    }

    try {
      const snapshot = this.activePresenceClientId === clientId
        ? await this.paymentPresenceService.refreshClientState(clientId)
        : await this.paymentPresenceService.joinClientRoom(clientId);

      if (snapshot && this.selectedClientId === clientId) {
        this.activePresenceClientId = clientId;
        this.paymentDto.expectedPaymentStateToken = snapshot.stateToken;
        this.handlePaymentPresenceChanged(clientId, snapshot.viewers);
        return true;
      }
    } catch (error) {
      console.warn('No se pudo validar el estado del pago en tiempo real.', error);
    }

    await Swal.fire({
      icon: 'warning',
      title: 'No se pudo verificar el cobro',
      text: 'La conexion en tiempo real no esta disponible. Reintenta cuando se restablezca para proteger la cuenta del cliente.',
      confirmButtonText: 'Entendido',
      customClass: {
        confirmButton: 'bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-sm px-6 py-3 rounded-xl shadow-xs transition-all duration-150 mx-2 active:scale-95',
        popup: 'payment-flow-popup'
      },
      buttonsStyling: false
    });
    return false;
  }

  private handlePaymentPresenceChanged(clientId: number, viewers: PaymentPresenceUser[]): void {
    if (clientId !== this.selectedClientId) {
      return;
    }

    const currentUserName = (localStorage.getItem('userName') ?? '').trim().toLowerCase();
    this.otherPaymentViewers = (viewers ?? []).filter(viewer =>
      !currentUserName || viewer.userName.trim().toLowerCase() !== currentUserName
    );
  }

  private handleExternalPayment(notice: PaymentCompletedNotice): void {
    if (!this.showClientModal || notice.clientId !== this.selectedClientId) {
      return;
    }

    const currentUserName = (localStorage.getItem('userName') ?? '').trim().toLowerCase();
    if (currentUserName && notice.payerUserName?.trim().toLowerCase() === currentUserName) {
      return;
    }

    if (this.paymentCollision?.recordedAtUtc === notice.recordedAtUtc) {
      return;
    }

    this.paymentCollision = notice;
    Swal.close();
    setTimeout(() => this.showPaymentCollisionAlert(notice), 0);
  }

  private handlePaymentRegistered(_notice: PaymentCompletedNotice): void {
    // Este evento se emite a todos los usuarios conectados, aunque no tengan
    // abierto el modal de pago. La tabla de finanzas se actualiza de forma
    // selectiva sin desmontar ni recargar toda la pantalla.
    this.loadPayments();
    this.loadClients();
  }

  private showPaymentCollisionAlert(notice: PaymentCompletedNotice, fallbackMessage?: string): void {
    const payer = notice.payerName || 'Otro usuario';
    const hasRecordedPayment = Number(notice.amount ?? 0) > 0;
    const collisionTitle = hasRecordedPayment ? 'Pago actualizado por otro usuario' : 'El estado de cuenta cambio';
    const collisionText = hasRecordedPayment
      ? undefined
      : (fallbackMessage ?? 'Actualiza los datos antes de continuar para no acreditar meses incorrectos.');
    const amount = this.formatARS(Number(notice.amount ?? 0));
    const date = notice.recordedAtUtc ? new Date(notice.recordedAtUtc).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }) : 'recién';

    Swal.fire({
      icon: 'warning',
      title: collisionTitle,
      text: hasRecordedPayment
        ? `${payer} registró un pago de ${amount} a las ${date}. Actualizá el estado antes de continuar para no acreditar meses incorrectos.`
        : collisionText,
      confirmButtonText: 'Actualizar datos',
      customClass: {
        confirmButton: 'bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-sm px-6 py-3 rounded-xl shadow-xs transition-all duration-150 mx-2 active:scale-95',
        popup: 'payment-flow-popup'
      },
      buttonsStyling: false
    }).then(result => {
      if (result.isConfirmed) {
        void this.refreshAfterPaymentCollision();
      }
    });
  }

  async refreshAfterPaymentCollision(): Promise<void> {
    const clientId = this.selectedClientId;
    if (!clientId) {
      return;
    }

    const snapshot = await this.paymentPresenceService.refreshClientState(clientId);
    if (snapshot && this.selectedClientId === clientId) {
      this.paymentDto.expectedPaymentStateToken = snapshot.stateToken;
      this.handlePaymentPresenceChanged(clientId, snapshot.viewers);
    }

    this.paymentCollision = null;
    this.clientService.getClients().subscribe({
      next: clients => {
        this.clients = clients;
        this.clientsById = new Map(clients.map(client => [client.id, client]));
        this.invalidateFilteredClientsCache();
        const refreshedClient = clients.find(client => client.id === clientId);
        if (refreshedClient && this.showClientModal && this.selectedClientId === clientId) {
          this.selectClient(refreshedClient);
        }
      },
      error: err => console.error('No se pudo actualizar el estado del cliente tras el conflicto.', err)
    });
    this.loadPayments();
  }

  private handlePaymentConflictResponse(error: any): void {
    const details = error?.error ?? {};
    const notice: PaymentCompletedNotice = {
      clientId: Number(details.clientId ?? this.selectedClientId),
      payerName: details.registeredByName ?? 'Otro usuario',
      payerUserName: '',
      amount: Number(details.amount ?? 0),
      paymentDate: details.registeredAt ?? new Date().toISOString(),
      recordedAtUtc: details.registeredAt ?? new Date().toISOString(),
      concept: details.concept ?? this.paymentDto.concept
    };

    this.paymentCollision = notice;
    this.showPaymentCollisionAlert(notice, details.message);
  }

  commision:number = 0;
  newAmount: number = 0;
  applyPaymentAdjustment = true;

  private getCommissionByMethodId(paymentMethodId: number): number {
    const id = Number(paymentMethodId);
    if (!id || Number.isNaN(id)) return 0;
    const method = this.paymentMethods.find(m => m.id === id);
    return method?.commission ?? 0;
  }

  private getMonthName(month: number): string {
    const monthNames = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    return monthNames[Math.max(0, Math.min(11, month - 1))];
  }

  private formatMonthLabel(year: number, month: number): string {
    return `${this.getMonthName(month)} ${year}`;
  }

  private formatMonthYearLabel(year: number, month: number): string {
    return `${String(month).padStart(2, '0')}/${year}`;
  }

  private parseMonthYear(value: string | null | undefined): { year: number; month: number } | null {
    if (!value) return null;

    const normalized = value.includes('T') ? value.split('T')[0] : value;
    const separator = normalized.includes('/') ? '/' : '-';
    const parts = normalized.split(separator);
    if (parts.length < 2) return null;

    const first = Number(parts[0]);
    const second = Number(parts[1]);
    if (!Number.isFinite(first) || !Number.isFinite(second)) return null;

    if (parts[0].length === 4) {
      return { year: first, month: second };
    }

    return { year: second, month: first };
  }

  private toMonthComparable(year: number, month: number): number {
    return year * 100 + month;
  }

  private buildPaymentMonthBreakdown(): PaymentMonthBreakdown[] {
    if (!this.selectedClientId) return [];

    const selectedMonths = this.paymentDto.isAdvancePayment && this.paymentDto.advanceMonths
      ? Math.max(1, this.paymentDto.advanceMonths)
      : 1;
    const coverageStart = this.getCoverageStartMonth();
    // Alquileres ya debitados dentro de la ventana (pago planificado): la deuda actual
    // los incluye, así que no se vuelven a sumar y la ventana nunca termina antes que ellos.
    const lastRent = this.selectedClientLastRentPending ? this.parseMonthYear(this.selectedClientLastMonth) : null;
    const issuedMonths = countIssuedMonths(coverageStart, lastRent);
    const monthsToCover = this.paymentDto.isAdvancePayment ? Math.max(selectedMonths, issuedMonths) : selectedMonths;
    
    // La base siempre debe ser el alquiler original intocable
    const baseRent = Number(this.originalBaseRentCopy || this.selectedClientRentAmount || 0);
    const currentDebt = this.selectedClientBalance < 0 ? Math.abs(Number(this.selectedClientBalance)) : 0;
    // Si el último alquiler está pago y solo quedan otros cargos, un adelanto los suma
    // al alquiler del mes siguiente en vez de tomarlos como ese mes.
    const rentSettled = !!this.selectedClientLastMonth && this.selectedClientLastRentPending === false;
    const extraDebt = this.paymentDto.isAdvancePayment && rentSettled ? currentDebt : 0;
    const debtIsFirstMonth = currentDebt > 0 && extraDebt === 0;

    return Array.from({ length: monthsToCover }, (_, index) => {
      const month = this.addMonths(coverageStart.year, coverageStart.month, index);
      const monthComparable = month.year * 100 + month.month;
      
      const alreadyIssued = index > 0 && index < issuedMonths && debtIsFirstMonth;
      let amount = (index === 0 && debtIsFirstMonth) ? currentDebt : alreadyIssued ? 0 : baseRent;

      // FIX CRÍTICO: Buscamos si para este mes ya se confirmó algún escalón de aumento
      if (!(index === 0 && debtIsFirstMonth) && !alreadyIssued) {
         // Leemos los aumentos aplicados finales, o la cola si estamos en medio del proceso
         const sourceArray = this.paymentDto.appliedIncreases && this.paymentDto.appliedIncreases.length > 0 
             ? this.paymentDto.appliedIncreases 
             : this.increaseQueue;

         if (sourceArray) {
             let activeIncrease = sourceArray
                 .filter(inc => inc.newRentAmount !== undefined && (inc.year * 100 + inc.month) <= monthComparable)
                 .sort((a,b) => (b.year * 100 + b.month) - (a.year * 100 + a.month))[0];

             if (activeIncrease && activeIncrease.newRentAmount) {
                 amount = activeIncrease.newRentAmount;
             }
         }
      }

      return {
        year: month.year,
        month: month.month,
        label: index === 0 && debtIsFirstMonth && issuedMonths > 1
          ? `${this.formatMonthLabel(month.year, month.month)} a ${this.formatMonthLabel(lastRent!.year, lastRent!.month)}`
          : this.formatMonthLabel(month.year, month.month),
        amount: amount + (index === 0 ? extraDebt : 0)
      };
    });
  }

  private syncPaymentPreview(): void {
    if (this.isPreviousBalanceSelected) {
      this.paymentDto.concept = 'Saldo anterior';
      return;
    }
    this.paymentMonthBreakdown = this.buildPaymentMonthBreakdown();
    const onlyCharges = !this.paymentDto.isAdvancePayment && this.selectedClientBalance < 0
      && this.selectedClientLastRentPending === false && !!this.selectedClientLastMonth;
    this.paymentDto.concept = onlyCharges ? 'Saldo pendiente' : buildRentPreviewConcept(
      this.paymentMonthBreakdown.length > 0 ? this.paymentMonthBreakdown : [this.getSelectedPaymentMonth()]);
  }

  getSummaryBreakdown(): PaymentMonthBreakdown[] {
    const breakdown = this.buildPaymentMonthBreakdown();
    if (breakdown.length > 0) {
      this.paymentMonthBreakdown = breakdown;
      // The first amount includes all outstanding debt. Show its components in
      // payment order instead of labelling a payment of old debt as current rent.
      if (this.selectedClientBalance < 0) {
        const first = breakdown[0];
        const previous = Math.min(first.amount, Math.max(0, -Number(this.selectedClientPreviousBalance || 0)));
        const interests = Math.min(Math.max(0, first.amount - previous), Math.max(0, Number(this.selectedInterestAmount || 0)));
        const rent = Math.max(0, first.amount - previous - interests);
        return [
          { ...first, label: 'Saldo anterior', amount: previous },
          { ...first, label: 'Intereses pendientes', amount: interests },
          { ...first, label: `Abono ${first.label}`, amount: rent },
          ...breakdown.slice(1)
        ].filter(item => item.amount > 0);
      }
      return breakdown;
    }

    return this.paymentMonthBreakdown;
  }

  getNextPaymentLabel(): string {
    if (this.selectedClientNextPaymentDay) {
      const date = new Date(this.selectedClientNextPaymentDay);
      if (!Number.isNaN(date.getTime())) {
        return this.formatMonthYearLabel(date.getFullYear(), date.getMonth() + 1);
      }
    }

    const coverageStart = this.getCoverageStartMonth();
    return this.formatMonthYearLabel(coverageStart.year, coverageStart.month);
  }

  getNextIncreaseLabel(): string {
    if (this.selectedClientNextIncreaseDay) {
      const date = new Date(this.selectedClientNextIncreaseDay);
      if (!Number.isNaN(date.getTime())) {
        return this.formatMonthYearLabel(date.getFullYear(), date.getMonth() + 1);
      }
    }

    if (!this.selectedClientIncreaseAnchorDate) {
      return 'N/D';
    }

    const date = new Date(this.selectedClientIncreaseAnchorDate);
    if (Number.isNaN(date.getTime())) {
      return 'N/D';
    }

    return this.formatMonthYearLabel(date.getFullYear(), date.getMonth() + 1);
  }

  getPaidStatusLabel(): string {
    if (!this.selectedClientId) {
      return '';
    }

    const currentMonth = this.getSelectedPaymentMonth();
    const currentMonthLabel = this.formatMonthLabel(currentMonth.year, currentMonth.month);
    const lastPaidMonth = this.parseMonthYear(this.selectedClientLastMonth);

    if (this.selectedClientBalance < 0) {
      const coverageStart = this.getCoverageStartMonth();
      return `Pendiente de ${this.formatMonthLabel(coverageStart.year, coverageStart.month)}`;
    }

    if (lastPaidMonth && this.toMonthComparable(lastPaidMonth.year, lastPaidMonth.month) > this.toMonthComparable(currentMonth.year, currentMonth.month)) {
      return `Pagado hasta ${this.formatMonthLabel(lastPaidMonth.year, lastPaidMonth.month)}`;
    }

    return `El mes de ${currentMonthLabel} ya está pago`;
  }

  AmountWithComission(amount: number, selectedMethodId: number, preferredPaymentId: number): number {
    const selectedCommission = this.getCommissionByMethodId(selectedMethodId);
    const includedCommission = this.getCommissionByMethodId(preferredPaymentId);
    const extraCommission = Math.max(0, selectedCommission - includedCommission);

    this.commision = extraCommission;
    const newAmount = amount + (amount * extraCommission / 100);
    this.newAmount = newAmount;

    return newAmount;
  }

  selectClient(client: any) {
    const selectedClientChanged = this.selectedClientId !== client.id;
    if (selectedClientChanged && this.activePresenceClientId && this.activePresenceClientId !== client.id) {
      void this.paymentPresenceService.leaveClientRoom(this.activePresenceClientId);
      this.activePresenceClientId = 0;
    }

    this.selectedClientId = client.id;
    this.selectedClientIdentifier = client.paymentIdentifier;
    this.paymentDto.clientId = client.id;
    this.selectedClientBalance = Number(client.balance ?? 0);
    this.selectedClientPreviousBalance = Number(client.previousBalance ?? 0);
    this.selectedClientRentAmount = Number(client.currentRent ?? 0);
    this.selectedClientDepartureStatus = client.departureStatus ?? null;
    this.selectedClientIncreaseAnchorDate = client.increaseAnchorDate;
    this.selectedClientNextPaymentDay = client.nextPaymentDay ?? null;
    this.selectedClientNextIncreaseDay = client.nextIncreaseDay ?? client.increaseAnchorDate ?? null;
    this.selectedPlannedPaymentAmount = Number(client.plannedPaymentAmount ?? 0);
    this.hasSelectedPlannedPayment = Boolean(client.hasPlannedPayment) && this.selectedPlannedPaymentAmount > 0;
    this.selectedPreferredPaymentId = Number(client.preferredPaymentMethodId ?? 1); 
    this.paymentDto.paymentMethodId = this.selectedPreferredPaymentId;
    this.selectedPendingSurcharge = Number(client.pendingSurcharge ?? 0);
    this.selectedInterestAmount = Number(client.interestAmount ?? 0);
    this.selectedSurchargeAction = 'next_payment';
    this.applyScenarioCInterest = true;
    this.customScenarioCInterest = null;
    this.surchargeAmountWasOverridden = false;
    
    this.selectedClientFrequency = client.increaseFrequencyMonths || 4; 
    
    this.increaseResolved = false;
    this.increasePercentage = 0;
    this.paymentDto.appliedIncreases = [];
    this.paymentDto.skipFutureProjection = false;
    this.paymentDto.increasePercentage = 0;
    this.showIncreaseOverlay = false;
    this.currentIncreaseFlow = 'none';
    this.selectedClientLastMonth = client.lastGeneratedMonthYear || '';
    this.selectedClientLastRentPending = client.lastRentPending;
    this.selectedClientFirstOpenRentMonth = client.firstOpenRentMonth || '';
    
    // --- LÓGICA INFALIBLE DE $0 ---
    this.isCurrentMonthPaidFlag = false;
    if (client.nextPaymentDay) {
      // Extraemos solo el YYYY-MM seguro, sin importar la hora
      const dateString = client.nextPaymentDay.toString().split('T')[0]; 
      const parts = dateString.split('-');
      const nextMonthValue = parseInt(parts[0]) * 100 + parseInt(parts[1]);
      
      const today = new Date();
      const currentMonthValue = today.getFullYear() * 100 + (today.getMonth() + 1);
      
      // Si su próximo pago es mayor a este mes, significa que ya pagó.
      this.isCurrentMonthPaidFlag = nextMonthValue > currentMonthValue;
    }

    this.isPreviousBalanceSelected = false;
    const suggestedAmount = this.getSuggestedPaymentAmount();

    if (this.selectedClientPreviousBalance !== 0 && suggestedAmount === Math.abs(Number(this.selectedClientPreviousBalance)) && suggestedAmount > 0) {
      this.isPreviousBalanceSelected = true;
      this.paymentDto.concept = 'Saldo anterior';
    }

    this.paymentDto.amount = suggestedAmount;
    this.paymentAmountManuallyEdited = false;

    this.checkIncreaseLogic();
    this.syncPaymentPreview();
    this.onAmountChange(this.paymentDto.amount);

    if (selectedClientChanged || this.activePresenceClientId !== client.id) {
      this.paymentCollision = null;
      void this.joinPaymentPresence(client.id);
    }
  }

  getPaymentDay(): number {
    if (this.manualDateEnabled && this.dateString) {
      const parts = this.dateString.split('-').map(Number);
      if (parts.length === 3) return parts[2];
    }
    return new Date().getDate();
  }

  /** Día y porcentaje de intereses del mes del pago (Configuración → Intereses por mora). */
  getPaymentInterestRule(): MonthlyInterestRule {
    if (this.manualDateEnabled && this.dateString) {
      const [year, month] = this.dateString.split('-').map(Number);
      if (year && month) return this.monthlyInterestService.ruleForMonth(year, month);
    }
    return this.monthlyInterestService.ruleForDate(new Date());
  }

  isNextPaymentInNextMonthOrLater(): boolean {
    const nextDate = this.selectedClientNextPaymentDay;
    if (!nextDate) return false;
    const d = new Date(nextDate);
    const payDate = new Date(this.paymentDto.date || new Date());
    const nextMonthIndex = d.getFullYear() * 12 + d.getMonth();
    const payMonthIndex = payDate.getFullYear() * 12 + payDate.getMonth();
    return nextMonthIndex > payMonthIndex;
  }

  isPotentiallyDuplicate(): boolean {
    if (this.hasSelectedPlannedPayment) return false;
    if (this.paymentDto?.isAdvancePayment || this.isPreviousBalanceSelected) return false;
    return this.isCurrentMonthPaidFlag || this.selectedClientBalance >= 0;
  }

  getSurchargeScenario(): 'A' | 'B' | 'C' | 'D' {
    if (this.isPreviousBalanceSelected) return 'D';
    const day = this.getPaymentDay();
    // Plazo del mes del pago (Configuración → Intereses por mora; por defecto hasta el día 10).
    const cutoff = this.getPaymentInterestRule().cutoffDay;
    const hasSurcharge = (this.selectedPendingSurcharge > 0);
    if (hasSurcharge && day <= cutoff) return 'A';
    if (hasSurcharge && day > cutoff) return 'B';
    if (!hasSurcharge && day > cutoff && this.selectedClientRentAmount > 0 && !this.isCurrentMonthPaidFlag) return 'C';
    if (this.paymentDto.isAdvancePayment) return 'D';
    return 'D';
  }

  calculateInterestAmount(): number {
    const scenario = this.getSurchargeScenario();
    if (scenario === 'A' || scenario === 'B') {
      return this.selectedPendingSurcharge;
    }
    if (scenario === 'C' && this.customScenarioCInterest !== null) {
      return this.customScenarioCInterest;
    }
    if (scenario === 'C') {
      return this.getProjectedLatePaymentSurcharge().surchargeAmount;
    }
    return 0;
  }

  private getProjectedLatePaymentSurcharge() {
    return projectLatePaymentSurcharge(
      Number(this.selectedInterestAmount || 0),
      Number(this.selectedClientRentAmount || 0),
      this.getPaymentInterestRule().percentage
    );
  }

  modifyInterestAmount(fromSummary: boolean = false): void {
    const scenario = this.getSurchargeScenario();
    const currentAmt = (scenario === 'B' || scenario === 'C')
      ? this.calculateInterestAmount()
      : (this.selectedPendingSurcharge || 0);

    Swal.fire({
      title: 'Modificar Monto de Recargo / Interés',
      customClass: { popup: 'payment-flow-popup' },
      input: 'text',
      inputValue: this.formatARSInput(currentAmt),
      text: 'Ingresá el nuevo monto que deseas aplicar o registrar por mora:',
      showCancelButton: true,
      confirmButtonText: 'Guardar',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#2563eb',
      didOpen: () => {
        const inputEl = Swal.getInput();
        if (inputEl) {
          this.attachCurrencyFormatListener(inputEl, () => {});
        }
      },
      preConfirm: (value) => {
        if (!value) return 0;
        const cleanVal = value.replace(/\./g, '').replace(',', '.');
        const parsed = parseFloat(cleanVal);
        return isNaN(parsed) ? 0 : parsed;
      }
    }).then((result) => {
      if (result.isConfirmed && result.value !== undefined) {
        this.surchargeAmountWasOverridden = true;
        if (scenario === 'C') {
          this.customScenarioCInterest = result.value;
        } else {
          this.selectedPendingSurcharge = result.value;
        }
        if (fromSummary) {
          setTimeout(() => this.showSummarySwal(), 0);
        }
      }
    });
  }

  private getSuggestedPaymentAmount(): number {
    if (this.hasSelectedPlannedPayment && this.selectedPlannedPaymentAmount > 0) {
      return this.selectedPlannedPaymentAmount;
    }

    if (this.selectedClientBalance < 0) {
      return Math.abs(this.selectedClientBalance);
    }

    if (this.isCurrentMonthPaidFlag) return 0;
    return this.selectedClientRentAmount;
  }

  getBaseSuggestedAmount(): number {
    if (this.selectedClientPreviousBalance !== 0 && this.isPreviousBalanceSelected) {
      return Math.abs(Number(this.selectedClientPreviousBalance));
    }
    return this.getSuggestedPaymentAmount();
  }

  calculateAdvancePayment(): void {
    const suggestedAmount = this.getSuggestedPaymentAmount();

    // Si destildaron pago adelantado, volvemos al monto sugerido inteligente ($0 o deuda)
    if (!this.paymentDto.isAdvancePayment || !this.paymentDto.advanceMonths) {
      this.advanceCreditApplied = 0;
      this.paymentDto.amount = suggestedAmount;
      this.onAmountChange(this.paymentDto.amount);
      return;
    }

    const breakdown = this.buildPaymentMonthBreakdown();
    const monthsTotal = breakdown.reduce((sum, item) => sum + item.amount, 0);
    this.paymentMonthBreakdown = breakdown;
    // El saldo a favor sin aplicar ya es del cliente: se descuenta del adelanto.
    this.advanceCreditApplied = advanceCreditToApply(monthsTotal, Number(this.selectedClientBalance));
    const totalToPay = Math.round((monthsTotal - this.advanceCreditApplied) * 100) / 100;

    this.paymentDto.amount = totalToPay;
    this.onAmountChange(totalToPay);
    this.syncPaymentPreview();
  }

  toggleManualDate() {
    this.manualDateEnabled = !this.manualDateEnabled;
    if (!this.manualDateEnabled) {
      const now = new Date();
      this.paymentDto.date = now;
      this.dateString = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().split('T')[0];

      if (this.paymentDto.isAdvancePayment) {
        this.updateAdvanceConcept();
      } else {
        this.updateConceptFromDate(now);
      }
    }
  }

  private updateConceptFromDate(date: Date) {
    this.syncPaymentPreview();
  }

  onManualDateChange(value: string) {
    if (!value) return;
    const [year, month, day] = value.split('-').map(Number);
    const currentTime = new Date();

    const dateWithTime = new Date(year, month - 1, day, currentTime.getHours(), currentTime.getMinutes(), currentTime.getSeconds());

    this.paymentDto.date = dateWithTime;
    this.dateString = value;

    if (this.paymentDto.isAdvancePayment) {
      this.updateAdvanceConcept();
    } else {
      this.updateConceptFromDate(dateWithTime);
    }
  }

  get filteredClients(): Client[] {
    const term = this.searchClient?.toLowerCase().trim();
    if (this.filteredClientsCacheSource === this.clients && this.filteredClientsCacheTerm === term) {
      return this.filteredClientsCache;
    }

    if (!term) {
      this.filteredClientsCache = this.clients;
      this.filteredClientsCacheTerm = term;
      this.filteredClientsCacheSource = this.clients;
      return this.filteredClientsCache;
    }
    const termForId = term.replace(',', '.');

    this.filteredClientsCache = this.clients.filter(c => {
      const fullName = c.fullName.toLowerCase();
      const identifier = (c.paymentIdentifier ?? '').toString().toLowerCase().replace(',', '.');
      
      return fullName.includes(term) || identifier.includes(termForId);
    });
    this.filteredClientsCacheTerm = term;
    this.filteredClientsCacheSource = this.clients;
    return this.filteredClientsCache;
  }

  private invalidateFilteredClientsCache(): void {
    this.filteredClientsCache = [];
    this.filteredClientsCacheTerm = '';
    this.filteredClientsCacheSource = null;
  }

  private updateAdvanceConcept() {
    this.isPreviousBalanceSelected = false;
    this.syncPaymentPreview();
  }

  onAdvancePaymentToggle() {
    this.paymentAmountManuallyEdited = false;
    if (!this.paymentDto.isAdvancePayment) {
      this.paymentDto.advanceMonths = undefined;
      let targetDate = this.manualDateEnabled && this.dateString ? new Date(this.dateString) : new Date();
      this.updateConceptFromDate(targetDate);
    } else {
      this.paymentDto.advanceMonths = 1;
      this.updateAdvanceConcept();
    }
    
    this.checkIncreaseLogic();
    this.calculateAdvancePayment();
  }

  onAdvanceMonthsChange() {
    this.paymentAmountManuallyEdited = false;
    this.updateAdvanceConcept();
    this.checkIncreaseLogic();
    this.calculateAdvancePayment();
  }

  async deletePayment(p: DetailedPaymentView): Promise<void> {
    const isGroup = p.isGrouped;
    const confirmed = await this.deleteConfirmation.confirm({
      title: isGroup ? '¿Eliminar transacción completa?' : '¿Eliminar movimiento?',
      message: isGroup
        ? 'Se borrará el pago principal y su bonificación/recargo asociado. Esta acción no se puede deshacer.'
        : 'Esta acción borrará este registro contable. No se puede deshacer.'
    });
    if (!confirmed) return;

    this.paymentService.deletePayment(p.movementId).subscribe({
      next: () => {
        Swal.fire({ title: '¡Eliminado!', text: 'El registro ha sido borrado correctamente.', icon: 'success', confirmButtonColor: '#2563eb' });
        this.loadPayments();
        this.loadClients();
      },
      error: (err) => {
        console.error('Error al eliminar pago:', err);
        Swal.fire({ title: 'Error', text: 'Hubo un problema al intentar borrar el registro.', icon: 'error', confirmButtonColor: '#2563eb' });
      }
    });
  }

  blurInput(event: Event): void {
    (event.target as HTMLElement).blur();
  }

  onAmountChange(newAmount: number, manuallyEdited: boolean = false) {
      if (manuallyEdited) {
          this.paymentAmountManuallyEdited = true;
      }
      if (newAmount && this.paymentDto.paymentMethodId) {
          const calc = this.getCalculatedAmounts(newAmount, this.paymentDto.paymentMethodId, this.selectedPreferredPaymentId);
          this.commision = calc.difference; 
          this.newAmount = calc.equivalentDebtPaid; 
      } else {
          this.commision = 0;
          this.newAmount = 0;
      }

      if (this.selectedClientPreviousBalance !== 0 && (newAmount === Math.abs(Number(this.selectedClientPreviousBalance)) || this.newAmount === Math.abs(Number(this.selectedClientPreviousBalance))) && newAmount > 0) {
          this.isPreviousBalanceSelected = true;
          this.paymentDto.concept = 'Saldo anterior';
      } else if (this.isPreviousBalanceSelected && newAmount !== Math.abs(Number(this.selectedClientPreviousBalance)) && this.newAmount !== Math.abs(Number(this.selectedClientPreviousBalance))) {
          this.isPreviousBalanceSelected = false;
          this.syncPaymentPreview();
      }
  }

  onDebtCancelChange(debtCancelled: number) {
      this.paymentAmountManuallyEdited = true;
      if (debtCancelled && debtCancelled > 0 && this.paymentDto.paymentMethodId) {
          const selectedCommission = this.getCommissionByMethodId(this.paymentDto.paymentMethodId);
          const includedCommission = this.getCommissionByMethodId(this.selectedPreferredPaymentId);

          if (!this.applyPaymentAdjustment || selectedCommission === includedCommission) {
              this.paymentDto.amount = debtCancelled;
              this.commision = 0;
              this.newAmount = debtCancelled;
          } else {
              const rawBaseAmount = debtCancelled / (1 + (includedCommission / 100));
              const amountRequired = rawBaseAmount * (1 + (selectedCommission / 100));
              this.paymentDto.amount = Number(amountRequired.toFixed(2));
              this.commision = Number((this.paymentDto.amount - debtCancelled).toFixed(2));
              this.newAmount = debtCancelled;
          }
      } else {
          this.paymentDto.amount = 0;
          this.commision = 0;
          this.newAmount = 0;
      }

      if (this.selectedClientPreviousBalance < 0 && debtCancelled === Math.abs(Number(this.selectedClientPreviousBalance)) && debtCancelled > 0) {
          this.isPreviousBalanceSelected = true;
          this.paymentDto.concept = 'Saldo anterior';
      } else if (this.isPreviousBalanceSelected && debtCancelled !== Math.abs(Number(this.selectedClientPreviousBalance))) {
          this.isPreviousBalanceSelected = false;
          this.syncPaymentPreview();
      }
  }

  get paymentAdjustmentLabel(): string {
    return this.getCommissionByMethodId(this.paymentDto.paymentMethodId) >
      this.getCommissionByMethodId(this.selectedPreferredPaymentId)
      ? 'Aplicar recargo' : 'Aplicar descuento';
  }

  onPaymentMethodChange(): void {
    // Preserve the debt being settled while recalculating the amount to collect.
    this.onDebtCancelChange(this.newAmount);
  }

  onPaymentAdjustmentChange(): void {
    this.onDebtCancelChange(this.newAmount);
  }

  isPaymentMethodDifferent(): boolean {
    return Number(this.paymentDto?.paymentMethodId ?? 0) !== Number(this.selectedPreferredPaymentId ?? 0);
  }

  usePreviousBalance(): void {
    if (this.selectedClientPreviousBalance < 0) {
      this.paymentAmountManuallyEdited = true;
      this.isPreviousBalanceSelected = true;
      this.paymentDto.amount = Math.abs(Number(this.selectedClientPreviousBalance));
      this.paymentDto.concept = 'Saldo anterior';
      this.onAmountChange(this.paymentDto.amount);
    }
  }

  getAbsolutePreviousBalance(): number {
    return Math.abs(Number(this.selectedClientPreviousBalance ?? 0));
  }

  getTotalDebtAmount(): number {
    return this.isCurrentMonthPaidFlag 
        ? (this.selectedClientBalance < 0 ? Math.abs(this.selectedClientBalance) : 0)
        : (this.selectedClientBalance < 0 ? Math.abs(this.selectedClientBalance) : this.selectedClientRentAmount);
  }

  useTotalDebt(): void {
    const totalDebt = this.getTotalDebtAmount();
    if (totalDebt > 0) {
      this.paymentAmountManuallyEdited = true;
      this.isPreviousBalanceSelected = false;
      this.paymentDto.amount = totalDebt;
      this.onAmountChange(this.paymentDto.amount);
      if (this.paymentDto.isAdvancePayment) {
        this.updateAdvanceConcept();
      } else {
        this.syncPaymentPreview();
      }
    }
  }

  getCalculatedAmounts(amountEntered: number, selectedMethodId: number, preferredPaymentId: number) {
    if (!amountEntered || amountEntered <= 0) {
        return { amountEntered: 0, equivalentDebtPaid: 0, difference: 0, isSurcharge: false, isDiscount: false, selectedCommission: 0, includedCommission: 0 };
    }

    const selectedCommission = this.getCommissionByMethodId(selectedMethodId);
    const includedCommission = this.getCommissionByMethodId(preferredPaymentId);
    
    if (!this.applyPaymentAdjustment || selectedCommission === includedCommission) {
        return { amountEntered, equivalentDebtPaid: amountEntered, difference: 0, isSurcharge: false, isDiscount: false, selectedCommission, includedCommission };
    }

    const rawBaseAmount = amountEntered / (1 + (selectedCommission / 100));
    const equivalentDebtPaid = rawBaseAmount * (1 + (includedCommission / 100));
    const difference = amountEntered - equivalentDebtPaid;

    return {
        amountEntered: amountEntered,            
        equivalentDebtPaid: equivalentDebtPaid,   
        difference: Math.abs(difference),          
        isSurcharge: difference > 0,               
        isDiscount: difference < 0,              
        selectedCommission,
        includedCommission
    };
  }

  // =========================================================
  // --- LÓGICA DEL CEREBRO DE AUMENTOS ---
  // =========================================================
  
  private getSelectedPaymentMonth(): { year: number; month: number } {
    if (this.manualDateEnabled && this.dateString) {
      const [year, month] = this.dateString.split('-').map(Number);
      return { year, month };
    }

    const baseDate = this.paymentDto.date ? new Date(this.paymentDto.date) : new Date();
    return { year: baseDate.getFullYear(), month: baseDate.getMonth() + 1 };
  }

  private getCoverageStartMonth(): { year: number; month: number } {
    // Un respaldo anterior no informa si el alquiler está pendiente: se deduce del saldo.
    return resolveCoverageStart(
      this.parseMonthYear(this.selectedClientLastMonth),
      this.selectedClientLastRentPending ?? this.selectedClientBalance < 0,
      this.getSelectedPaymentMonth(),
      this.parseMonthYear(this.selectedClientFirstOpenRentMonth));
  }

  private addMonths(year: number, month: number, delta: number): { year: number; month: number } {
    let resultYear = year;
    let resultMonth = month + delta;

    while (resultMonth > 12) {
      resultMonth -= 12;
      resultYear += 1;
    }

    while (resultMonth <= 0) {
      resultMonth += 12;
      resultYear -= 1;
    }

    return { year: resultYear, month: resultMonth };
  }

  checkIncreaseLogic() {
    this.increaseQueue = [];
    this.confirmedIncreases = [];
    this.hasIncreaseInPeriod = false;

    if ((this.selectedClientDepartureStatus ?? '').trim().toUpperCase() === 'SE_VA') {
      this.paymentDto.appliedIncreases = [];
      this.paymentDto.skipFutureProjection = true;
      this.increaseResolved = true;
      return;
    }

    if (this.isPreviousBalanceSelected) return;

    if (!this.selectedClientIncreaseAnchorDate) return;

    const anchorString = this.selectedClientIncreaseAnchorDate.split('T')[0];
    const [aYear, aMonth] = anchorString.split('-').map(Number);
    let currentAnchorValue = aYear * 100 + aMonth;

    const coverageStart = this.getCoverageStartMonth();
    const monthsToCover = this.paymentDto.isAdvancePayment && this.paymentDto.advanceMonths ? Math.max(1, this.paymentDto.advanceMonths) : 1;

    let tempBaseRent = this.selectedClientRentAmount;
    this.originalBaseRentCopy = this.selectedClientRentAmount;

    // 1. RECORREMOS LOS MESES
    for (let i = 0; i < monthsToCover; i++) {
      const month = this.addMonths(coverageStart.year, coverageStart.month, i);
      const monthValue = month.year * 100 + month.month;

      if (monthValue >= currentAnchorValue) {
        this.hasIncreaseInPeriod = true;
        this.increaseQueue.push({
          year: month.year,
          month: month.month,
          dateValue: monthValue,
          label: this.formatMonthLabel(month.year, month.month),
          baseRent: tempBaseRent,
          isOnlyDebit: false 
        });

        const frequencyStep = (this.selectedClientFrequency || 4) - 1; 
        const advanced = this.addMonths(Math.floor(currentAnchorValue / 100), currentAnchorValue % 100, frequencyStep);
        currentAnchorValue = advanced.year * 100 + advanced.month;
      }
    }

    // 2. VERIFICAMOS SI EL PRÓXIMO MES A DEBITAR TIENE AUMENTO PROGRAMADO
    const nextDebitMonth = this.addMonths(coverageStart.year, coverageStart.month, monthsToCover);
    const nextDebitMonthValue = nextDebitMonth.year * 100 + nextDebitMonth.month;
    // Un adelanto debita solo los meses elegidos: no hay mes siguiente que actualizar.
    if (!this.paymentDto.isAdvancePayment && nextDebitMonthValue >= currentAnchorValue) {
      this.hasIncreaseInPeriod = true;
      this.increaseQueue.push({
        year: nextDebitMonth.year,
        month: nextDebitMonth.month,
        dateValue: nextDebitMonthValue,
        label: this.formatMonthLabel(nextDebitMonth.year, nextDebitMonth.month),
        baseRent: tempBaseRent,
        isOnlyDebit: true 
      });
    }

    this.currentIncreaseStep = 0;
  }

  savePaymentModal(dto: CreatePaymentDTO) {
    if (!this.paymentMethods?.length) { Swal.fire({ icon: 'warning', title: 'Cargando métodos', text: 'Esperá a que carguen.' }); return; }
    if (!this.paymentDto.clientId || this.paymentDto.clientId <= 0) { Swal.fire({ icon: 'warning', title: 'Cliente requerido', text: 'Seleccioná un cliente.' }); return; }
    if (!dto.amount || dto.amount <= 0) { Swal.fire({ icon: 'warning', title: 'Monto inválido', text: 'Ingresá un monto válido.' }); return; }
    if (!dto.paymentMethodId) { Swal.fire({ icon: 'warning', title: 'Método requerido', text: 'Seleccioná método.' }); return; }
    if (dto.isAdvancePayment && (!dto.advanceMonths || dto.advanceMonths < 1)) { Swal.fire({ icon: 'warning', title: 'Meses inválidos', text: 'Mínimo 1 mes.' }); return; }

    if (this.manualDateEnabled && this.dateString) {
      const [year, month, day] = this.dateString.split('-').map(Number);
      const currentTime = new Date();
      this.paymentDto.date = new Date(year, month - 1, day, currentTime.getHours(), currentTime.getMinutes(), currentTime.getSeconds());
    }

    if (!this.offlineService.isOnline) {
      if (dto.isAdvancePayment || dto.newRentAmount || dto.appliedIncreases?.length) {
        void Swal.fire({ icon: 'warning', title: 'Esta planificación necesita conexión', text: 'Los adelantos y aumentos se confirman con el servidor. Para guardar un cobro simple, desactivá esas opciones.' });
        return;
      }
      void this.executeBackendCall();
      return;
    }
    this.checkIncreaseLogic();
    const isPriceLocked = this.paymentDto.isAdvancePayment && this.paymentDto.advanceMonths && this.paymentDto.advanceMonths >= 6;

    if (this.hasIncreaseInPeriod && !isPriceLocked && !this.increaseResolved) {
      this.currentIncreaseFlow = 'advance';
      this.processNextIncrease();
    } else {
      this.currentIncreaseFlow = 'none';
      this.showSummarySwal();
    }
  }

  processNextIncrease() {
    // Verificamos si todavía hay etapas en la cola según nuestro índice
    if (this.currentIncreaseStep < this.increaseQueue.length) {
      this.currentPendingIncrease = this.increaseQueue[this.currentIncreaseStep];
      
      if (this.currentPendingIncrease.isOnlyDebit) {
        this.increasePromptReason = `Al registrar este pago, el sistema debitará el mes de ${this.currentPendingIncrease.label} como deuda pendiente, al cual le corresponde una actualización de abono.`;
      } else {
        this.increasePromptReason = `Dentro de los meses que está pagando, el cliente tiene programado un aumento para ${this.currentPendingIncrease.label}.`;
      }
      
      this.selectedClientRentAmount = this.currentPendingIncrease.baseRent;

      // Si el usuario navegó hacia atrás y ya había puesto datos, los recuperamos.
      if (this.currentPendingIncrease.percentage !== undefined) {
        this.increasePercentage = this.currentPendingIncrease.percentage;
        this.projectedNewRent = this.currentPendingIncrease.newRentAmount;
      } else {
        this.increasePercentage = 0;
        this.projectedNewRent = this.selectedClientRentAmount;
        this.calculateProjectedRent(); 
      }
      
      this.showIncreaseOverlay = true;
    } else {
      // SI TERMINARON TODAS LAS ETAPAS
      this.increaseResolved = true;
      this.showIncreaseOverlay = false;
      
      // Mapeamos el resultado final para enviárselo a C#
      this.paymentDto.appliedIncreases = this.increaseQueue.map(item => ({
        year: item.year,
        month: item.month,
        percentage: item.percentage,
        newRentAmount: item.newRentAmount
      }));

      const coverageStart = this.getCoverageStartMonth();
      if (this.paymentDto.isAdvancePayment) {
        if (!this.paymentAmountManuallyEdited) {
          this.calculateAdvancePayment();
        }
      } else {
        const currentInc = this.paymentDto.appliedIncreases.find(inc => inc.year === coverageStart.year && inc.month === coverageStart.month);
        if (currentInc && !this.paymentAmountManuallyEdited) {
          this.paymentDto.amount = currentInc.newRentAmount;
          this.onAmountChange(this.paymentDto.amount);
          this.syncPaymentPreview();
        }
      }
      this.showSummarySwal();
      this.selectedClientRentAmount = this.originalBaseRentCopy; 
    }
  }

  // --- NUEVA LÓGICA DE REDONDEO INTELIGENTE ---
  private roundRentAmount(targetAmount: number, methodName: string, originalRent: number, targetPercentage: number): number {
    if (targetAmount === 0 || targetPercentage <= 0 || originalRent <= 0) return targetAmount;
    return roundRentToPaymentStep(targetAmount, methodName);
  }

  applyConfiguredIncrease(percentage: number): void {
    this.increasePercentage = percentage;
    this.calculateProjectedRent();
  }

  calculateProjectedRent() {
    const rent = this.selectedClientRentAmount || 0;
    const perc = this.increasePercentage || 0;
    let newRent = rent + (rent * (perc / 100));

    const methodName = this.getNamePaymentMethodById(this.selectedPreferredPaymentId).toLowerCase();
    
    // Aplicamos redondeo según el método
    newRent = this.roundRentAmount(newRent, methodName, rent, perc);

    // RE-CALCULAMOS el porcentaje exacto tras el redondeo usando 4 decimales
    if (rent > 0) {
      const exactPerc = ((newRent - rent) / rent) * 100;
      this.increasePercentage = parseFloat(exactPerc.toFixed(4)); 
    }

    this.projectedNewRent = newRent;
    this.updateProjectedDate();
  }

  calculatePercentageFromRent() {
    const rent = this.selectedClientRentAmount || 0;
    
    if (rent === 0) {
      this.increasePercentage = 0;
    } else {
      let newRent = this.projectedNewRent || 0;
      let perc = ((newRent - rent) / rent) * 100;
      this.increasePercentage = parseFloat(perc.toFixed(4));
    }
    
    this.updateProjectedDate();
  }

  // --- ESCENARIO A: Al terminar de editar el PORCENTAJE ---
  onIncreasePercentageBlur() {
  const rent = this.selectedClientRentAmount || 0;
  const perc = this.increasePercentage || 0; // El % que escribió el usuario
  
  let targetRent = rent + (rent * (perc / 100));
  const methodName = this.getNamePaymentMethodById(this.selectedPreferredPaymentId).toLowerCase();
  
  // Aquí pasamos el 'perc' para que la función sepa qué cumplir
  this.projectedNewRent = this.roundRentAmount(targetRent, methodName, rent, perc);
    
  // Recalculamos el % real final tras el redondeo forzado
  if (rent > 0) {
    this.increasePercentage = parseFloat((((this.projectedNewRent - rent) / rent) * 100).toFixed(4));
  }
}

  // --- ESCENARIO B: Al terminar de editar el MONTO ($) ---
  onProjectedRentBlur() {
    const rent = this.selectedClientRentAmount || 0;
    let targetRent = this.projectedNewRent || 0;

    const methodName = this.getNamePaymentMethodById(this.selectedPreferredPaymentId).toLowerCase();
    
    // Aplicamos redondeo a lo que escribió el usuario según el método
    const amountPercentage = rent > 0 ? ((targetRent - rent) / rent) * 100 : 0;
    targetRent = this.roundRentAmount(targetRent, methodName, rent, amountPercentage);
    this.projectedNewRent = targetRent; 
    
    if (rent === 0) {
      this.increasePercentage = 0;
    } else {
      const perc = ((targetRent - rent) / rent) * 100;
      this.increasePercentage = parseFloat(perc.toFixed(4));
    }
    
    this.updateProjectedDate();
  }

  confirmIncrease() {
    if (this.currentPendingIncrease) {
      // Guardamos la decisión PROVISORIAMENTE en este paso de la cola
      this.currentPendingIncrease.percentage = this.increasePercentage;
      this.currentPendingIncrease.newRentAmount = this.projectedNewRent;

      // Si hay un paso siguiente, le dejamos preparado el precio base para que no empiece de cero
      if (this.currentIncreaseStep + 1 < this.increaseQueue.length) {
        this.increaseQueue[this.currentIncreaseStep + 1].baseRent = this.projectedNewRent;
      }
    }

    // Avanzamos al siguiente paso
    this.currentIncreaseStep++;
    this.processNextIncrease();
  }

  skipIncrease() {
    this.increaseQueue = []; // Vaciamos la cola para que no pregunte más
    this.confirmedIncreases = [];
    this.paymentDto.appliedIncreases = [];
    this.paymentDto.skipFutureProjection = true;
    
    this.increaseResolved = true;
    this.showIncreaseOverlay = false;
    this.selectedClientRentAmount = this.originalBaseRentCopy; // Restauramos
    
    if (this.currentIncreaseFlow === 'advance') {
      if (!this.paymentAmountManuallyEdited) {
        this.calculateAdvancePayment();
      }
      this.showSummarySwal();
    } else {
      this.executeBackendCall();
    }
  }

  showSummarySwal() {
    const formatARS = (value: number) => {
      return new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
    };

    const scenario = this.getSurchargeScenario();
    const interestAmt = this.calculateInterestAmount();
    const isImmediate = (scenario === 'B' && this.selectedSurchargeAction === 'immediate') ||
                        (scenario === 'C' && this.applyScenarioCInterest && this.selectedSurchargeAction === 'immediate');

    let breakdown = [...this.getSummaryBreakdown()];
    if (isImmediate && interestAmt > 0) {
      breakdown.unshift({
        year: new Date().getFullYear(),
        month: new Date().getMonth() + 1,
        amount: interestAmt,
        label: 'Interés por mora (cobrado en el acto)'
      });
    }

    if (this.paymentDto.isAdvancePayment && (!this.paymentDto.amount || this.paymentDto.amount <= 0)) {
        this.paymentDto.amount = breakdown.reduce((sum, item) => sum + item.amount, 0);
    }

    let breakdownHtml = breakdown.map((item, i) => `
      <div class="flex justify-between items-center py-2.5 border-b border-gray-100 last:border-0 last:pb-0">
        <div class="flex flex-col text-left">
            <span class="text-sm font-bold text-gray-800">${item.label}</span>
            <span class="text-[11px] text-gray-500 font-medium">
                Valor del mes: ${formatARS(item.amount)}
            </span>
        </div>
        <div class="text-right">
            <span class="text-[10px] text-indigo-600 font-bold uppercase tracking-wider block leading-none mb-1">Total Saldado</span>
            <span id="swal-saldado-${i}" class="font-black text-base tabular-nums transition-colors duration-200">$0.00</span>
        </div>
      </div>
    `).join('');

    const calcObj = this.getCalculatedAmounts(this.paymentDto.amount, this.paymentDto.paymentMethodId, this.selectedPreferredPaymentId);
    let commissionHtml = '';
    if (calcObj.isSurcharge) {
        commissionHtml = `<div class="flex justify-between items-center text-sm text-orange-700 font-semibold mt-3 pt-3 border-t border-gray-200"><span>Recargo por método de pago</span><span class="font-bold">- ${formatARS(calcObj.difference)}</span></div>`;
    }

    const isPotentiallyDuplicate = this.isPotentiallyDuplicate();
    let warningBannerHtml = isPotentiallyDuplicate ? `
        <div class="payment-duplicate-notice pay-tone-orange" role="status">
          <svg class="payment-duplicate-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="m10.3 3.9-8.1 14a2 2 0 0 0 1.7 3h16.2a2 2 0 0 0 1.7-3l-8.1-14a2 2 0 0 0-3.4 0ZM12 9v4m0 4h.01"/></svg>
          <div>
            <p class="payment-duplicate-title">Posible réplica de pago</p>
            <p class="payment-duplicate-copy">El cliente está al día. Revisá el cobro antes de confirmarlo.</p>
          </div>
        </div>` : '';

    let surchargeBannerHtml = '';
    if (scenario === 'A') {
      surchargeBannerHtml = `
        <div class="pay-tone-green border border-emerald-200/80 p-3.5 mb-4 rounded-xl text-left flex items-start justify-between gap-3 shadow-2xs">
          <div>
            <h4 class="text-xs font-bold text-emerald-900 uppercase tracking-wider flex items-center gap-2">
              <span>Recargo por mora condonado</span>
              <button type="button" id="swal-edit-interest-btn-a" class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-emerald-300 text-[10px] font-bold text-emerald-800 hover:bg-emerald-100 transition-colors shadow-2xs">Modificar monto</button>
            </h4>
            <p class="text-xs text-emerald-700 mt-0.5">El recargo pendiente de <span class="font-bold">${formatARS(this.selectedPendingSurcharge)}</span> será eliminado automáticamente porque el pago se registra dentro del plazo (día ${this.getPaymentInterestRule().cutoffDay} o antes).</p>
          </div>
          <span class="pay-tone-green text-emerald-800 border border-emerald-300 px-2.5 py-1 rounded-lg text-[10px] font-semibold shrink-0">Día ≤ ${this.getPaymentInterestRule().cutoffDay}</span>
        </div>`;
    } else if (scenario === 'B') {
      surchargeBannerHtml = `
        <div class="payment-surcharge-notice pay-tone-muted border border-amber-200/80 p-4 rounded-xl mb-4 text-left shadow-2xs space-y-3">
          <div class="payment-surcharge-header flex items-start justify-between gap-3 border-b border-slate-200 pb-2.5">
            <div>
              <h4 class="text-xs font-bold text-amber-900 uppercase tracking-wider flex items-center gap-2">
                <span>Recargo por mora: ${formatARS(interestAmt)}</span>
                <button type="button" id="swal-edit-interest-btn-b" class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-amber-300 text-[10px] font-bold text-amber-800 hover:bg-amber-100 transition-colors shadow-2xs">Editar</button>
              </h4>
            </div>
            <span class="pay-tone-muted text-amber-800 border border-amber-300 px-2.5 py-1 rounded-lg text-[10px] font-semibold shrink-0">Día > ${this.getPaymentInterestRule().cutoffDay}</span>
          </div>
          <div class="space-y-2 pt-1 text-xs font-semibold text-amber-900">
            <label class="flex items-center gap-2.5 cursor-pointer p-2 rounded-lg hover:bg-amber-100/60 transition-colors">
              <input type="radio" name="swal-surcharge-action" value="next_payment" ${this.selectedSurchargeAction === 'next_payment' ? 'checked' : ''} class="text-amber-600 focus:ring-amber-500 w-4 h-4">
              <span>Cobrar en próximo pago</span>
            </label>
            <label class="flex items-center gap-2.5 cursor-pointer p-2 rounded-lg hover:bg-amber-100/60 transition-colors">
              <input type="radio" name="swal-surcharge-action" value="immediate" ${this.selectedSurchargeAction === 'immediate' ? 'checked' : ''} class="text-amber-600 focus:ring-amber-500 w-4 h-4">
              <span>Cobrar ahora</span>
            </label>
            <label class="flex items-center gap-2.5 cursor-pointer p-2 rounded-lg hover:bg-amber-100/60 transition-colors">
              <input type="radio" name="swal-surcharge-action" value="forgive" ${this.selectedSurchargeAction === 'forgive' ? 'checked' : ''} class="text-amber-600 focus:ring-amber-500 w-4 h-4">
              <span>Condonar</span>
            </label>
          </div>
        </div>`;
    } else if (scenario === 'C') {
      surchargeBannerHtml = `
        <div class="payment-surcharge-notice pay-tone-muted border border-amber-200/80 p-4 rounded-xl mb-4 text-left shadow-2xs space-y-3">
          <div class="payment-surcharge-header flex items-start justify-between gap-3 border-b border-slate-200 pb-2.5">
            <div>
              <h4 class="text-xs font-bold text-amber-900 uppercase tracking-wider flex items-center gap-2">
                <span>Intereses por mora: ${formatARS(interestAmt)}</span>
                <button type="button" id="swal-edit-interest-btn-c" class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-amber-300 text-[10px] font-bold text-amber-800 hover:bg-amber-100 transition-colors shadow-2xs">Editar</button>
              </h4>
            </div>
            <label class="flex items-center gap-2 cursor-pointer shrink-0 pt-1">
              <input type="checkbox" id="swal-apply-scenario-c" ${this.applyScenarioCInterest ? 'checked' : ''} class="rounded text-amber-600 focus:ring-amber-500 w-4 h-4">
              <span class="text-xs font-bold text-amber-900">Aplicar</span>
            </label>
          </div>
          <div id="swal-scenario-c-options" class="space-y-2 pt-1 text-xs font-semibold text-amber-900 ${!this.applyScenarioCInterest ? 'hidden' : ''}">
            <label class="flex items-center gap-2.5 cursor-pointer p-2 rounded-lg hover:bg-amber-100/60 transition-colors">
              <input type="radio" name="swal-surcharge-action-c" value="next_payment" ${this.selectedSurchargeAction === 'next_payment' ? 'checked' : ''} class="text-amber-600 focus:ring-amber-500 w-4 h-4">
              <span>Cobrar en próximo pago</span>
            </label>
            <label class="flex items-center gap-2.5 cursor-pointer p-2 rounded-lg hover:bg-amber-100/60 transition-colors">
              <input type="radio" name="swal-surcharge-action-c" value="immediate" ${this.selectedSurchargeAction === 'immediate' ? 'checked' : ''} class="text-amber-600 focus:ring-amber-500 w-4 h-4">
              <span>Cobrar ahora</span>
            </label>
          </div>
        </div>`;
    }

    let moneyBoxesHtml = '';
    if (this.paymentDto.isAdvancePayment || isImmediate) {
        const displayTotalEntered = this.paymentDto.amount + (isImmediate ? interestAmt : 0);
        moneyBoxesHtml = `
          <div class="pay-tone-blue border border-indigo-200/80 p-4 rounded-xl mb-4 text-left shadow-2xs">
            <label class="block text-xs font-bold text-indigo-900 uppercase tracking-wider mb-2">
              ${isImmediate ? 'Dinero entregado por el cliente (Modificable si paga de más o menos)' : 'Dinero entregado por el cliente'}
            </label>
            <div class="relative">
              <span class="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-500 font-bold text-lg">$</span>
              <input id="swal-custom-amount" type="text" value="${this.formatARSInput(displayTotalEntered)}" 
                     class="w-full pl-8 pr-4 py-2.5 rounded-xl border border-indigo-300 font-bold text-xl text-gray-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white shadow-xs">
            </div>
            <p class="text-xs text-indigo-700/80 mt-1.5 font-medium">
              ${isImmediate ? 'Modificá este valor si el cliente entregó una suma diferente; la deuda neta y la cascada de abonos se recalculan automáticamente.' : 'Modificá este valor si el cliente entregó una suma diferente; la cascada de abonos se recalcula automáticamente.'}
            </p>
          </div>
        `;
    }

    const clientName = this.selectedClientName || 'Cliente';
    const clientNumber = this.selectedClientIdentifier || '';
    const methodName = this.getNamePaymentMethodById(this.paymentDto.paymentMethodId);

    Swal.fire({
      html: `
        <div class="text-left space-y-4">
          <!-- Shared summary header spacing -->
          <div class="payment-summary-header flex items-center justify-between border-b border-gray-100">
            <div class="flex items-center gap-3">
              <div class="w-11 h-11 rounded-xl pay-tone-blue border border-indigo-100 flex items-center justify-center text-indigo-600 shadow-2xs shrink-0">
                <svg class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
              </div>
              <div>
                <h3 class="text-lg font-bold text-gray-900 leading-tight">Resumen de Cobranza</h3>
                <p class="text-xs text-gray-500 font-medium mt-0.5">Confirmá los datos antes de registrar el ingreso</p>
              </div>
            </div>
          </div>

          ${warningBannerHtml}
          ${surchargeBannerHtml}
          ${moneyBoxesHtml}

          <!-- Tarjetas KPI (Dinero Cobrado vs Deuda Neta Cancelada) -->
          ${(!calcObj.isSurcharge && !calcObj.isDiscount) ? `
          <div class="my-4 p-3.5 rounded-xl pay-tone-blue border border-slate-200/80 shadow-2xs flex items-center justify-between gap-3">
            <div class="flex items-center gap-2.5">
              <div class="w-8 h-8 rounded-lg pay-tone-blue text-indigo-700 flex items-center justify-center shrink-0 shadow-2xs">
                <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
              </div>
              <div>
                <span class="text-xs font-bold text-slate-800 tracking-wide block leading-tight">Total Cobrado & Acreditado</span>
                <span class="text-[10px] text-slate-500 font-medium block mt-0.5 leading-tight">Sin recargos ni descuentos del método</span>
              </div>
            </div>
            <span id="swal-cobrado-display" class="text-lg font-black text-slate-900 tabular-nums shrink-0">${formatARS(calcObj.amountEntered + (isImmediate ? interestAmt : 0))}</span>
            <span id="swal-debt-display" class="hidden">${formatARS(calcObj.equivalentDebtPaid + (isImmediate ? interestAmt : 0))}</span>
          </div>
          ` : `
          <div class="grid grid-cols-2 gap-3 my-4">
            <div class="p-3 rounded-xl pay-tone-neutral border border-slate-200/80 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
              <div>
                <span class="text-[10px] font-bold text-slate-500 uppercase tracking-wider block leading-tight">Dinero Cobrado</span>
                <span class="text-[10px] text-slate-400 font-medium block leading-tight">Ingreso bruto a caja</span>
              </div>
              <span id="swal-cobrado-display" class="text-base sm:text-lg font-black text-slate-900 tabular-nums self-end sm:self-auto">${formatARS(calcObj.amountEntered + (isImmediate ? interestAmt : 0))}</span>
            </div>
            <div class="p-3 rounded-xl ${calcObj.isDiscount ? 'pay-tone-green border-emerald-200/80' : 'pay-tone-blue border-indigo-200/80'} shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
              <div>
                <span class="text-[10px] font-bold ${calcObj.isDiscount ? 'text-emerald-700' : 'text-indigo-700'} uppercase tracking-wider block leading-tight">Deuda Cancelada</span>
                <span class="text-[10px] ${calcObj.isDiscount ? 'text-emerald-600' : 'text-indigo-600'} font-medium block leading-tight">Acreditación neta</span>
              </div>
              <span id="swal-debt-display" class="text-base sm:text-lg font-black ${calcObj.isDiscount ? 'text-emerald-900' : 'text-indigo-900'} tabular-nums self-end sm:self-auto">${formatARS(calcObj.equivalentDebtPaid + (isImmediate ? interestAmt : 0))}</span>
            </div>
          </div>
          `}

          <!-- Cascada de Pagos -->
          <div class="p-4 rounded-xl border border-gray-200/80 bg-white shadow-2xs">
            <div class="text-[11px] font-bold text-gray-400 mb-3 uppercase tracking-wider border-b border-gray-100 pb-2 flex items-center justify-between">
              <span>Desglose por período</span>
              <span>Acreditación</span>
            </div>
            <div class="space-y-2">
              ${breakdownHtml}
            </div>
            ${commissionHtml}
          </div>
        </div>
      `,
      showCancelButton: true,
      confirmButtonText: 'Confirmar Transacción',
      cancelButtonText: 'Cancelar',
      buttonsStyling: false,
      width: '640px',
      customClass: { 
          confirmButton: 'bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-sm px-6 py-3 rounded-xl shadow-xs transition-all duration-150 mx-2 active:scale-95', 
          cancelButton: 'bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold text-sm px-6 py-3 rounded-xl transition-all duration-150 active:scale-95', 
          popup: 'payment-flow-popup payment-summary-popup'
      },
      didOpen: () => {
          if (scenario === 'B') {
            const radios = document.querySelectorAll('input[name="swal-surcharge-action"]');
            radios.forEach(radio => {
              radio.addEventListener('change', (e: any) => {
                if (e.target.checked) {
                  this.selectedSurchargeAction = e.target.value;
                  Swal.close();
                  setTimeout(() => this.showSummarySwal(), 0);
                }
              });
            });
          } else if (scenario === 'C') {
            const chk = document.getElementById('swal-apply-scenario-c') as HTMLInputElement;
            if (chk) {
              chk.addEventListener('change', (e: any) => {
                this.applyScenarioCInterest = e.target.checked;
                Swal.close();
                setTimeout(() => this.showSummarySwal(), 0);
              });
            }
            const radiosC = document.querySelectorAll('input[name="swal-surcharge-action-c"]');
            radiosC.forEach(radio => {
              radio.addEventListener('change', (e: any) => {
                if (e.target.checked) {
                  this.selectedSurchargeAction = e.target.value;
                  Swal.close();
                  setTimeout(() => this.showSummarySwal(), 0);
                }
              });
            });
          }

          const editBtnA = document.getElementById('swal-edit-interest-btn-a');
          const editBtnB = document.getElementById('swal-edit-interest-btn-b');
          const editBtnC = document.getElementById('swal-edit-interest-btn-c');
          const handleEdit = () => { this.modifyInterestAmount(true); };
          if (editBtnA) editBtnA.addEventListener('click', handleEdit);
          if (editBtnB) editBtnB.addEventListener('click', handleEdit);
          if (editBtnC) editBtnC.addEventListener('click', handleEdit);

          // --- FUNCIÓN DE CASCADA EN TIEMPO REAL ---
          const updateCascada = (rawInputValue: number) => {
              const calc = this.getCalculatedAmounts(rawInputValue, this.paymentDto.paymentMethodId, this.selectedPreferredPaymentId);

              // Cuando el interés se cobra en el acto (isImmediate), el primer ítem del breakdown
              // ES la fila de interés. Esa fila ya está cubierta por el recargo cobrado, por lo
              // que se muestra siempre como saldada en su totalidad (interestAmt). El dinero base
              // (equivalentDebtPaid) se distribuye SÓLO sobre las filas de meses de alquiler.
              let startIndex = 0;
              if (isImmediate && interestAmt > 0 && breakdown.length > 0) {
                  const el0 = document.getElementById('swal-saldado-0');
                  if (el0) {
                      el0.innerText = formatARS(interestAmt);
                      el0.classList.add('text-green-600');
                      el0.classList.remove('text-orange-500', 'text-gray-400');
                  }
                  startIndex = 1;
              }

              let moneyRemaining = calc.equivalentDebtPaid;

              // Actualizamos cada mes de alquiler (omitiendo la fila de interés ya saldada)
              breakdown.forEach((item, i) => {
                  if (i < startIndex) return; // ya renderizada arriba
                  let applied = Math.min(moneyRemaining, item.amount);
                  moneyRemaining -= applied;
                  moneyRemaining = Math.max(0, moneyRemaining);

                  const el = document.getElementById(`swal-saldado-${i}`);
                  if (el) {
                      el.innerText = formatARS(applied);
                      
                      // Cambio de color visual si queda debiendo o salda completo
                      if (applied < item.amount) {
                          el.classList.add('text-orange-500');
                          el.classList.remove('text-green-600', 'text-gray-400');
                      } else if (applied === 0) {
                          el.classList.add('text-gray-400');
                          el.classList.remove('text-green-600', 'text-orange-500');
                      } else {
                          el.classList.add('text-green-600');
                          el.classList.remove('text-orange-500', 'text-gray-400');
                      }
                  }
              });

              // Actualizamos los totales en tiempo real
              const cobradoDisplay = document.getElementById('swal-cobrado-display');
              if (cobradoDisplay) cobradoDisplay.innerText = formatARS(calc.amountEntered + (isImmediate ? interestAmt : 0));
              const debtDisplay = document.getElementById('swal-debt-display');
              if (debtDisplay) debtDisplay.innerText = formatARS(calc.equivalentDebtPaid + (isImmediate ? interestAmt : 0));
          };

          // Inicializamos la vista
          updateCascada(this.paymentDto.amount);

          // Escuchamos los cambios del usuario si existe el input
          const input = document.getElementById('swal-custom-amount') as HTMLInputElement;
          if (input) {
              this.attachCurrencyFormatListener(input, (newTotalValue: number) => {
                  const baseVal = Math.max(0, newTotalValue - (isImmediate ? interestAmt : 0));
                  updateCascada(baseVal);
              });
          }
      },
      preConfirm: () => {
          const input = document.getElementById('swal-custom-amount') as HTMLInputElement;
          if (input && input.value) {
              const cleanVal = input.value.replace(/\./g, '').replace(',', '.');
              const parsed = parseFloat(cleanVal);
              if (!isNaN(parsed)) {
                  return Math.max(0, parsed - (isImmediate ? interestAmt : 0));
              }
          }
          return this.paymentDto.amount;
      }
    }).then((result) => {
      if (result.isConfirmed) {
        this.paymentDto.amount = result.value;
        this.onAmountChange(this.paymentDto.amount);
        this.executeBackendCall();
      } else if ((result.dismiss as any) === Swal.DismissReason.cancel || result.dismiss === 'cancel') {
        // Solo limpiamos el estado si el usuario presionó CANCELAR explícitamente.
        // Si el modal se cerró programáticamente (Swal.close()) por cambio de radio/checkbox,
        // NO debemos limpiar los aumentos ya confirmados ni la cola.
        this.paymentDto.appliedIncreases = [];
        this.increaseQueue = [];
        this.confirmedIncreases = [];
        this.paymentDto.skipFutureProjection = false;
        this.increaseResolved = false;
        this.selectedClientRentAmount = this.originalBaseRentCopy;
        
        if(this.paymentDto.isAdvancePayment) this.calculateAdvancePayment();
      }
    });
  }

  async executeBackendCall() {
    if (this.isSubmittingPayment) {
      return;
    }

    if (this.paymentCollision) {
      this.showPaymentCollisionAlert(this.paymentCollision);
      return;
    }

    this.isSubmittingPayment = true;
    if (!this.offlineService.isOnline) {
      try {
        if (!await this.monthlyInterestService.loadCachedRules()) throw new Error('Este respaldo no incluye las reglas mensuales de intereses. Descargá uno actualizado antes de cobrar sin conexión.');
        if (this.paymentDto.isAdvancePayment || this.paymentDto.newRentAmount || this.paymentDto.appliedIncreases?.length) throw new Error('Los adelantos y aumentos requieren conexión. El formulario se conserva.');
      } catch (error) {
        this.isSubmittingPayment = false;
        await Swal.fire({ icon: 'error', title: 'No se guardó el cobro', text: error instanceof Error ? error.message : 'No se pudo leer el respaldo local.' });
        return;
      }
    }
    if (this.offlineService.isOnline && !(await this.ensurePaymentStateToken())) {
      this.isSubmittingPayment = false;
      return;
    }

    const calc = this.getCalculatedAmounts(this.paymentDto.amount, this.paymentDto.paymentMethodId, this.selectedPreferredPaymentId);
    const localDate = this.paymentDto.date;
    const adjustedDate = new Date(localDate.getTime() - (localDate.getTimezoneOffset() * 60000));

    const scenario = this.getSurchargeScenario();
    let action: string | undefined = undefined;
    let amount: number | undefined = undefined;

    if (scenario === 'A') {
      action = 'forgive';
      amount = this.selectedPendingSurcharge;
    } else if (scenario === 'B') {
      action = this.selectedSurchargeAction;
      amount = this.calculateInterestAmount();
    } else if (scenario === 'C') {
      if (this.applyScenarioCInterest) {
        action = this.selectedSurchargeAction;
        amount = this.calculateInterestAmount();
      } else {
        action = 'forgive';
        amount = 0;
      }
    }

    const payloadToSave: CreatePaymentDTO = {
      ...this.paymentDto,
      date: adjustedDate, 
      amount: calc.amountEntered + ((action === 'immediate') ? (amount ?? 0) : 0), 
      commissionAmount: calc.isSurcharge ? calc.difference : (calc.isDiscount ? -calc.difference : 0),
      commissionConcept: calc.isSurcharge 
          ? `Recargo por pago en ${this.getNamePaymentMethodById(this.paymentDto.paymentMethodId)} (${calc.selectedCommission}%)`
          : (calc.isDiscount ? `Bonificación por pago en ${this.getNamePaymentMethodById(this.paymentDto.paymentMethodId)} (${calc.selectedCommission}%)` : ''),
      surchargeAction: action,
      surchargeAmount: amount,
      surchargeAmountWasOverridden: this.surchargeAmountWasOverridden
    };

    const targetReturnUrl = this.returnToUrl;
    this.returnToUrl = null;

    // --- OFFLINE MODE: Queue the payment locally ---
    if (!this.offlineService.isOnline) {
      try {
      const clientName = this.getClientNameById(payloadToSave.clientId);
      const pmName = this.getNamePaymentMethodById(payloadToSave.paymentMethodId);
      await this.syncService.queuePayment({
        localId: uuidv4(),
        clientId: payloadToSave.clientId,
        clientName,
        paymentMethodId: payloadToSave.paymentMethodId,
        paymentMethodName: pmName,
        movementType: payloadToSave.movementType,
        concept: payloadToSave.concept ?? '',
        amount: payloadToSave.amount,
        date: (payloadToSave.date instanceof Date ? payloadToSave.date : new Date(payloadToSave.date)).toISOString(),
        isAdvancePayment: payloadToSave.isAdvancePayment,
        advanceMonths: payloadToSave.advanceMonths,
        commissionAmount: payloadToSave.commissionAmount,
        commissionConcept: payloadToSave.commissionConcept,
        skipFutureProjection: true,
        surchargeAction: payloadToSave.surchargeAction,
        surchargeAmount: payloadToSave.surchargeAmount,
        surchargeAmountWasOverridden: payloadToSave.surchargeAmountWasOverridden,
        expectedPaymentStateToken: payloadToSave.expectedPaymentStateToken
      });

      await Swal.fire({
        title: '💾 Pago guardado localmente',
        text: `Se guardó $${payloadToSave.amount.toLocaleString('es-AR')} para ${clientName} en este navegador. Consultalo en Cobros locales. Se conciliará al volver la conexión; el saldo del respaldo todavía no cambia.`,
        icon: 'info',
        confirmButtonColor: '#2563eb',
        confirmButtonText: 'Entendido'
      });
      this.closeClientModal();
      } catch (error) {
        this.returnToUrl = targetReturnUrl;
        await Swal.fire({ icon: 'error', title: 'No se guardó el cobro', text: error instanceof Error ? error.message : 'No hay espacio o el navegador bloqueó el almacenamiento. El formulario se conserva.' });
      } finally { this.isSubmittingPayment = false; }
      return;
    }

    // --- ONLINE MODE: Send to API as usual ---
    this.paymentService.CreatePayment(payloadToSave).subscribe({
      next: (response: any) => {
        this.isSubmittingPayment = false;
        const registeredConcept = response?.concept || payloadToSave.concept || 'SERVICIO DE BAULERAS';
        const recalculatedSurcharge = Number(response?.surchargeAmount ?? 0);
        const successText = response?.surchargeAction === 'next_payment' && recalculatedSurcharge > 0
          ? `El pago se registró correctamente. Se registró un débito de intereses de ${new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(recalculatedSurcharge)} para el próximo mes. ¿Deseas generar el recibo de pago?`
          : 'El pago se registró correctamente. ¿Deseas generar el recibo de pago?';
        Swal.fire({
          title: '¡Pago registrado!',
          text: successText,
          icon: 'success',
          showCancelButton: true,
          confirmButtonColor: '#2563eb',
          cancelButtonColor: '#6B7280',
          confirmButtonText: 'Sí, generar recibo',
          cancelButtonText: 'No, cerrar'
        }).then((result) => {
          this.closeClientModal();
          setTimeout(() => {
            this.loadClients();
            this.loadPayments();
          }, 100);

          if (result.isConfirmed) {
            this.pendingReturnUrl = targetReturnUrl;
            this.pendingReturnClientId = payloadToSave.clientId;
            this.openReceiptModalFromNewPayment({
              clientId: payloadToSave.clientId,
              clientName: this.getClientNameById(payloadToSave.clientId),
              paymentIdentifier: this.getClientIdentifierById(payloadToSave.clientId),
              amount: payloadToSave.amount,
              paymentDate: payloadToSave.date,
              concept: registeredConcept,
              lines: response?.receiptLines
            });
          } else {
            if (targetReturnUrl) {
              this.navigateToReturn(targetReturnUrl);
            }
          }
        });
      },
      error: (err) => {
        this.isSubmittingPayment = false;
        if (err?.paymentDecisionCancelled) {
          this.returnToUrl = targetReturnUrl;
          return;
        }
        console.error('Error al guardar payment:', err);
        if (err?.status === 409) {
          this.handlePaymentConflictResponse(err);
          return;
        }
        Swal.fire({ title: 'Error', text: 'Hubo un problema al registrar la transacción en la base de datos.', icon: 'error', confirmButtonColor: '#2563eb' });
      }
    });
  }

  openReceiptModal(item: DetailedPaymentView) {
    this.openReceiptModalFromNewPayment({
      clientId: Number(item.clientId ?? this.findPaymentClient(item)?.id ?? 0),
      clientName: item.clientName ?? '',
      paymentIdentifier: String(item.paymentIdentifier),
      amount: item.amount,
      paymentDate: new Date(item.paymentDate),
      concept: item.concept ?? 'SERVICIO DE BAULERAS'
    });
  }

  recalculateTotalAmount() {
    this.receiptTotalAmountCustom = this.receiptConcepts.reduce((acc, curr) => acc + (Number(curr.amount) || 0), 0);
  }

  openReceiptModalFromNewPayment(info: { clientId: number, clientName: string, paymentIdentifier: string, amount: number, paymentDate: Date, concept: string, lines?: PaymentConceptLine[] }) {
    this.receiptPaymentInfo = {
      clientId: info.clientId,
      clientName: info.clientName,
      paymentIdentifier: info.paymentIdentifier,
      amount: info.amount,
      paymentDate: info.paymentDate
    };

    const dt = new Date(info.paymentDate);
    const y = dt.getFullYear();
    const m = (dt.getMonth() + 1).toString().padStart(2, '0');
    const d = dt.getDate().toString().padStart(2, '0');
    this.receiptDateStr = `${y}-${m}-${d}`;

    this.receiptConcepts = buildReceiptLines(info.concept, info.amount, info.lines);
    this.recalculateTotalAmount();
    this.resetReceiptDelivery();
    this.showReceiptModal = true;
  }

  closeReceiptModal() {
    if (this.isSendingReceipt) return;
    this.showReceiptModal = false;
    this.receiptPaymentInfo = null;
    this.receiptConcepts = [];
    this.receiptDateStr = '';
    this.resetReceiptDelivery();
    
    if (this.pendingReturnUrl) {
      const url = this.pendingReturnUrl;
      const clientId = this.pendingReturnClientId;
      this.pendingReturnUrl = null;
      this.pendingReturnClientId = null;
      this.navigateToReturn(url);
    }
  }

  async confirmGenerateReceipt() {
    if (!this.receiptPaymentInfo) return;
    if (!this.receiptDateStr) {
      Swal.fire('Atención', 'Seleccioná la fecha del recibo.', 'warning');
      return;
    }
    if (this.receiptConcepts.some(c => !c.description.trim())) {
      Swal.fire('Atención', 'Todas las descripciones deben estar completas.', 'warning');
      return;
    }

    const [year, month, day] = this.receiptDateStr.split('-');
    const finalReceiptDate = `${day}/${month}/${year}`;
    const receiptData = {
      date: finalReceiptDate, 
      clientNumber: this.receiptPaymentInfo.paymentIdentifier ?? 0,
      clientName: this.receiptPaymentInfo.clientName ?? "",
      concepts: this.receiptConcepts,
      totalAmount: this.receiptTotalAmountCustom
    };

    if (!this.hasReceiptDeliveryConfigured) {
      await this.pdfGeneratorService.generateBauleraReceipt(receiptData);
      this.closeReceiptModal();
      return;
    }

    this.isSendingReceipt = true;
    try {
      const receiptPeriod = this.getReceiptPeriod();
      const fileName = this.buildReceiptFileName(receiptPeriod, this.receiptPaymentInfo.clientName);
      const blob = await this.pdfGeneratorService.generateBauleraReceiptForDelivery(receiptData);
      const file = new File([blob], fileName, { type: 'application/pdf' });
      const result = await firstValueFrom(this.communicationService.sendReceipt(
        this.receiptPaymentInfo.clientName,
        receiptPeriod,
        this.receiptDeliveryConfig.emails,
        file
      ));
      await this.handleReceiptDeliveryResult(result);
    } catch (error: any) {
      const message = error?.error?.message || error?.message || 'No se pudo enviar el comprobante.';
      await Swal.fire({
        title: 'El recibo se generó, pero no se pudo enviar',
        text: message,
        icon: 'error',
        confirmButtonColor: '#2563eb'
      });
    } finally {
      this.isSendingReceipt = false;
    }
  }

  get hasReceiptDeliveryConfigured(): boolean {
    return this.receiptDeliveryConfig.emails.length > 0;
  }

  get receiptDeliveryDestinationCount(): number {
    return this.receiptDeliveryConfig.emails.length;
  }

  async openReceiptDeliveryModal(): Promise<void> {
    if (!this.receiptPaymentInfo) return;

    this.showReceiptDeliveryModal = true;
    this.receiptDeliveryLoading = true;
    this.receiptDeliveryError = '';
    this.temporaryReceiptEmail = '';

    try {
      const detail = await firstValueFrom(this.clientService.getClientDetailById(this.receiptPaymentInfo.clientId));
      this.receiptEmailOptions = this.mergeReceiptDestinations(
        detail.email ?? [],
        this.receiptDeliveryConfig.emails
      );
    } catch {
      this.receiptEmailOptions = this.mergeReceiptDestinations([], this.receiptDeliveryConfig.emails);
      this.receiptDeliveryError = 'No se pudieron cargar los contactos del cliente. Podés agregar destinatarios temporales.';
    } finally {
      this.receiptDeliveryLoading = false;
    }
  }

  closeReceiptDeliveryModal(): void {
    if (this.receiptDeliveryLoading) return;
    this.showReceiptDeliveryModal = false;
    this.receiptDeliveryError = '';
  }

  addTemporaryReceiptEmail(): void {
    const email = this.temporaryReceiptEmail.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      this.receiptDeliveryError = 'Ingresá un email válido.';
      return;
    }
    this.addTemporaryReceiptDestination(this.receiptEmailOptions, email);
    this.temporaryReceiptEmail = '';
    this.receiptDeliveryError = '';
  }

  removeTemporaryReceiptDestination(options: ReceiptDestinationOption[], index: number): void {
    if (options[index]?.temporary) options.splice(index, 1);
  }

  saveReceiptDeliveryConfig(): void {
    this.receiptDeliveryConfig = {
      emails: this.receiptEmailOptions.filter(option => option.selected).map(option => option.value)
    };
    this.showReceiptDeliveryModal = false;
    this.receiptDeliveryError = '';
  }

  private mergeReceiptDestinations(existing: string[], selected: string[]): ReceiptDestinationOption[] {
    const cleanExisting = existing.map(value => value?.trim()).filter((value): value is string => !!value);
    const all = [...cleanExisting];
    selected.forEach(value => {
      if (!all.some(item => item.toLocaleLowerCase() === value.toLocaleLowerCase())) all.push(value);
    });
    return all
      .filter((value, index) => all.findIndex(item => item.toLocaleLowerCase() === value.toLocaleLowerCase()) === index)
      .map(value => ({
        value,
        selected: selected.some(item => item.toLocaleLowerCase() === value.toLocaleLowerCase()),
        temporary: !cleanExisting.some(item => item.toLocaleLowerCase() === value.toLocaleLowerCase())
      }));
  }

  private addTemporaryReceiptDestination(options: ReceiptDestinationOption[], value: string): void {
    const normalized = value.toLocaleLowerCase();
    const existing = options.find(option =>
      option.value.toLocaleLowerCase() === normalized
    );
    if (existing) {
      existing.selected = true;
      return;
    }
    options.push({ value, selected: true, temporary: true });
  }

  private resetReceiptDelivery(): void {
    this.showReceiptDeliveryModal = false;
    this.receiptDeliveryLoading = false;
    this.receiptDeliveryError = '';
    this.receiptEmailOptions = [];
    this.temporaryReceiptEmail = '';
    this.receiptDeliveryConfig = { emails: [] };
  }

  private getReceiptPeriod(): string {
    const [year, month] = this.receiptDateStr.split('-').map(Number);
    const monthNames = [
      'ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO',
      'JULIO', 'AGOSTO', 'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'
    ];
    return `${monthNames[month - 1]} ${year}`;
  }

  private buildReceiptFileName(period: string, clientName: string): string {
    const safeName = `Comprobante ${period} ${clientName}`
      .replace(/[\\/:*?"<>|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return `${safeName}.pdf`;
  }

  private async handleReceiptDeliveryResult(result: ReceiptDeliveryResult): Promise<void> {
    if (result.failedCount === 0) {
      this.isSendingReceipt = false;
      this.closeReceiptModal();
      await Swal.fire({
        title: 'Recibo generado y enviado',
        text: `Se entregó ${result.fileName} a ${result.successfulCount} destinatario${result.successfulCount === 1 ? '' : 's'}.`,
        icon: 'success',
        confirmButtonColor: '#2563eb'
      });
      return;
    }

    const failedAttempts = result.attempts.filter(attempt => !attempt.success);
    this.receiptDeliveryConfig = {
      emails: failedAttempts.filter(attempt => attempt.channel === 'email').map(attempt => attempt.recipient)
    };
    const failedRecipients = failedAttempts.map(attempt => `${attempt.recipient}: ${attempt.error || 'error de envío'}`).join('\n');
    await Swal.fire({
      title: result.successfulCount > 0 ? 'Envío completado parcialmente' : 'No se pudo enviar el recibo',
      text: `${result.successfulCount} enviados, ${result.failedCount} fallidos.\n\n${failedRecipients}`,
      icon: result.successfulCount > 0 ? 'warning' : 'error',
      confirmButtonColor: '#2563eb',
      confirmButtonText: 'Revisar destinatarios'
    });
  }

  addReceiptConcept() {
    this.receiptConcepts.push({ description: '', amount: 0 });
    this.recalculateTotalAmount();
  }

  removeReceiptConcept(index: number) {
    if (this.receiptConcepts.length > 1) {
      this.receiptConcepts.splice(index, 1);
      this.recalculateTotalAmount();
    }
  }

  get receiptTotalAmount(): number {
    return this.receiptConcepts.reduce((acc, curr) => acc + (curr.amount || 0), 0);
  }

  closeIncreaseModal(): void {
    if (this.isSubmittingPayment) return;
    this.showIncreaseOverlay = false;
    this.currentIncreaseFlow = 'none';
    this.increaseResolved = false;
    this.selectedClientRentAmount = this.originalBaseRentCopy;
    this.currentIncreaseStep = 0;
    this.increaseQueue = [];
    this.confirmedIncreases = [];
    this.currentPendingIncrease = null;
    this.paymentDto.appliedIncreases = [];
    this.paymentDto.skipFutureProjection = false;
  }

  goBackFromIncrease() {
    if (this.currentIncreaseStep > 0) {
      // Si estamos en la Etapa 2 o superior, retrocedemos una etapa
      this.currentIncreaseStep--;
      this.processNextIncrease();
    } else {
      // Si estamos en la Etapa 1, cerramos el modal cancelando el flujo
      this.showIncreaseOverlay = false;
      this.currentIncreaseFlow = 'none';
      this.increaseResolved = false;
      this.selectedClientRentAmount = this.originalBaseRentCopy;
    }
  }
  openSelectedClientDetails(): void {
    if (this.selectedClientId > 0) {
      this.clientService.getClientDetailById(this.selectedClientId).subscribe(client => {
        const url = this.router.serializeUrl(this.router.createUrlTree(['/clients'], { queryParams: { clientId: client.id } }));
        window.open(url, '_blank');
      });
    }
  }
}
