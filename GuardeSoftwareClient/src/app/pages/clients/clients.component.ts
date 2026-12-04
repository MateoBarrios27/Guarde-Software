import { isTableViewAtBottom, toggleTableScroll } from '../../shared/utils/table-scroll.util';
import { ClientAmountColumn, displayedAmount, orderByProjectedAmount, projectableSortColumn, sumDisplayedAmounts } from './client-projection.util';
import { ClientProjectedNextMonthItem, ClientProjectedNextMonthResult } from '../../core/dtos/client/ClientProjectedNextMonthDto';
import { AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, HostListener, NgZone, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { CommonModule, CurrencyPipe, Location } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { NgxPaginationModule } from 'ngx-pagination';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { PhonePipe } from '../../shared/pipes/phone.pipe';
import { CreateClientModalComponent } from '../../shared/components/create-client-modal/create-client-modal.component';

// --- Modelos y Servicios para la TABLA ---
import { TableClient } from '../../core/dtos/client/TableClientDto';
import { GetClientsRequest } from '../../core/dtos/client/GetClientsRequest';
import { ClientDepartureProportionalPreview, ClientService, ReactivationBalanceDecision } from '../../core/services/client-service/client.service';
import { ClientDetailDTO } from '../../core/dtos/client/ClientDetailDTO';

import { Subject, Observable, firstValueFrom, Subscription } from 'rxjs';
import { debounceTime } from 'rxjs/operators';
import { ClientDetailModalComponent } from "../../shared/components/client-detail-modal/client-detail-modal.component";
import { ClientStatisticsDto } from '../../core/dtos/statistics/ClientStatisticsDto';
import { StatisticsService } from '../../core/services/statics-service/statics-service.service';
import { ɵɵDir } from "@angular/cdk/scrolling";
import { Warehouse } from '../../core/models/warehouse';
import { WarehouseService } from '../../core/services/warehouse-service/warehouse.service';
import { Router, ActivatedRoute, NavigationStart } from '@angular/router';
import { BillingType } from '../../core/models/billing-type.model';
import { BillingTypeService } from '../../core/services/billingType-service/billing-type.service';
import { PaymentMethod } from '../../core/models/payment-method';
import { PaymentMethodService } from '../../core/services/paymentMethod-service/payment-method.service';
import { LockerTypeService } from '../../core/services/lockerType-service/locker-type.service';
import { OfflineService } from '../../core/services/offline-service/offline.service';
import { CachedClient, IndexedDbService } from '../../core/services/offline-service/indexed-db.service';
import Swal from '../../shared/services/ui-alert.service';
import { ToastNotificationComponent } from '../../shared/components/toast-notification/toast-notification.component';
import { DataRefreshService } from '../../core/services/data-refresh-service/data-refresh.service';
import { AuthService } from '../../core/services/auth-service/auth.service';
import { ClientReactivationModalComponent, ClientReactivationPrepared } from '../../shared/components/client-reactivation-modal/client-reactivation-modal.component';
import { CurrencyFormatDirective } from '../../shared/directives/currency-format.directive';
import { OutsideEventsDirective } from '../../shared/directives/outside-events.directive';
import { SuspendViewDirective } from '../../shared/directives/suspend-view.directive';

type FilterTagState = 'none' | 'include' | 'exclude';
type FilterTagGroup = 'warehouse' | 'quick' | 'billing' | 'paymentMethod' | 'iva' | 'lockerType' | 'paymentDay' | 'arrears';

@Component({
  selector: 'app-clients',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    IconComponent,
    NgxPaginationModule,
    CreateClientModalComponent,
    ClientDetailModalComponent,
    ToastNotificationComponent,
    CurrencyFormatDirective,
    ClientReactivationModalComponent,
    OutsideEventsDirective,
    SuspendViewDirective
  ],
  templateUrl: './clients.component.html',
  styleUrl: './clients.component.css',
  host: {
    class: 'block w-full min-w-0'
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ClientsComponent implements OnInit, AfterViewInit, OnDestroy {

  // --- Table properties ---
  public activeTab: 'clientes' | 'pagos' = 'clientes';
  public clientes: TableClient[] = [];
  public totalClientes = 0;
  public isLoading = true;
  public estadisticas: ClientStatisticsDto = {
    total: 0,
    alDia: 0,
    morosos: 0,
    pendientes: 0,
    dadosBaja: 0,
  };
  public searchClientes = '';
  // Orden de las tarjetas: pagaron, no pagaron y, al final, morosos.
  public readonly clientStatisticCards = [
    { key: 'alDia', label: 'Ya pagaron', withMonth: true, icon: 'check-circle', tone: 'paid', description: 'Sin nivel de morosidad y con el mes actual contemplado como pagado.' },
    { key: 'pendientes', label: 'No pagaron', withMonth: true, icon: 'clock', tone: 'pending', description: 'Sin nivel de morosidad y con el mes actual pendiente de pago.' },
    { key: 'morosos', label: 'Morosos', withMonth: false, icon: 'alert-triangle', tone: 'overdue', description: 'Clientes con nivel de morosidad 1, 2 o 3. No se incluyen en los otros dos grupos.' },
  ] as const;

  private readonly argentinaMonthFormat = new Intl.DateTimeFormat('es-AR', {
    timeZone: 'America/Argentina/Buenos_Aires',
    month: 'long',
  });

  /** Mes en curso en Argentina (el mismo con el que se clasifica a los clientes), ej. «Noviembre». */
  public get statisticsMonthName(): string {
    const name = this.argentinaMonthFormat.format(new Date());
    return name.charAt(0).toUpperCase() + name.slice(1);
  }

  public getClientStatisticLabel(stat: { label: string; withMonth: boolean }): string {
    return stat.withMonth ? `${stat.label} ${this.statisticsMonthName}` : stat.label;
  }

  public getClientStatisticPercentage(count: number): number {
    return this.estadisticas.total > 0 ? count / this.estadisticas.total * 100 : 0;
  }
  private searchSubject = new Subject<string>();
  private clientLoadSequence = 0;
  public filterEstadoClientes = 'Todos';
  public showInactivos = false;
  public currentPageClientes = 1;
  public itemsPerPageClientes = 10000;
  // public itemsPerPageOptions = [50, 100, 200, 400];
  public sortFieldClientes = 'PaymentIdentifier';
  public sortDirectionClientes: 'asc' | 'desc' = 'asc';
  public readonly Math = Math;
  public activeCommentClient: TableClient | null = null;
  public isCommentPinned: boolean = false;
  private commentHoverTimer: any = null;
  private commentLeaveTimer: any = null;

  // --- Create Client properties  ---
  public showNewClientModal = false;
  public clientToEdit: ClientDetailDTO | null = null;

  // --- Detail Client properties  ---
  public showDetailClientModal = false;
  public clientToView: ClientDetailDTO | null = null;
  public startPaymentPlanningOnDetail = false;

  // --- Toast properties ---
  public showToast = false;
  public toastMessage = '';
  public toastType: 'success' | 'error' = 'success';

  public showDeactivateModal = false;
  public clientToDeactivateId: string | null = null;

  public isReactivationMode = false;
  public reactivationBalanceDecision: ReactivationBalanceDecision | null = null;
  public clientToReactivate: TableClient | null = null;

  public warehouses: Warehouse[] = [];
  public selectedWarehouseIds: number[] = [];
  public excludedWarehouseIds: number[] = [];
  public selectedQuickFilters: string[] = [];
  public readonly arrearsLevels = [1, 2, 3];
  public selectedArrearsLevels: number[] = [];
  public excludedArrearsLevels: number[] = [];
  public excludedQuickFilters: string[] = [];

  // --- Tags filter properties ---
  public billingTypes: BillingType[] = [];
  public paymentMethods: PaymentMethod[] = [];
  public ivaConditionsList: string[] = ['Consumidor Final', 'Monotributista', 'Responsable Inscripto', 'Exento', 'Sin asignar'];

  public selectedIvaConditions: string[] = [];
  public excludedIvaConditions: string[] = [];
  public selectedBillingTypeIds: number[] = [];
  public excludedBillingTypeIds: number[] = [];
  public selectedPaymentMethodIds: number[] = [];
  public excludedPaymentMethodIds: number[] = [];
  public selectedLockerTypeIds: number[] = [];
  public excludedLockerTypeIds: number[] = [];
  public selectedPaymentDays: number[] = [];
  public excludedPaymentDays: number[] = [];
  public readonly paymentCalendarWeekdays = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
  public readonly paymentCalendarDays = this.buildPaymentCalendarDays();
  public showTagsPopover = false;
  public tagsPopoverReady = false;
  public tagsPopoverPosition = { top: 0, left: 0, maxHeight: 720 };

  public activeDepartureClient: TableClient | null = null;
  public departureAction: 'SE_VA' | 'SE_QUEDA' | 'DAR_DE_BAJA' = 'SE_VA';
  public departureChargeProportional = false;
  public departureRemoveNextMonthDebit = false;
  public departureRestoreProportional = true;
  public departureDate = '';
  public departurePendingSurchargeAction: 'forgive' | 'immediate' = 'forgive';
  public departureFormError = '';
  public departureSubmitting = false;
  public departureProportionalPreview: ClientDepartureProportionalPreview | null = null;
  public departureProportionalPreviewLoading = false;
  public departureProportionalAmount: number | null = null;
  private departurePreviewRequestId = 0;

  // --- Next-month projection (same figures as the projected account statement) ---
  public showProjected = false;
  public projectionLoading = false;
  public projectionError = false;
  public projectionTargetMonth: Date | null = null;
  private projection = new Map<number, ClientProjectedNextMonthItem>();
  private projectionLoadedAt = 0;
  private projectionRequestId = 0;
  private projectionInFlight = false;
  // Clients in view without projection once it has loaded (calculation failed or no active rental).
  public projectionMissingCount = 0;
  public projectionIncreaseFromDefaultCount = 0;
  // Searches, filters and sorting reuse the last calculation; payments and edits invalidate it.
  private readonly projectionTtlMs = 60_000;

  @ViewChild('tableViewport') private tableViewport?: ElementRef<HTMLElement>;
  @ViewChild('tagsPopoverRef') tagsPopoverRef!: ElementRef;
  @ViewChild('tagsButtonRef') tagsButtonRef!: ElementRef;

  private readonly mainScrollHandler = (event: Event): void => this.onScroll(event);
  private readonly windowScrollHandler = (): void => this.onWindowScroll();
  private scrollCleanup?: () => void;

  totals = {
    previousBalance: 0,
    interestAmount: 0,
    currentRent: 0,
    balance: 0,
    activePaymentIdentifiers: 0,
    currentRentWithActivePaymentIdentifiers: 0,
    balanceWithActivePaymentIdentifiers: 0
  };

  @ViewChild('topAnchor') topAnchor!: ElementRef;
  @ViewChild('bottomAnchor') bottomAnchor!: ElementRef;
  
  pointingUp: boolean = false; 
  private scrollObserver!: IntersectionObserver;
  private supportingDataLoadScheduled = false;
  private clientIdToPositionFromQuery: number | null = null;
  private detailClientIdFromQuery: number | null = null;
  private planAbonoFromQuery = false;
  locatedClientId: number | null = null;
  private clientPositionTimer?: ReturnType<typeof setTimeout>;
  private clientLocationTimer?: ReturnType<typeof setTimeout>;
  private consumingClientNavigationQuery = false;
  private readonly dataRefreshSubscription = new Subscription();

  readonly isObserver: boolean;

  constructor(
    private clientService: ClientService, 
    private statisticsService: StatisticsService, 
    private warehouseService: WarehouseService, 
    private billingTypeService: BillingTypeService,
    private paymentMethodService: PaymentMethodService,
    private lockerTypeService: LockerTypeService,
    private router: Router,
    private route: ActivatedRoute,
    private location: Location,
    public offlineService: OfflineService,
    private idb: IndexedDbService,
    private cdr: ChangeDetectorRef,
    private ngZone: NgZone,
    private dataRefresh: DataRefreshService,
    public authService: AuthService,
  ) 
  {
    // El Observador usa esta misma pantalla en sólo lectura y con el saldo como único importe.
    this.isObserver = this.authService.isObserver();
    if (this.isObserver) {
      // Filtrar por interés o saldo anterior revelaría importes que no ve.
      this.quickFiltersList = this.quickFiltersList.filter(
        filter => filter.value !== 'intereses_impagos' && filter.value !== 'saldo_anterior');
    }
    this.dataRefreshSubscription.add(
      this.searchSubject.pipe(
        // Sin distinctUntilChanged: un reinicio de filtros vacía la búsqueda sin pasar por el subject,
        // y repetir después el mismo texto se descartaba como "sin cambios".
        debounceTime(400)
      ).subscribe(() => {
        this.currentPageClientes = 1;
        void this.loadClients();
      })
    );
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    const target = event.target as HTMLElement;

    this.closeCommentOnOutsideClick(event);

    if (this.showTagsPopover) {
      const clickedInsidePopover = this.tagsPopoverRef && this.tagsPopoverRef.nativeElement.contains(target);
      const clickedInsideButton = this.tagsButtonRef && this.tagsButtonRef.nativeElement.contains(target);
      if (!clickedInsidePopover && !clickedInsideButton) {
        this.closeTagsPopover();
      }
    }

    if (this.activeDepartureClient && !target.closest('[data-departure-popover], [data-departure-trigger]')) {
      this.closeDeparturePopover();
    }
    if (this.showTagsPopover || this.activeDepartureClient) {
      this.cdr.markForCheck();
    }
  }

  public isClientLeaving(cliente: TableClient): boolean {
    return cliente.departureStatus === 'SE_VA' || cliente.status === 'SE VA';
  }

  public toggleDeparturePopover(cliente: TableClient): void {
    if (this.activeDepartureClient?.id === cliente.id) {
      this.closeDeparturePopover();
      return;
    }

    this.activeDepartureClient = cliente;
    this.departureAction = this.isClientLeaving(cliente) ? 'SE_QUEDA' : 'SE_VA';
    this.departureChargeProportional = false;
    this.departureRemoveNextMonthDebit = false;
    this.departureRestoreProportional = true;
    // La fecha debe ser elegida explícitamente cuando se activa el proporcional.
    this.departureDate = '';
    this.departurePendingSurchargeAction = 'forgive';
    this.departureFormError = '';
    this.departureSubmitting = false;
    this.clearDepartureProportionalPreview();
    this.cdr.markForCheck();
  }

  public closeDeparturePopover(): void {
    this.activeDepartureClient = null;
    this.departureFormError = '';
    this.departureSubmitting = false;
    this.clearDepartureProportionalPreview();
    this.cdr.markForCheck();
  }

  public selectDepartureAction(action: 'SE_VA' | 'SE_QUEDA' | 'DAR_DE_BAJA'): void {
    this.departureAction = action;
    this.departureFormError = '';
    this.clearDepartureProportionalPreview();
    if (action === 'SE_QUEDA') {
      this.departureChargeProportional = false;
      this.departureRemoveNextMonthDebit = false;
      this.departureRestoreProportional = true;
    } else {
      this.departureRestoreProportional = false;
    }
    this.cdr.markForCheck();
  }

  public onDepartureProportionalChange(event: Event): void {
    this.departureChargeProportional = (event.target as HTMLInputElement).checked;
    this.departureFormError = '';
    if (this.departureChargeProportional) {
      this.loadDepartureProportionalPreview();
    } else {
      this.clearDepartureProportionalPreview();
    }
    this.cdr.markForCheck();
  }

  public onDepartureDateChange(value: string): void {
    this.departureDate = value;
    this.departureFormError = '';
    if (this.departureChargeProportional) {
      this.loadDepartureProportionalPreview();
    } else {
      this.clearDepartureProportionalPreview();
    }
  }

  public getDepartureProportionalDays(): number {
    const date = this.parseDateInput(this.departureDate);
    return date ? date.getDate() : 0;
  }

  private async loadDepartureProportionalPreview(): Promise<void> {
    const cliente = this.activeDepartureClient;
    const departureDate = this.departureDate;
    if (!cliente || !this.departureChargeProportional || !departureDate) {
      this.clearDepartureProportionalPreview();
      this.cdr.markForCheck();
      return;
    }

    const requestId = ++this.departurePreviewRequestId;
    this.departureProportionalPreview = null;
    this.departureProportionalAmount = null;
    this.departureProportionalPreviewLoading = true;
    this.cdr.markForCheck();

    try {
      const preview = await firstValueFrom(
        this.clientService.getDepartureProportionalPreview(cliente.id, departureDate)
      );
      if (requestId !== this.departurePreviewRequestId) return;
      this.departureProportionalPreview = preview;
      this.departureProportionalAmount = preview.proportionalAmount;
    } catch (error) {
      if (requestId !== this.departurePreviewRequestId) return;
      console.error('Error al calcular el proporcional de salida:', error);
      this.departureFormError = 'No se pudo calcular el proporcional para esa fecha.';
    } finally {
      if (requestId === this.departurePreviewRequestId) {
        this.departureProportionalPreviewLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  private clearDepartureProportionalPreview(): void {
    this.departurePreviewRequestId++;
    this.departureProportionalPreview = null;
    this.departureProportionalAmount = null;
    this.departureProportionalPreviewLoading = false;
  }

  public applyDepartureFromPopover(event: Event): void {
    event.stopPropagation();
    const cliente = this.activeDepartureClient;
    if (!cliente || this.departureSubmitting) return;

    if (this.departureAction !== 'SE_QUEDA' && this.departureChargeProportional) {
      const selectedDate = this.parseDateInput(this.departureDate);
      if (!selectedDate) {
        this.departureFormError = 'Elegí una fecha de retiro válida.';
        this.cdr.markForCheck();
        return;
      }
    }

    if (this.departureAction !== 'SE_QUEDA' && this.departureChargeProportional &&
        (this.departureProportionalPreviewLoading || this.departureProportionalAmount === null ||
         !Number.isFinite(this.departureProportionalAmount) || this.departureProportionalAmount < 0)) {
      this.departureFormError = 'Ingresá un monto a cobrar válido, mayor o igual a cero.';
      this.cdr.markForCheck();
      return;
    }

    const action = this.departureAction;
    const departureDate = this.departureChargeProportional ? this.departureDate : undefined;
    this.submitDepartureAction(
      cliente,
      action,
      this.departureChargeProportional,
      this.departureRemoveNextMonthDebit,
      this.departurePendingSurchargeAction,
      departureDate
    );
  }

  private parseDateInput(value: string): Date | null {
    if (!value) return null;
    const [year, month, day] = value.split('-').map(Number);
    if (!year || !month || !day) return null;
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
      ? date : null;
  }

  private submitDepartureAction(
    cliente: TableClient,
    action: 'SE_VA' | 'SE_QUEDA' | 'DAR_DE_BAJA',
    chargeProportional: boolean,
    removeNextMonthDebit: boolean,
    pendingSurchargeAction?: 'forgive' | 'immediate',
    departureDate?: string
  ): void {
    this.departureSubmitting = true;
    this.departureFormError = '';
    this.cdr.markForCheck();
    this.clientService.applyDepartureAction(cliente.id, {
      action,
      chargeProportional,
      removeNextMonthDebit,
      restoreProportional: action === 'SE_QUEDA' && this.departureRestoreProportional,
      departureDate,
      proportionalAmount: chargeProportional ? this.departureProportionalAmount ?? undefined : undefined,
      pendingSurchargeAction
    }).subscribe({
      next: () => {
        this.departureSubmitting = false;
        this.closeDeparturePopover();
        const successText = action === 'SE_VA'
          ? 'El cliente quedó marcado como SE VA y sus bauleras quedaron POR LIBERARSE.'
          : action === 'SE_QUEDA'
            ? 'El cliente quedó como SE QUEDA y sus bauleras volvieron a OCUPADO.'
            : 'El cliente fue dado de baja y sus bauleras fueron liberadas.';
        this.showToastNotification(successText, 'success');
        this.invalidateProjection();
        this.loadClients();
      },
      error: (err) => {
        this.departureSubmitting = false;
        this.departureFormError = err.error?.message || 'Ocurrió un error al actualizar la situación del cliente.';
        this.cdr.markForCheck();
      },
    });
  }

  goToPayment(clientId: number) {
    this.router.navigate(['/finances'], { 
      queryParams: { 
        autoOpenPayment: clientId, 
        returnTo: 'clients',
        searchTerm: this.searchClientes || ''
      } 
    });
  }

  public lockerTypes: any[] = [];

  ngOnInit(): void {
    this.dataRefreshSubscription.add(this.router.events.subscribe(event => {
      if (event instanceof NavigationStart && event.url.split(/[?#]/)[0] !== '/clients') {
        this.clearClientLocation();
      }
    }));
    this.dataRefreshSubscription.add(
      this.dataRefresh.watch(['clients', 'finances', 'lockers', 'catalog'], 'clients').subscribe(event => {
        if (event.domains.includes('catalog')) {
          this.loadSupportingData();
        }

        if (event.domains.some(domain =>
          domain === 'clients' || domain === 'finances' || domain === 'lockers',
        )) {
          // En segundo plano se conserva lo visible; un cálculo todavía en curso se descarta igual.
          if (event.background && !this.projectionInFlight) this.projectionLoadedAt = 0;
          else this.invalidateProjection();
          void this.loadClients({ silent: event.background });
          this.loadStatistics();
        }
      }),
    );
    // The projection needs the API: hide it while offline and recalculate when the connection returns.
    this.dataRefreshSubscription.add(
      this.offlineService.isOnline$.subscribe(() => {
        this.applyProjection();
        void this.ensureProjection();
        void this.loadClients({ silent: true });
      }),
    );

    this.route.queryParams.subscribe(params => {
      if (this.consumingClientNavigationQuery && !params['clientId'] && !params['detailClientId']) {
        this.consumingClientNavigationQuery = false;
        return;
      }
      const clientId = Number(params['clientId'] ?? 0);
      const detailClientId = Number(params['detailClientId'] ?? 0);
      // Para ubicar a un cliente en la tabla no puede haber filtros ni búsqueda que lo oculten.
      if (clientId > 0) {
        this.clearFilterState();
      }

      const searchTerm = params['searchTerm'];
      if (searchTerm) {
        this.searchClientes = searchTerm;
      }

      this.clientIdToPositionFromQuery = clientId > 0 ? clientId : null;
      this.detailClientIdFromQuery = detailClientId > 0 ? detailClientId : null;
      this.planAbonoFromQuery = params['planAbono'] === '1';
      
      void this.loadClients().finally(() => {
        this.scheduleSupportingDataLoad();
        this.handleClientNavigationQuery();
      });
    });

    this.loadStatistics();
  }

  private handleClientNavigationQuery(): void {
    const positionClientId = this.clientIdToPositionFromQuery;
    const detailClientId = this.detailClientIdFromQuery;
    const planAbono = this.planAbonoFromQuery;
    if (!positionClientId && !detailClientId) return;

    this.clientIdToPositionFromQuery = null;
    this.detailClientIdFromQuery = null;
    this.planAbonoFromQuery = false;
    if (detailClientId) {
      this.openDetailClientModal(detailClientId, planAbono);
    } else if (positionClientId) {
      this.positionClientInTable(positionClientId);
    }
    this.consumingClientNavigationQuery = true;
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { clientId: null, detailClientId: null, planAbono: null },
      queryParamsHandling: 'merge',
      replaceUrl: true
    });
  }

  private positionClientInTable(clientId: number): void {
    this.clearClientLocation();
    const rowId = `client-row-${clientId}`;
    const tryPosition = (attempt = 0): void => {
      if (this.router.url.split(/[?#]/)[0] !== '/clients') return;
      const row = document.getElementById(rowId);
      if (row && !this.isLoading) {
        this.locatedClientId = clientId;
        this.cdr.detectChanges();
        row.focus({ preventScroll: true });
        row.scrollIntoView({
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
          block: 'center'
        });
        this.clientLocationTimer = setTimeout(() => this.clearClientLocation(), 8000);
        return;
      }
      if (attempt < 20) this.clientPositionTimer = setTimeout(() => tryPosition(attempt + 1), 100);
    };
    // Wait until route restoration and the freshly loaded rows have rendered.
    this.clientPositionTimer = setTimeout(() => tryPosition(), 0);
  }

  clearClientLocation(): void {
    clearTimeout(this.clientPositionTimer);
    clearTimeout(this.clientLocationTimer);
    this.locatedClientId = null;
    this.cdr.markForCheck();
  }

  private scheduleSupportingDataLoad(): void {
    if (this.supportingDataLoadScheduled) return;
    this.supportingDataLoadScheduled = true;

    const load = () => this.loadSupportingData();

    if ('requestIdleCallback' in window) {
      window.requestIdleCallback(load, { timeout: 2500 });
    } else {
      setTimeout(load, 500);
    }
  }

  private loadSupportingData(): void {
    this.warehouseService.getWarehouses().subscribe(data => { this.warehouses = data; this.refreshTagsPopoverLayout(); this.cdr.markForCheck(); });
    this.billingTypeService.getBillingTypes().subscribe(data => { this.billingTypes = data; this.refreshTagsPopoverLayout(); this.cdr.markForCheck(); });
    this.paymentMethodService.getPaymentMethods().subscribe(data => {
      this.paymentMethods = data;
      // Si las filas llegaron antes que el catálogo (offline), completar la sigla del método.
      for (const c of this.clientes) this.applyPaymentMethodBadge(c);
      this.refreshTagsPopoverLayout();
      this.cdr.markForCheck();
    });
    this.lockerTypeService.getLockerTypes().subscribe(data => { this.lockerTypes = data; this.refreshTagsPopoverLayout(); this.cdr.markForCheck(); });
  }

  public quickFiltersList = [
    { value: 'pagaron_este_mes', label: 'Pagaron este mes' },
    { value: 'no_pagaron_este_mes', label: 'No pagaron este mes' },
    { value: 'pagaron_meses_futuros', label: 'Pagaron meses futuros' },
    { value: 'intereses_impagos', label: 'Con intereses impagos' },
    { value: 'saldo_anterior', label: 'Con saldo anterior' },
    { value: 'aumento_proximo_mes', label: 'Aumento próximo mes' },
    { value: 'abono_proximo_mes_pendiente', label: 'Planificar abono próximo mes' }
  ];

  toggleTagsPopover(): void {
    this.showTagsPopover = !this.showTagsPopover;
    this.tagsPopoverReady = false;
    if (this.showTagsPopover) {
      this.refreshTagsPopoverLayout();
    }
    this.cdr.markForCheck();
  }

  private refreshTagsPopoverLayout(): void {
    if (this.showTagsPopover) {
      requestAnimationFrame(() => this.positionTagsPopover());
    }
  }

  closeTagsPopover(): void {
    this.showTagsPopover = false;
    this.tagsPopoverReady = false;
    this.cdr.markForCheck();
  }

  toggleWarehouseId(id: number): void {
    const next = this.cycleFilterSelection(id, this.selectedWarehouseIds, this.excludedWarehouseIds);
    this.selectedWarehouseIds = next.included;
    this.excludedWarehouseIds = next.excluded;
    this.reloadClientsForFilterChange();
  }

  getWarehouseName(id: number): string {
    const w = this.warehouses.find(item => item.id === id);
    return w ? w.name : `Depósito (${id})`;
  }

  toggleQuickFilter(val: string): void {
    const next = this.cycleFilterSelection(val, this.selectedQuickFilters, this.excludedQuickFilters);
    this.selectedQuickFilters = next.included;
    this.excludedQuickFilters = next.excluded;
    this.reloadClientsForFilterChange();
  }

  toggleArrearsLevel(level: number): void {
    const next = this.cycleFilterSelection(level, this.selectedArrearsLevels, this.excludedArrearsLevels);
    this.selectedArrearsLevels = next.included;
    this.excludedArrearsLevels = next.excluded;
    this.reloadClientsForFilterChange();
  }

  getQuickFilterLabel(val: string): string {
    const qf = this.quickFiltersList.find(q => q.value === val);
    return qf ? qf.label : val;
  }

  toggleIvaCondition(cond: string): void {
    const next = this.cycleFilterSelection(cond, this.selectedIvaConditions, this.excludedIvaConditions);
    this.selectedIvaConditions = next.included;
    this.excludedIvaConditions = next.excluded;
    this.reloadClientsForFilterChange();
  }

  toggleBillingTypeId(id: number): void {
    const next = this.cycleFilterSelection(id, this.selectedBillingTypeIds, this.excludedBillingTypeIds);
    this.selectedBillingTypeIds = next.included;
    this.excludedBillingTypeIds = next.excluded;
    this.reloadClientsForFilterChange();
  }

  togglePaymentMethodId(id: number): void {
    const next = this.cycleFilterSelection(id, this.selectedPaymentMethodIds, this.excludedPaymentMethodIds);
    this.selectedPaymentMethodIds = next.included;
    this.excludedPaymentMethodIds = next.excluded;
    this.reloadClientsForFilterChange();
  }

  toggleLockerTypeId(id: number): void {
    const next = this.cycleFilterSelection(id, this.selectedLockerTypeIds, this.excludedLockerTypeIds);
    this.selectedLockerTypeIds = next.included;
    this.excludedLockerTypeIds = next.excluded;
    this.reloadClientsForFilterChange();
  }

  togglePaymentDay(day: number): void {
    const next = this.cycleFilterSelection(day, this.selectedPaymentDays, this.excludedPaymentDays);
    this.selectedPaymentDays = next.included;
    this.excludedPaymentDays = next.excluded;
    this.reloadClientsForFilterChange();
  }

  private cycleFilterSelection<T>(
    value: T,
    included: T[],
    excluded: T[],
  ): { included: T[]; excluded: T[] } {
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

  private reloadClientsForFilterChange(): void {
    this.currentPageClientes = 1;
    void this.loadClients();
    this.cdr.markForCheck();
  }

  public getFilterTagState(group: FilterTagGroup, value: string | number): FilterTagState {
    const state = this.getFilterTagCollections(group);
    if (state.included.includes(value)) return 'include';
    if (state.excluded.includes(value)) return 'exclude';
    return 'none';
  }

  public getFilterTagClasses(group: FilterTagGroup, value: string | number): string {
    const state = this.getFilterTagState(group, value);
    if (state === 'include') {
      return 'bg-[#2563EB] text-white border-[#2563EB] font-extrabold';
    }
    if (state === 'exclude') {
      return 'bg-[#E11D48] text-white border-[#E11D48] font-extrabold';
    }
    return 'bg-white text-slate-700 border-slate-200 font-semibold hover:bg-slate-100';
  }

  public getActiveFilterTagClasses(group: FilterTagGroup, value: string | number): string {
    return this.getFilterTagState(group, value) === 'exclude'
      ? 'bg-[#E11D48] text-white border-[#E11D48] font-bold'
      : 'bg-[#2563EB] text-white border-[#2563EB] font-bold';
  }

  public getFilterTagTitle(group: FilterTagGroup, value: string | number): string {
    const label = this.getFilterTagLabel(group, value);
    const state = this.getFilterTagState(group, value);
    if (state === 'include') return `${label}: incluido. Segundo click para excluirlo.`;
    if (state === 'exclude') return `${label}: excluido. Tercer click para desmarcarlo.`;
    return `${label}: primer click para incluirlo.`;
  }

  public getFilterTagLabel(group: FilterTagGroup, value: string | number): string {
    switch (group) {
      case 'warehouse': return `Depósito ${this.getWarehouseName(Number(value))}`;
      case 'quick': return this.getQuickFilterLabel(String(value));
      case 'billing': return this.getBillingTypeName(Number(value));
      case 'paymentMethod': return this.getPaymentMethodName(Number(value));
      case 'iva': return `IVA ${String(value)}`;
      case 'lockerType': return this.getLockerTypeName(Number(value));
      case 'paymentDay': return `Día ${Number(value)}`;
      case 'arrears': return `Moroso nivel ${Number(value)}`;
    }
  }

  private getFilterTagCollections(group: FilterTagGroup): { included: (string | number)[]; excluded: (string | number)[] } {
    switch (group) {
      case 'warehouse': return { included: this.selectedWarehouseIds, excluded: this.excludedWarehouseIds };
      case 'quick': return { included: this.selectedQuickFilters, excluded: this.excludedQuickFilters };
      case 'arrears': return { included: this.selectedArrearsLevels, excluded: this.excludedArrearsLevels };
      case 'billing': return { included: this.selectedBillingTypeIds, excluded: this.excludedBillingTypeIds };
      case 'paymentMethod': return { included: this.selectedPaymentMethodIds, excluded: this.excludedPaymentMethodIds };
      case 'iva': return { included: this.selectedIvaConditions, excluded: this.excludedIvaConditions };
      case 'lockerType': return { included: this.selectedLockerTypeIds, excluded: this.excludedLockerTypeIds };
      case 'paymentDay': return { included: this.selectedPaymentDays, excluded: this.excludedPaymentDays };
    }
  }

  public clearFilterTag(group: FilterTagGroup, value: string | number): void {
    const collections = this.getFilterTagCollections(group);
    const included = collections.included.filter(item => item !== value);
    const excluded = collections.excluded.filter(item => item !== value);

    switch (group) {
      case 'warehouse': this.selectedWarehouseIds = included as number[]; this.excludedWarehouseIds = excluded as number[]; break;
      case 'quick': this.selectedQuickFilters = included as string[]; this.excludedQuickFilters = excluded as string[]; break;
      case 'arrears': this.selectedArrearsLevels = included as number[]; this.excludedArrearsLevels = excluded as number[]; break;
      case 'billing': this.selectedBillingTypeIds = included as number[]; this.excludedBillingTypeIds = excluded as number[]; break;
      case 'paymentMethod': this.selectedPaymentMethodIds = included as number[]; this.excludedPaymentMethodIds = excluded as number[]; break;
      case 'iva': this.selectedIvaConditions = included as string[]; this.excludedIvaConditions = excluded as string[]; break;
      case 'lockerType': this.selectedLockerTypeIds = included as number[]; this.excludedLockerTypeIds = excluded as number[]; break;
      case 'paymentDay': this.selectedPaymentDays = included as number[]; this.excludedPaymentDays = excluded as number[]; break;
    }
    this.reloadClientsForFilterChange();
  }

  clearAllTags(): void {
    this.selectedArrearsLevels = [];
    this.excludedArrearsLevels = [];
    this.selectedWarehouseIds = [];
    this.excludedWarehouseIds = [];
    this.selectedQuickFilters = [];
    this.excludedQuickFilters = [];
    this.selectedIvaConditions = [];
    this.excludedIvaConditions = [];
    this.selectedBillingTypeIds = [];
    this.excludedBillingTypeIds = [];
    this.selectedPaymentMethodIds = [];
    this.excludedPaymentMethodIds = [];
    this.selectedLockerTypeIds = [];
    this.excludedLockerTypeIds = [];
    this.selectedPaymentDays = [];
    this.excludedPaymentDays = [];
    this.currentPageClientes = 1;
    void this.loadClients();
    this.cdr.markForCheck();
  }

  get totalActiveTagsCount(): number {
    return (
      this.selectedWarehouseIds.length +
      this.excludedWarehouseIds.length +
      this.selectedQuickFilters.length +
      this.selectedArrearsLevels.length +
      this.excludedArrearsLevels.length +
      this.excludedQuickFilters.length +
      this.selectedIvaConditions.length +
      this.excludedIvaConditions.length +
      this.selectedBillingTypeIds.length +
      this.excludedBillingTypeIds.length +
      this.selectedPaymentMethodIds.length +
      this.excludedPaymentMethodIds.length +
      this.selectedLockerTypeIds.length +
      this.excludedLockerTypeIds.length +
      this.selectedPaymentDays.length +
      this.excludedPaymentDays.length
    );
  }

  /** Por debajo de 1024 px el panel de filtros es una hoja inferior fija (CSS): no se posiciona junto al botón. */
  private isCompactFilterLayout(): boolean {
    return typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches;
  }

  @HostListener('document:keydown.escape')
  onEscapeCloseFilters(): void {
    if (this.showTagsPopover) {
      this.closeTagsPopover();
    }
    if (this.activeDepartureClient && !this.departureSubmitting) {
      this.closeDeparturePopover();
      this.cdr.markForCheck();
    }
  }

  private positionTagsPopover(): void {
    if (!this.showTagsPopover) return;

    if (this.isCompactFilterLayout()) {
      if (!this.tagsPopoverReady) this.ngZone.run(() => {
        this.tagsPopoverReady = true;
        this.cdr.markForCheck();
      });
      return;
    }

    const button = this.tagsButtonRef?.nativeElement as HTMLElement | undefined;
    const popover = this.tagsPopoverRef?.nativeElement as HTMLElement | undefined;
    if (!button || !popover) {
      requestAnimationFrame(() => this.positionTagsPopover());
      return;
    }

    const buttonRect = button.getBoundingClientRect();
    if (buttonRect.bottom < 0 || buttonRect.top > window.innerHeight) {
      this.ngZone.run(() => { this.closeTagsPopover(); this.cdr.markForCheck(); });
      return;
    }
    const viewportMargin = 12;
    const gap = 8;
    const viewportHeight = window.innerHeight;
    const viewportWidth = window.innerWidth;
    const spaceBelow = viewportHeight - buttonRect.bottom - viewportMargin - gap;
    const spaceAbove = buttonRect.top - viewportMargin - gap;
    const naturalHeight = popover.scrollHeight;
    const idealHeight = Math.min(naturalHeight, viewportHeight - viewportMargin * 2);
    const opensAbove = spaceBelow < idealHeight && spaceAbove > spaceBelow;
    const availableHeight = Math.max(180, Math.min(naturalHeight, opensAbove ? spaceAbove : spaceBelow, viewportHeight - viewportMargin * 2));
    const top = opensAbove
      ? Math.max(viewportMargin, buttonRect.top - gap - availableHeight)
      : Math.max(viewportMargin, Math.min(buttonRect.bottom + gap, viewportHeight - viewportMargin - availableHeight));
    const popoverWidth = Math.min(680, viewportWidth - viewportMargin * 2);
    const left = Math.max(viewportMargin, Math.min(buttonRect.left, viewportWidth - viewportMargin - popoverWidth));

    if (!this.tagsPopoverReady || this.tagsPopoverPosition.top !== top || this.tagsPopoverPosition.left !== left ||
        this.tagsPopoverPosition.maxHeight !== availableHeight) this.ngZone.run(() => {
      this.tagsPopoverPosition = { top, left, maxHeight: availableHeight };
      this.tagsPopoverReady = true;
      this.cdr.markForCheck();
    });
  }

  private buildPaymentCalendarDays(): number[] {
    const today = new Date();
    const firstDay = new Date(today.getFullYear(), today.getMonth(), 1).getDay();
    const mondayOffset = (firstDay + 6) % 7;
    const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
    const days = [
      ...Array.from({ length: mondayOffset }, () => 0),
      ...Array.from({ length: daysInMonth }, (_, index) => index + 1)
    ];

    while (days.length % 7 !== 0) days.push(0);
    return days;
  }

  get paymentCalendarMonthLabel(): string {
    const label = new Intl.DateTimeFormat('es-AR', { month: 'long', year: 'numeric' }).format(new Date());
    return label.charAt(0).toUpperCase() + label.slice(1);
  }

  getBillingTypeName(id: number): string {
    if (id === 0 || id === -1) return 'Sin factura';
    const bt = this.billingTypes.find(b => b.id === id);
    return bt ? bt.name : `Factura (${id})`;
  }

  getPaymentMethodName(id: number): string {
    if (id === 0 || id === -1) return 'Sin asignar';
    const pm = this.paymentMethods.find(p => p.id === id);
    return pm ? pm.name : `Método (${id})`;
  }

  getLockerTypeName(id: number): string {
    const lt = this.lockerTypes.find(t => t.id === id);
    return lt ? lt.name : `Tipo (${id})`;
  }
  ngAfterViewInit() {
    const scrollContainer = document.getElementById('main-scroll');
    this.ngZone.runOutsideAngular(() => {
      scrollContainer?.addEventListener('scroll', this.mainScrollHandler, { passive: true });
      window.addEventListener('scroll', this.windowScrollHandler, { passive: true });
    });
    this.scrollCleanup = () => {
      scrollContainer?.removeEventListener('scroll', this.mainScrollHandler);
      window.removeEventListener('scroll', this.windowScrollHandler);
    };
    this.onTableScroll();
  }

  onScroll(event: Event) {
    this.onTableScroll();
    if (this.showTagsPopover) {
      this.positionTagsPopover();
    }
  }

  @HostListener('window:resize')
  onWindowResize(): void {
    this.onTableScroll();
    if (this.showTagsPopover) {
      this.positionTagsPopover();
    }
  }

  onWindowScroll(): void {
    if (this.showTagsPopover) {
      this.positionTagsPopover();
    }
  }

  ngOnDestroy() {
    this.clearClientLocation();
    this.clientLoadSequence++;
    this.searchSubject.complete();
    this.dataRefreshSubscription.unsubscribe();
    this.scrollCleanup?.();
    if (this.commentHoverTimer) clearTimeout(this.commentHoverTimer);
    if (this.commentLeaveTimer) clearTimeout(this.commentLeaveTimer);
  }

  onTableScroll(): void {
    const pointingUp = isTableViewAtBottom(this.tableViewport?.nativeElement);
    if (this.pointingUp !== pointingUp) {
      this.ngZone.run(() => {
        this.pointingUp = pointingUp;
        this.cdr.markForCheck();
      });
    }
  }

  toggleScroll(): void {
    toggleTableScroll(this.tableViewport?.nativeElement);
  }

  private matchesCachedClientFilters(client: CachedClient): boolean {
    const matchesAny = <T>(values: T[], matcher: (value: T) => boolean): boolean =>
      values.length === 0 || values.some(matcher);

    const warehouseIds = client.warehouseIds ?? [];
    const levelFromStatus = /^Moroso\s+(?:Nivel\s*|N)?(\d+)/i.exec(client.status ?? '');
    const arrearsLevel = client.active === false || client.departureStatus === 'SE_VA'
      ? 0 : Math.min(3, Number(levelFromStatus?.[1] ?? client.monthsUnpaid ?? 0));
    if (!matchesAny(this.selectedArrearsLevels, level => level === arrearsLevel)) return false;
    if (this.excludedArrearsLevels.includes(arrearsLevel)) return false;
    if (!matchesAny(this.selectedWarehouseIds, id => warehouseIds.includes(id))) return false;
    if (this.excludedWarehouseIds.some(id => warehouseIds.includes(id))) return false;

    const nextPaymentMonthValue = this.getCachedMonthValue(client.nextPaymentDay);
    const now = new Date();
    const currentMonthValue = now.getFullYear() * 12 + now.getMonth();
    const nextMonthValue = currentMonthValue + 1;
    const increaseMonthValue = this.getCachedMonthValue(client.increaseAnchorDate);
    const matchesQuickFilter = (filter: string): boolean => {
      switch (filter) {
        case 'pagaron_este_mes': return nextPaymentMonthValue !== null && nextPaymentMonthValue > currentMonthValue;
        case 'no_pagaron_este_mes': return nextPaymentMonthValue !== null && nextPaymentMonthValue <= currentMonthValue;
        case 'pagaron_meses_futuros': return nextPaymentMonthValue !== null && nextPaymentMonthValue > nextMonthValue;
        case 'intereses_impagos': return (client.interestAmount ?? 0) > 0;
        case 'saldo_anterior': return (client.previousBalance ?? 0) < 0;
        case 'aumento_proximo_mes': return increaseMonthValue === nextMonthValue;
        case 'abono_proximo_mes_pendiente': return !!client.needsNextRentPlanning;
        default: return false;
      }
    };
    if (!matchesAny(this.selectedQuickFilters, matchesQuickFilter)) return false;
    if (this.excludedQuickFilters.some(matchesQuickFilter)) return false;

    const ivaCondition = (client.ivaCondition ?? '').trim();
    const matchesIva = (condition: string): boolean =>
      condition === 'Sin asignar'
        ? ivaCondition === '' || ivaCondition === 'Sin asignar'
        : ivaCondition === condition;
    if (!matchesAny(this.selectedIvaConditions, matchesIva)) return false;
    if (this.excludedIvaConditions.some(matchesIva)) return false;

    const matchesBillingType = (id: number): boolean =>
      id > 0 ? client.billingTypeId === id : !client.billingTypeId || client.billingTypeId <= 0;
    if (!matchesAny(this.selectedBillingTypeIds, matchesBillingType)) return false;
    if (this.excludedBillingTypeIds.some(matchesBillingType)) return false;

    const matchesPaymentMethod = (id: number): boolean =>
      id > 0 ? client.preferredPaymentMethodId === id : !client.preferredPaymentMethodId || client.preferredPaymentMethodId <= 0;
    if (!matchesAny(this.selectedPaymentMethodIds, matchesPaymentMethod)) return false;
    if (this.excludedPaymentMethodIds.some(matchesPaymentMethod)) return false;

    const lockerTypeIds = client.lockerTypeIds ?? [];
    const matchesLockerType = (id: number): boolean =>
      id > 0 ? lockerTypeIds.includes(id) : lockerTypeIds.length === 0;
    if (!matchesAny(this.selectedLockerTypeIds, matchesLockerType)) return false;
    if (this.excludedLockerTypeIds.some(matchesLockerType)) return false;

    const paymentDays = client.paymentDaysThisMonth ?? [];
    const matchesPaymentDay = (day: number): boolean => paymentDays.includes(day);
    if (!matchesAny(this.selectedPaymentDays, matchesPaymentDay)) return false;
    if (this.excludedPaymentDays.some(matchesPaymentDay)) return false;

    return true;
  }

  private getCachedMonthValue(dateValue?: string | null): number | null {
    if (!dateValue) return null;

    const dateOnly = /^([0-9]{4})-([0-9]{2})-([0-9]{2})/.exec(dateValue);
    const date = dateOnly
      ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
      : new Date(dateValue);

    return Number.isNaN(date.getTime())
      ? null
      : date.getFullYear() * 12 + date.getMonth();
  }

  private parseCachedDate(dateValue?: string | null): Date | null {
    if (!dateValue) return null;

    const dateOnly = /^([0-9]{4})-([0-9]{2})-([0-9]{2})/.exec(dateValue);
    const date = dateOnly
      ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
      : new Date(dateValue);

    return Number.isNaN(date.getTime()) ? null : date;
  }

  /** `silent`: relee sin reemplazar la tabla por el esqueleto de carga. */
  async loadClients({ silent = false }: { silent?: boolean } = {}): Promise<void> {
    const loadSequence = ++this.clientLoadSequence;
    // Si reemplaza a una carga visible que no terminó, se comporta como ella.
    const quiet = silent && !this.isLoading;
    if (!quiet) this.isLoading = true;
    this.cdr.markForCheck();

    if (!this.offlineService.isOnline) {
      // Load from IndexedDB cache. La copia local trae importes que el Observador no ve.
      const cached = this.isObserver ? [] : await this.idb.getCachedClients();
      if (this.isObserver) this.showToastNotification('Sin conexión: no se pueden consultar los clientes.', 'error');
      if (loadSequence !== this.clientLoadSequence) return;
      
      // We map the cached Client model (which is simple) to the TableClient format as best as possible
      const term = this.searchClientes.trim().toLocaleLowerCase('es-AR');
      const cuitTerm = term.replace(/[- .]/g, '');
      const isCuitSearch = /^[0-9]+$/.test(cuitTerm);
      const isTrexAlias = term.replace(/ /g, '') === 'trex';
      const filtered = cached
        .filter(c => this.matchesCachedClientFilters(c))
        .filter(c => !term ||
          (isTrexAlias && c.paymentIdentifier === 7.87) ||
          c.fullName.toLocaleLowerCase('es-AR').includes(term) ||
          (c.paymentIdentifier?.toString().includes(term) ?? false) ||
          (c.lockerIdentifiers?.some(identifier => identifier.toLocaleLowerCase('es-AR').includes(term)) ?? false) ||
          (c.dni?.startsWith(term) ?? false) ||
          (c.cuit?.startsWith(term) ?? false) ||
          (isCuitSearch && (c.cuit?.replace(/[- .]/g, '').startsWith(cuitTerm) ?? false)) ||
          (c.emails?.some(email => email.toLocaleLowerCase('es-AR').startsWith(term)) ?? false)
        )
        .map(c => ({
        id: c.id,
        fullName: c.fullName,
        paymentIdentifier: c.paymentIdentifier ?? 0,
        balance: c.balance ?? 0,
        currentRent: c.currentRent ?? 0,
        previousBalance: c.previousBalance ?? 0,
        pendingSurcharge: c.pendingSurcharge ?? 0,
        departureStatus: c.departureStatus ?? null,
        interestAmount: c.interestAmount ?? 0,
        lastGeneratedMonthYear: c.lastGeneratedMonthYear,
        lastRentPending: c.lastRentPending,
        color: c.color,
        status: c.status ?? (c.active ? 'Al día' : 'Baja'),
        nextPaymentDay: this.parseCachedDate(c.nextPaymentDay),
        needsNextRentPlanning: c.needsNextRentPlanning ?? false,
        active: c.active ?? true,
        phone1: '',
        email: c.emails?.[0] ?? '',
        lockers: c.lockerIdentifiers ?? [],
        registrationDate: new Date(),
        documentType: '',
        documentNumber: '',
        comment: '',
        commentUpdatedAt: new Date(),
        preferredPaymentMethodId: c.preferredPaymentMethodId ?? 0,
        billingTypeId: c.billingTypeId ?? 0,
        ivaCondition: c.ivaCondition ?? '',
        dni: c.dni ?? '',
        cuit: c.cuit ?? ''
      } as unknown as TableClient));

      this.clientes = filtered;
      this.totalClientes = filtered.length;
      this.precomputeClientProps();
      this.calculateTotals();
      this.isLoading = false;
      this.cdr.markForCheck();
      return;
    }

    const request: GetClientsRequest = {
      pageNumber: this.currentPageClientes,
      pageSize: this.itemsPerPageClientes,
      sortField: this.sortFieldClientes,
      sortDirection: this.sortDirectionClientes,
      searchTerm: this.searchClientes || undefined,
      statusFilter: this.filterEstadoClientes === 'Todos' ? undefined : this.filterEstadoClientes,
      arrearsLevels: this.selectedArrearsLevels.length ? this.selectedArrearsLevels : undefined,
      excludedArrearsLevels: this.excludedArrearsLevels.length ? this.excludedArrearsLevels : undefined,
      active: !this.showInactivos,
      warehouseIds: this.selectedWarehouseIds.length > 0 ? this.selectedWarehouseIds : undefined,
      excludedWarehouseIds: this.excludedWarehouseIds.length > 0 ? this.excludedWarehouseIds : undefined,
      advancedFilters: this.selectedQuickFilters.length > 0 ? this.selectedQuickFilters : undefined,
      excludedAdvancedFilters: this.excludedQuickFilters.length > 0 ? this.excludedQuickFilters : undefined,
      ivaConditions: this.selectedIvaConditions.length > 0 ? this.selectedIvaConditions : undefined,
      excludedIvaConditions: this.excludedIvaConditions.length > 0 ? this.excludedIvaConditions : undefined,
      billingTypeIds: this.selectedBillingTypeIds.length > 0 ? this.selectedBillingTypeIds : undefined,
      excludedBillingTypeIds: this.excludedBillingTypeIds.length > 0 ? this.excludedBillingTypeIds : undefined,
      preferredPaymentMethodIds: this.selectedPaymentMethodIds.length > 0 ? this.selectedPaymentMethodIds : undefined,
      excludedPreferredPaymentMethodIds: this.excludedPaymentMethodIds.length > 0 ? this.excludedPaymentMethodIds : undefined,
      lockerTypeIds: this.selectedLockerTypeIds.length > 0 ? this.selectedLockerTypeIds : undefined,
      excludedLockerTypeIds: this.excludedLockerTypeIds.length > 0 ? this.excludedLockerTypeIds : undefined,
      paymentDays: this.selectedPaymentDays.length > 0 ? this.selectedPaymentDays : undefined,
      excludedPaymentDays: this.excludedPaymentDays.length > 0 ? this.excludedPaymentDays : undefined
    };

    try {
      // Con la proyección en pantalla, la lectura silenciosa cambia filas y proyección juntas:
      // si cualquiera falla queda todo como estaba y nunca se mezclan cifras de distinto momento.
      const projectionRequest = quiet && this.projectionReady ? ++this.projectionRequestId : null;
      const [result, projected] = await Promise.all([
        firstValueFrom(this.clientService.getTableClients(request)),
        projectionRequest === null ? null : firstValueFrom(this.clientService.getProjectedNextMonth()),
      ]);
      if (loadSequence !== this.clientLoadSequence) return;
      if (projected && projectionRequest === this.projectionRequestId) this.storeProjection(projected);
      this.clientes = result.items;
      this.totalClientes = result.totalCount;
      this.precomputeClientProps();
      this.applyProjection();
      this.isLoading = false;
      this.cdr.markForCheck();
      void this.ensureProjection();
    } catch (err) {
      if (loadSequence !== this.clientLoadSequence) return;
      console.error('Error al cargar clientes:', err);
      this.isLoading = false;
      this.cdr.markForCheck();
    }
  }

  get totalPages(): number {
    return Math.ceil(this.totalClientes / this.itemsPerPageClientes);
  }

  calculateTotals(): void {
    this.totals = {
      previousBalance: 0,
      interestAmount: 0,
      currentRent: 0,
      balance: 0,
      activePaymentIdentifiers: 0,
      currentRentWithActivePaymentIdentifiers: 0,
      balanceWithActivePaymentIdentifiers: 0
    };

    // Recorremos el array 'clientes' que es el que se muestra en la tabla
    // (con la proyección activa, los importes son los proyectados).
    const projected = this.projectionActive;
    this.totals.previousBalance = sumDisplayedAmounts(this.clientes, 'previousBalance', projected);
    this.totals.interestAmount = sumDisplayedAmounts(this.clientes, 'interestAmount', projected);
    this.totals.currentRent = sumDisplayedAmounts(this.clientes, 'currentRent', projected);
    this.totals.balance = sumDisplayedAmounts(this.clientes, 'balance', projected);

    this.clientes.forEach(cliente => {
      if (cliente.active !== false && cliente.status !== 'Baja') {
        this.totals.activePaymentIdentifiers += Number(cliente.paymentIdentifier) || 0;
      }
    });

    this.totals.currentRentWithActivePaymentIdentifiers =
      this.totals.currentRent + this.totals.activePaymentIdentifiers - 0.02;
    this.totals.balanceWithActivePaymentIdentifiers =
      this.totals.balance - this.totals.activePaymentIdentifiers;
  }

  trackByClientId(index: number, cliente: TableClient): number {
    return cliente.id;
  }

  private precomputeClientProps(): void {
    const now = new Date();
    const nowVal = now.getFullYear() * 12 + now.getMonth();
    for (const c of this.clientes) {
      // Precompute isFutureMonth
      if (c.nextPaymentDay) {
        const d = new Date(c.nextPaymentDay);
        const dVal = d.getFullYear() * 12 + d.getMonth();
        c._isFutureMonth = dVal > nowVal;
      } else {
        c._isFutureMonth = false;
      }
      // Precompute color styles
      if (c.color) {
        c._bgColor = c.color + '15';
        c._colorLight = c.color + 'B3';
      } else {
        c._bgColor = '';
        c._colorLight = null;
      }
      this.applyPaymentMethodBadge(c);
    }
  }

  /** B = banco/transferencia, E = efectivo, MP = Mercado Pago (en producción el método se llama «MP»). */
  private applyPaymentMethodBadge(c: TableClient): void {
    const id = c.preferredPaymentMethodId ?? 0;
    // Offline la fila trae sólo el id: el nombre sale del catálogo de métodos.
    const name = (c.preferredPaymentMethod || (id > 0 ? this.paymentMethods.find(p => p.id === id)?.name : '') || '').trim();
    if (!name) {
      c._paymentMethodCode = null;
      c._paymentMethodName = null;
      c._paymentMethodTone = null;
      return;
    }
    const key = name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    let code: string;
    let tone: 'bank' | 'cash' | 'mp' | 'other';
    if (key === 'mp' || key.includes('mercado')) {
      code = 'MP'; tone = 'mp';
    } else if (key.includes('efectivo')) {
      code = 'E'; tone = 'cash';
    } else if (key.includes('transfer') || key.includes('banc')) {
      code = 'B'; tone = 'bank';
    } else {
      code = name.split(/\s+/).map(w => w.charAt(0)).join('').slice(0, 2).toUpperCase();
      tone = 'other';
    }
    c._paymentMethodCode = code;
    c._paymentMethodName = name;
    c._paymentMethodTone = tone;
  }

  handleSort(field: string): void {
    if (this.sortFieldClientes === field) {
      if (this.sortDirectionClientes === 'asc') {
        this.sortDirectionClientes = 'desc';
      } else {
        this.sortFieldClientes = 'PaymentIdentifier';
        this.sortDirectionClientes = 'asc';
      }
    } else {
      this.sortFieldClientes = field;
      this.sortDirectionClientes = 'asc';
    }

    // With the projection on, the amount columns hold projected figures that the server
    // cannot sort: reorder the loaded rows instead.
    if (this.projectionReady && projectableSortColumn(this.sortFieldClientes)) {
      this.applyProjection();
      return;
    }

    this.loadClients();
  }

  // --- Next-month projection ---

  /** The view is on and applicable: active clients only, and the calculation needs the API. */
  get projectionActive(): boolean {
    return this.showProjected && this.canProject;
  }

  get canProject(): boolean {
    return !this.isObserver && !this.showInactivos && this.offlineService.isOnline;
  }

  get projectionReady(): boolean {
    return this.projectionActive && !this.projectionLoading && !this.projectionError && this.projection.size > 0;
  }

  toggleProjected(): void {
    if (!this.canProject) return;
    this.showProjected = !this.showProjected;

    if (this.showProjected) {
      this.applyProjection();
      void this.ensureProjection();
      return;
    }

    // Drop a calculation still running and go back to the server's order of the amount columns.
    this.projectionRequestId++;
    this.projectionInFlight = false;
    this.projectionLoading = false;
    this.projectionError = false;
    if (projectableSortColumn(this.sortFieldClientes)) {
      void this.loadClients();
    } else {
      this.applyProjection();
    }
  }

  retryProjection(): void {
    void this.ensureProjection(true);
  }

  /** Payments, edits and departures change the figures: forget the last calculation. */
  private invalidateProjection(): void {
    this.projectionRequestId++;
    this.projectionInFlight = false;
    this.projectionLoadedAt = 0;
    this.projection = new Map();
    this.projectionLoading = this.projectionActive;
    this.applyProjection();
  }

  private async ensureProjection(force = false): Promise<void> {
    if (!this.projectionActive) return;
    const fresh = this.projectionLoadedAt > 0 && Date.now() - this.projectionLoadedAt < this.projectionTtlMs;
    if (!force && (fresh || this.projectionInFlight)) return;

    const requestId = ++this.projectionRequestId;
    this.projectionInFlight = true;
    this.projectionLoading = true;
    this.projectionError = false;
    this.applyProjection();

    try {
      const result = await firstValueFrom(this.clientService.getProjectedNextMonth());
      if (requestId !== this.projectionRequestId) return;
      this.storeProjection(result);
    } catch (error) {
      if (requestId !== this.projectionRequestId) return;
      console.error('Error al calcular la proyección del mes siguiente:', error);
      this.projection = new Map();
      this.projectionLoadedAt = 0;
      this.projectionError = true;
    }

    this.projectionInFlight = false;
    this.projectionLoading = false;
    this.applyProjection();
  }

  private storeProjection(result: ClientProjectedNextMonthResult): void {
    this.projection = new Map(result.items.map(item => [item.clientId, item]));
    this.projectionTargetMonth = this.parseCachedDate(result.targetMonth);
    this.projectionLoadedAt = Date.now();
  }

  /** Attaches each client's projection (or clears it), reorders by projected amounts and refreshes totals. */
  private applyProjection(): void {
    const active = this.projectionActive;
    for (const cliente of this.clientes) {
      cliente._projection = active ? this.projection.get(cliente.id) ?? null : null;
    }
    if (this.projectionReady) {
      this.clientes = orderByProjectedAmount(this.clientes, this.sortFieldClientes, this.sortDirectionClientes, true);
    }
    this.projectionMissingCount = this.projectionReady ? this.clientes.filter(cliente => !cliente._projection).length : 0;
    this.projectionIncreaseFromDefaultCount = this.projectionReady ? this.clientes.filter(cliente => cliente._projection?.increaseFromDefault).length : 0;
    this.calculateTotals();
    this.cdr.markForCheck();
  }

  /** Why the projected rent differs from the current one. */
  projectedRentHint(cliente: TableClient): string {
    const projected = this.projectionActive ? cliente._projection : null;
    if (!projected) return '';
    if (projected.increasePercentage) {
      const percentage = projected.increasePercentage.toLocaleString('es-AR', { maximumFractionDigits: 2 });
      const increase = projected.increaseFromDefault ? 'el aumento predeterminado' : 'un aumento';
      return `Incluye ${increase} del ${percentage} %, redondeado hacia arriba según el medio de pago.`;
    }
    return '';
  }

  /** Amount shown in a column: the projected one while the view is on; null when unknown. */
  shownAmount(cliente: TableClient, column: ClientAmountColumn): number | null {
    return displayedAmount(cliente, column, this.projectionActive);
  }

  amountClass(cliente: TableClient, column: ClientAmountColumn): string {
    const value = this.shownAmount(cliente, column);
    if (value === null) return 'text-gray-400';
    switch (column) {
      case 'interestAmount': return value > 0 ? 'text-red-600' : 'text-gray-400';
      case 'currentRent': return value > 0 ? 'text-blue-700' : 'text-gray-400';
      default: return value >= 0 ? 'text-green-600' : 'text-red-600';
    }
  }

  /** The footer cannot add up figures that are still being calculated. */
  get totalsUnknown(): boolean {
    return this.projectionActive && (this.projectionLoading || this.projectionError);
  }

  onSearchChange(): void {
    this.searchSubject.next(this.searchClientes);
    this.calculateTotals();
    this.updateSearchUrl();
  }

  private updateSearchUrl(): void {
    const urlTree = this.router.createUrlTree([], {
      relativeTo: this.route,
      queryParams: { searchTerm: this.searchClientes || null },
      queryParamsHandling: 'merge'
    });
    this.location.replaceState(this.router.serializeUrl(urlTree));
  }

  onFilterChange(): void {
    this.currentPageClientes = 1; // Volver a pág 1
    this.loadClients();
    this.calculateTotals();
  }

  toggleInactivos(): void {
    this.showInactivos = !this.showInactivos;
    if (this.showInactivos) {
        this.filterEstadoClientes = 'Todos';
    }
    this.currentPageClientes = 1;
    // The projection only applies to active clients; coming back to them restores the view if it was on.
    this.loadClients();
  }

  onItemsPerPageChange(): void {
    this.currentPageClientes = 1;

    this.loadClients();
  }

  onPageChange(newPage: number): void {
    if (newPage > 0 && newPage <= this.totalPages) {
      this.currentPageClientes = newPage;

      this.loadClients();
    }
  }

  /** Deja búsqueda, estado, etiquetas, activos/bajas y página como al abrir la pantalla (el orden no se toca). */
  private clearFilterState(): void {
    this.selectedArrearsLevels = [];
    this.excludedArrearsLevels = [];
    this.searchClientes = '';
    this.filterEstadoClientes = 'Todos';
    this.selectedWarehouseIds = [];
    this.excludedWarehouseIds = [];
    this.selectedQuickFilters = [];
    this.excludedQuickFilters = [];
    this.selectedIvaConditions = [];
    this.excludedIvaConditions = [];
    this.selectedBillingTypeIds = [];
    this.excludedBillingTypeIds = [];
    this.selectedPaymentMethodIds = [];
    this.excludedPaymentMethodIds = [];
    this.selectedLockerTypeIds = [];
    this.excludedLockerTypeIds = [];
    this.selectedPaymentDays = [];
    this.excludedPaymentDays = [];
    this.showInactivos = false;
    this.currentPageClientes = 1;
    this.cdr.markForCheck();
  }

  handleResetFilters(): void {
    this.clearFilterState();
    this.sortFieldClientes = 'PaymentIdentifier';
    this.sortDirectionClientes = 'asc';

    this.loadClients();
  }
  
  getEstadoBadgeColor(estado: string): string {
    if (!estado) return 'bg-gray-100 text-gray-800';

    if (estado.startsWith('Moroso')) {
      return 'bg-red-100 text-red-800';
    }

    const colors: Record<string, string> = {
      'Al día': 'bg-green-100 text-green-800',
      'Pendiente': 'bg-yellow-100 text-yellow-800',
      'Baja': 'bg-gray-200 text-gray-800',
    };

    return colors[estado] || 'bg-gray-100 text-gray-800';
  }

  getEstadoIcon(estado: string): string {
    if (!estado) return 'help-circle';

    if (estado.startsWith('Moroso')) {
      return 'alert-triangle';
    }

    const icons: Record<string, string> = {
      'Al día': 'check-circle',
      'Pendiente': 'clock',
      'Baja': 'user-x',
    };

    return icons[estado] || 'help-circle';
  }

  getDisplayStatus(status: string): string {
    if (!status) return '';

    if (status.startsWith('Moroso N')) {
      const nivel = parseInt(status.replace('Moroso N', ''), 10);
      
      if (nivel > 3) {
        return 'Moroso N3';
      }
    }
    return status;
  }

  getDocumentoBadgeColor(documento: string): string {
    const colors: Record<string, string> = {
      SF: 'bg-blue-100 text-blue-800',
      FB: 'bg-green-100 text-green-800',
      FA: 'bg-purple-100 text-purple-800',
      FBN: 'bg-orange-100 text-orange-800',
    };

    return colors[documento] || 'bg-gray-100 text-gray-800';
  }

  // --- Métodos de Interacción con el Modal ---
  openNewClientModal(): void {
    this.isReactivationMode = false;
    this.clientToEdit = null;
    this.showNewClientModal = true;
  }

  editClientFromDetail(): void {
    if (!this.clientToView || this.authService.isObserver()) return;

    this.isReactivationMode = false;
    this.clientToEdit = this.clientToView;
    this.closeDetailClientModal();
    this.showNewClientModal = true;
    this.cdr.markForCheck();
  }

  closeNewClientModal(): void {
    this.showNewClientModal = false;
    this.clientToEdit = null;
    this.reactivationBalanceDecision = null;
    this.isReactivationMode = false;
  }

  onClientSaveSuccess(): void {
    this.showToastNotification(this.isReactivationMode ? 'Cliente reactivado correctamente.' : '¡Cliente guardado exitosamente!', 'success');
    this.closeNewClientModal();
    this.invalidateProjection();
    this.loadClients();
    this.loadStatistics();
  }

  private showToastNotification(
    message: string,
    type: 'success' | 'error'
  ): void {
    this.toastMessage = message;
    this.toastType = type;
    this.showToast = true;
    this.cdr.markForCheck();
    setTimeout(() => {
      this.showToast = false;
      this.cdr.markForCheck();
    }, 3000);
  }

  getSortIcon(field: string): string {
    if (this.sortFieldClientes !== field) {
      return 'arrow-up-down'; // Ícono neutral para columnas no activas
    }
    return this.sortDirectionClientes === 'asc' ? 'arrow-up' : 'arrow-down';
  }

  // --- Methods for Detail Client Modal ---
  openDetailClientModal(clientId: number, startPaymentPlanning = false): void {
    this.clientService
      .getClientDetailById(clientId)
      .subscribe((clientDetail) => {
        this.startPaymentPlanningOnDetail = startPaymentPlanning;
        this.clientToView = clientDetail;
        this.showDetailClientModal = true;
        this.cdr.markForCheck();
      });
  }

  closeDetailClientModal(): void {
    this.showDetailClientModal = false;
    this.clientToView = null;
    this.startPaymentPlanningOnDetail = false;
  }

  loadStatistics(): void {
    this.statisticsService.getClientStatistics().subscribe({
      next: (stats) => {
        this.estadisticas = stats;
        this.cdr.markForCheck();
      },
      error: (err) => console.error('Error cargando estadísticas:', err)
    });
  }

  public onReactivateClient(cliente: TableClient): void {
    if (this.authService.isObserver() || this.clientToReactivate) return;
    this.reactivationBalanceDecision = null;
    this.clientToReactivate = cliente;
    this.cdr.markForCheck();
  }

  public onReactivationPrepared(result: ClientReactivationPrepared): void {
    this.clientToReactivate = null;
    this.reactivationBalanceDecision = result.decision;
    this.isReactivationMode = true;
    this.clientToEdit = result.clientDetail;
    this.showNewClientModal = true;
    this.cdr.markForCheck();
  }

  onClientDataUpdated(clientId: number): void {
    this.invalidateProjection();
    this.loadClients();

    this.loadStatistics();

    this.clientService.getClientDetailById(clientId).subscribe((clientDetail) => {
      this.clientToView = clientDetail;
      this.cdr.markForCheck();
    });
  }

  onCommentMouseEnter(cliente: TableClient): void {
    this.ngZone.runOutsideAngular(() => {
      if (this.commentLeaveTimer) {
        clearTimeout(this.commentLeaveTimer);
        this.commentLeaveTimer = null;
      }

      if (this.activeCommentClient === cliente) return;

      if (this.commentHoverTimer) {
        clearTimeout(this.commentHoverTimer);
      }

      this.commentHoverTimer = setTimeout(() => {
        this.ngZone.run(() => {
          if (this.activeCommentClient && !this.isCommentPinned && this.activeCommentClient !== cliente) {
            this.closeComment(this.activeCommentClient);
          }
          this.activeCommentClient = cliente;
          this.isCommentPinned = false;
          this.cdr.markForCheck();
          setTimeout(() => {
            const activeTextarea = document.getElementById('client-comment-' + cliente.id) as HTMLTextAreaElement;
            if (activeTextarea) {
              activeTextarea.style.height = 'auto';
              activeTextarea.style.height = activeTextarea.scrollHeight + 'px';
            }
          }, 0);
        });
      }, 400);
    });
  }

  onCommentMouseLeave(cliente: TableClient): void {
    this.ngZone.runOutsideAngular(() => {
      if (this.commentHoverTimer) {
        clearTimeout(this.commentHoverTimer);
        this.commentHoverTimer = null;
      }

      if (this.activeCommentClient === cliente && !this.isCommentPinned) {
        if (this.commentLeaveTimer) {
          clearTimeout(this.commentLeaveTimer);
        }
        this.commentLeaveTimer = setTimeout(() => {
          this.ngZone.run(() => {
            if (this.activeCommentClient === cliente && !this.isCommentPinned) {
              this.closeComment(cliente);
              this.cdr.markForCheck();
            }
          });
        }, 200);
      }
    });
  }

  pinComment(cliente: TableClient): void {
    if (this.commentLeaveTimer) {
      clearTimeout(this.commentLeaveTimer);
      this.commentLeaveTimer = null;
    }
    if (this.activeCommentClient === cliente) {
      this.isCommentPinned = true;
      setTimeout(() => {
        const activeTextarea = document.getElementById('client-comment-' + cliente.id) as HTMLTextAreaElement;
        if (activeTextarea && document.activeElement !== activeTextarea) {
          activeTextarea.focus();
        }
      }, 0);
    }
  }

  toggleComment(cliente: TableClient): void {
    if (this.commentHoverTimer) {
      clearTimeout(this.commentHoverTimer);
      this.commentHoverTimer = null;
    }
    if (this.commentLeaveTimer) {
      clearTimeout(this.commentLeaveTimer);
      this.commentLeaveTimer = null;
    }

    if (this.activeCommentClient === cliente) {
      if (this.isCommentPinned) {
        this.closeComment(cliente);
      } else {
        this.isCommentPinned = true;
        setTimeout(() => {
          const activeTextarea = document.getElementById('client-comment-' + cliente.id) as HTMLTextAreaElement;
          if (activeTextarea) {
            activeTextarea.focus();
          }
        }, 0);
      }
    } else {
      if (this.activeCommentClient) {
        this.closeComment(this.activeCommentClient);
      }
      this.activeCommentClient = cliente;
      this.isCommentPinned = true;
      setTimeout(() => {
        const activeTextarea = document.getElementById('client-comment-' + cliente.id) as HTMLTextAreaElement;
        if (activeTextarea) {
          activeTextarea.style.height = 'auto';
          activeTextarea.style.height = activeTextarea.scrollHeight + 'px';
          activeTextarea.focus();
        }
      }, 0);
    }
  }

  closeComment(cliente: TableClient): void {
    if (this.commentHoverTimer) {
      clearTimeout(this.commentHoverTimer);
      this.commentHoverTimer = null;
    }
    if (this.commentLeaveTimer) {
      clearTimeout(this.commentLeaveTimer);
      this.commentLeaveTimer = null;
    }
    this.activeCommentClient = null;
    this.isCommentPinned = false;
    this.onClientCommentChange(cliente);
  }

  deleteComment(cliente: TableClient): void {
    cliente.comment = '';
    cliente.commentUpdatedAt = new Date();
    this.closeComment(cliente);
  }

  onClientCommentInput(cliente: TableClient): void {
    cliente.commentUpdatedAt = new Date();
  }

  autoResizeTextarea(event: Event): void {
    const textarea = event.target as HTMLTextAreaElement;
    textarea.style.height = 'auto';
    textarea.style.height = textarea.scrollHeight + 'px';
  }

  onCommentEnter(event: Event, cliente: TableClient): void {
    event.preventDefault();
    this.closeComment(cliente);
  }

  /** Vista previa local mientras se arrastra en el selector; no guarda nada. */
  previewClientColor(cliente: TableClient, value: string): void {
    this.applyClientColor(cliente, value);
    this.cdr.markForCheck();
  }

  /** Confirma el color elegido (evento change del selector) y lo guarda. */
  onClientColorChange(cliente: TableClient, value?: string): void {
    this.applyClientColor(cliente, value === undefined ? (cliente.color ?? null) : value);
    this.cdr.markForCheck();
    this.clientService.updateClientColor(cliente.id, cliente.color).subscribe({
      error: () => { void this.showClientError('No se pudo guardar el color del cliente'); }
    });
  }

  private applyClientColor(cliente: TableClient, value: string | null): void {
    const color = value && value.trim() ? value.trim() : null;
    // Blanco = sin color
    cliente.color = color && color.toLowerCase() !== '#ffffff' ? color : (null as any);
    if (cliente.color) {
      cliente._bgColor = cliente.color + '15';
      cliente._colorLight = cliente.color + 'B3';
    } else {
      cliente._bgColor = '';
      cliente._colorLight = null;
    }
  }

  resetClientColor(cliente: TableClient): void {
    this.onClientColorChange(cliente, null as any);
  }

  getCellStyle(cliente: TableClient, position?: 'first' | 'last'): { [key: string]: string } {
    if (!cliente || !cliente.color) {
      return { 'border-bottom': '1px solid #e5e7eb' };
    }
    const color = cliente.color;
    const topBottomBorder = `1px solid ${color}B3`;
    const styles: { [key: string]: string } = {
      'border-top': topBottomBorder,
      'border-bottom': topBottomBorder
    };
    if (position === 'first') {
      styles['border-left'] = `3px solid ${color}`;
    } else if (position === 'last') {
      styles['border-right'] = topBottomBorder;
    }
    return styles;
  }

  /**
   * Cierra la nota abierta al hacer clic afuera. Se invoca desde `onDocumentClick`: Angular conserva un solo
   * `@HostListener('document:click')` por clase (el último declarado), así que no puede haber otro con este evento.
   */
  private closeCommentOnOutsideClick(event: Event): void {
    if (this.activeCommentClient) {
      const target = event.target as HTMLElement;
      if (!target.closest('.note-popup-container') && !target.closest('.note-toggle-btn')) {
        this.closeComment(this.activeCommentClient);
      }
    }
  }

  onClientCommentChange(cliente: TableClient): void {
    if (this.isObserver) return;
    if (!cliente.commentUpdatedAt) {
      cliente.commentUpdatedAt = new Date();
    }
    this.clientService.updateClientComment(cliente.id, cliente.comment).subscribe({
      error: () => { void this.showClientError('No se pudo guardar el comentario del cliente'); }
    });
  }

  private async showClientError(message: string): Promise<void> {
    const { default: Swal } = await import('../../shared/services/ui-alert.service');
    await Swal.fire('Error', message, 'error');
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

  isFutureMonthOrLater(date?: Date | string | null): boolean {
    if (!date) return false;
    const d = new Date(date);
    if (isNaN(d.getTime())) return false;
    const now = new Date();
    const dVal = d.getFullYear() * 12 + d.getMonth();
    const nowVal = now.getFullYear() * 12 + now.getMonth();
    return dVal > nowVal;
  }
}

