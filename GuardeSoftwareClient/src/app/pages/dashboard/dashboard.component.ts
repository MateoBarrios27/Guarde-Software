import { roundRentToPaymentStep } from '../../shared/utils/payment-planning.util';
import { Component, OnDestroy, OnInit, HostListener } from '@angular/core';
import { PendingRentalDTO } from '../../core/dtos/rental/PendingRentalDTO';
import { RentalService } from '../../core/services/rental-service/rental.service';
import { PaymentService } from '../../core/services/payment-service/payment.service';
import { CommonModule } from '@angular/common';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { PaymentIncreaseModalComponent } from '../../shared/components/payment-increase-modal/payment-increase-modal.component';
import { Payment } from '../../core/models/payment';
import { FormsModule } from '@angular/forms';
import { CreatePaymentDTO } from '../../core/dtos/payment/CreatePaymentDTO';
import { NgxPaginationModule } from 'ngx-pagination';
import { PaymentMethodService } from '../../core/services/paymentMethod-service/payment-method.service';
import { PaymentMethod } from '../../core/models/payment-method';
import Swal from '../../shared/services/ui-alert.service';
import { PdfGeneratorService } from '../../core/services/pdfGenerator-service/pdf-generator.service';
import { CurrencyFormatDirective } from '../../shared/directives/currency-format.directive';
import { Subscription } from 'rxjs';
import { PaymentCompletedNotice, PaymentPresenceService, PaymentPresenceUser } from '../../core/services/payment-presence/payment-presence.service';
import { DataRefreshService } from '../../core/services/data-refresh-service/data-refresh.service';
import { projectLatePaymentSurcharge } from '../../core/utils/late-payment-surcharge';
import { advanceCreditToApply, buildRentPreviewConcept, countIssuedMonths, resolveCoverageStart } from '../../shared/utils/payment-concept.util';
import { MonthlyInterestService } from '../../core/services/monthlyInterest-service/monthly-interest.service';
import { MonthlyInterestRule } from '../../core/utils/interest-rule';
import { AuthService } from '../../core/services/auth-service/auth.service';
import { OfflineService } from '../../core/services/offline-service/offline.service';
import { Router } from '@angular/router';

interface PaymentMonthBreakdown {
  year: number;
  month: number;
  label: string;
  amount: number;
}

@Component({
  selector: 'app-dashboard',
  imports: [CommonModule, IconComponent, PaymentIncreaseModalComponent, FormsModule, NgxPaginationModule, CurrencyFormatDirective],
  templateUrl: './dashboard.component.html',
  styleUrl: './dashboard.component.css'
})
export class DashboardComponent implements OnInit, OnDestroy {

  //Pagination
  page: number = 1;
  itemsPerPage: number = 10;

  page2: number = 1;
  itemsPerPage2: number = 10;

  //load tables
  pendingRentals: PendingRentalDTO[] = [];
  payments: Payment[] = [];
  paymentMethods: PaymentMethod[] = [];

  //filters
  searchPending: string = '';
  searchPayment: string = '';

  // Arrays filtered
  filteredPendingRentals: PendingRentalDTO[] = [];
  filteredPayments: Payment[] = [];

  //payments and modal
  showPaymentModal = false;
  selectedClientName = '';
  selectedPaymentIdentifier = 0;
  selectedBalance = 0;
  selectedPreviousBalance = 0;
  selectedCurrentRent = 0;
  selectedMonthsUnpaid = 0;
  public isCurrentMonthPaidFlag = false;
  receiptDateStr: string = '';
  
  //receipt modal
  showReceiptModal = false;
  receiptPaymentInfo: Payment | null = null;
  receiptConcepts: { description: string, amount: number }[] = [];
  receiptTotalAmountCustom: number = 0;

  //dto save payment
  paymentDto: CreatePaymentDTO = {
    clientId: 0,
    movementType: 'CREDITO',
    concept: 'Pago de alquiler',
    amount: 0,
    paymentMethodId: 0,
    date: new Date(),
    isAdvancePayment: false,
    advanceMonths: 0
  };

  manualDateEnabled = false;
  dateString: string = '';
  selectedPreferredPaymentId: number = 0;
  commision:number = 0;
  newAmount: number = 0;
  applyPaymentAdjustment = true;

  // --- VARIABLES PARA EL MODAL DE AUMENTO ---
  selectedIncreaseAnchorDate: string | null = null;
  hasIncreaseInPeriod: boolean = false;
  isIncreaseNextMonth: boolean = false;
  showIncreaseOverlay: boolean = false;
  increaseResolved: boolean = false;
  projectedNewRent: number = 0;
  projectedNextIncreaseDate: Date | null = null;
  increasePromptReason: string = '';
  increasePercentage: number = 0;
  currentIncreaseFlow: 'advance' | 'normal' | 'none' = 'none';
  isPreviousBalanceSelected: boolean = false;
  public selectedPendingSurcharge: number = 0;
  public selectedInterestAmount: number = 0;
  public selectedSurchargeAction: string = 'next_payment';
  public applyScenarioCInterest: boolean = false;
  public selectedNextPaymentDay: Date | string | null = null;
  public selectedClientNextIncreaseDay: Date | string | null = null;
  public customScenarioCInterest: number | null = null;
  public surchargeAmountWasOverridden = false;
  private paymentAmountManuallyEdited = false;
  public selectedClientLastMonth = '';
  public selectedClientLastRentPending: boolean | undefined;
  public selectedClientFirstOpenRentMonth = '';
  /** Saldo a favor descontado del monto sugerido de un adelanto. */
  public advanceCreditApplied = 0;
  public paymentMonthBreakdown: PaymentMonthBreakdown[] = [];
  public selectedClientFrequency = 4;
  public originalBaseRentCopy = 0;

  // Cola de aumentos confirmados, igual que en Finanzas.
  public increaseQueue: any[] = [];
  public confirmedIncreases: any[] = [];
  public currentPendingIncrease: any = null;
  public currentIncreaseStep = 0;
  otherPaymentViewers: PaymentPresenceUser[] = [];
  paymentCollision: PaymentCompletedNotice | null = null;
  isSubmittingPayment = false;
  private activePresenceClientId = 0;
  private readonly paymentPresenceSubscriptions = new Subscription();

  constructor(
    private rentalService: RentalService,
    private paymentService: PaymentService,
    private paymentMethodService: PaymentMethodService,
    private pdfGeneratorService: PdfGeneratorService,
    private paymentPresenceService: PaymentPresenceService,
    private dataRefresh: DataRefreshService,
    public authService: AuthService,
    private monthlyInterestService: MonthlyInterestService,
    private offlineService: OfflineService,
    private router: Router,
  ) {}

  ngOnInit(): void {
    this.monthlyInterestService.refresh();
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
      this.dataRefresh.watch(['clients', 'finances', 'catalog'], 'dashboard').subscribe(event => {
        if (event.domains.includes('catalog')) {
          this.loadPaymentMethods();
          this.monthlyInterestService.refresh();
        }
        if (event.domains.includes('clients') || event.domains.includes('finances')) {
          this.LoadPedingRentals();
          this.LoadPayments();
        }
      }),
    );
    if (!this.authService.isObserver()) {
      void this.paymentPresenceService.startConnection().catch(() => undefined);
    }
    this.LoadPedingRentals();
    this.LoadPayments();
    this.loadPaymentMethods();
  }

  ngOnDestroy(): void {
    if (this.activePresenceClientId) {
      void this.paymentPresenceService.leaveClientRoom(this.activePresenceClientId);
    }
    this.paymentPresenceSubscriptions.unsubscribe();
  }

  formatARS = (value: number) => {
    return new Intl.NumberFormat('es-AR', {
      style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2
    }).format(value);
  };

  formatARSInput(value: number): string {
    return new Intl.NumberFormat('es-AR', {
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

  LoadPedingRentals(): void{
    this.rentalService.getPendingRentals().subscribe({
      next: (data) => {
        this.pendingRentals = data;
        this.filterPendingRentals(); // conserva la búsqueda escrita
      },
      error: (err) => console.error('Error al cargar pendientes:', err)
    });
  }

  LoadPayments(): void{
    this.paymentService.getPayments().subscribe({
      next: (data) => {
        const sorted = data.sort((a, b) => {
        const dateA = new Date(a.paymentDate).getTime();
        const dateB = new Date(b.paymentDate).getTime();
        return dateB - dateA; 
      });
      this.payments = sorted;
      this.filterPayments();
      },
       error: (err) => console.error('Error al cargar payments:', err)
    });
  }

  loadPaymentMethods(): void {
    this.paymentMethodService.getPaymentMethods().subscribe({
      next: (data) =>{
        this.paymentMethods = data;
      },
      error: (err) => console.error('error al cargar los metodos de pago',err)
    });
  }

  getPaymentDay(): number {
    if (!this.paymentDto || !this.paymentDto.date) return new Date().getDate();
    return new Date(this.paymentDto.date).getDate();
  }

  /** Día y porcentaje de intereses del mes del pago (Configuración → Intereses por mora). */
  getPaymentInterestRule(): MonthlyInterestRule {
    return this.monthlyInterestService.ruleForDate(this.paymentDto?.date ?? new Date());
  }

  isNextPaymentInNextMonthOrLater(): boolean {
    const nextDate = this.selectedNextPaymentDay;
    if (!nextDate) return false;
    const d = new Date(nextDate);
    const payDate = new Date(this.paymentDto?.date || new Date());
    const nextMonthIndex = d.getFullYear() * 12 + d.getMonth();
    const payMonthIndex = payDate.getFullYear() * 12 + payDate.getMonth();
    return nextMonthIndex > payMonthIndex;
  }

  isPotentiallyDuplicate(): boolean {
    if (this.paymentDto?.isAdvancePayment || this.isPreviousBalanceSelected) return false;
    return this.isCurrentMonthPaidFlag || this.selectedBalance >= 0;
  }

  getSurchargeScenario(): 'A' | 'B' | 'C' | 'D' {
    if (this.isPreviousBalanceSelected) return 'D';
    const day = this.getPaymentDay();
    // Plazo del mes del pago (Configuración → Intereses por mora; por defecto hasta el día 10).
    const cutoff = this.getPaymentInterestRule().cutoffDay;
    const hasSurcharge = (this.selectedPendingSurcharge > 0);
    if (hasSurcharge && day <= cutoff) return 'A';
    if (hasSurcharge && day > cutoff) return 'B';
    if (!hasSurcharge && day > cutoff && this.selectedCurrentRent > 0 && !this.isCurrentMonthPaidFlag) return 'C';
    if (this.paymentDto?.isAdvancePayment) return 'D';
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
      Number(this.selectedCurrentRent || 0),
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

  getNamePaymentMethodById(id: number | string | null | undefined): string {
    if (id === null || id === undefined) return 'Desconocido';
    const numericId = Number(id);
    if (Number.isNaN(numericId)) return 'Desconocido';
    const method = this.paymentMethods.find(m => m.id === numericId);
    return method ? method.name : 'Desconocido';
  }

  openPaymentModalWith(item: any, updatePresence = true) { 
    if (!this.offlineService.isOnline) {
      void this.router.navigate(['/finances'], { queryParams: { autoOpenPayment: Number(item.clientId) } });
      return;
    }
    const nextClientId = Number(item.clientId ?? 0);
    if (updatePresence && this.activePresenceClientId && this.activePresenceClientId !== nextClientId) {
      void this.paymentPresenceService.leaveClientRoom(this.activePresenceClientId);
      this.activePresenceClientId = 0;
    }

    const now = new Date();

    this.selectedPreferredPaymentId = Number(item.preferredPayment ?? item.preferredPaymentMethodId ?? 1); 
    this.selectedClientName = item.clientName ?? '';
    this.selectedPaymentIdentifier = Number(item.paymentIdentifier ?? 0);
    this.selectedBalance = Number(item.balance ?? 0);
    this.selectedPreviousBalance = Number(item.previousBalance ?? 0);
    this.selectedCurrentRent = Number(item.currentRent ?? 0);
    this.selectedMonthsUnpaid = Number(item.monthsUnpaid ?? 0);
    this.selectedIncreaseAnchorDate = item.increaseAnchorDate ?? null;
    this.selectedPendingSurcharge = Number(item.pendingSurcharge ?? 0);
    this.selectedInterestAmount = Number(item.interestAmount ?? 0);
    this.selectedNextPaymentDay = item.nextPaymentDay ?? null;
    this.selectedClientNextIncreaseDay = item.nextIncreaseDay ?? item.increaseAnchorDate ?? null;
    this.selectedClientLastMonth = item.lastGeneratedMonthYear ?? '';
    this.selectedClientLastRentPending = item.lastRentPending ?? undefined;
    this.selectedClientFirstOpenRentMonth = item.firstOpenRentMonth ?? '';
    this.selectedClientFrequency = Number(item.increaseFrequencyMonths ?? 4) || 4;
    this.selectedSurchargeAction = 'next_payment';
    this.applyScenarioCInterest = true;
    this.customScenarioCInterest = null;
    this.surchargeAmountWasOverridden = false;
    
    this.increaseResolved = false;
    this.increasePercentage = 0;
    this.showIncreaseOverlay = false;
    this.currentIncreaseFlow = 'none';
    this.currentIncreaseStep = 0;
    this.increaseQueue = [];
    this.confirmedIncreases = [];
    this.currentPendingIncrease = null;
    this.originalBaseRentCopy = this.selectedCurrentRent;
    this.paymentMonthBreakdown = [];
    this.paymentAmountManuallyEdited = false;
    this.isPreviousBalanceSelected = false;

    this.isCurrentMonthPaidFlag = false;
    if (item.nextPaymentDay) {
      const nextDate = new Date(item.nextPaymentDay);
      if (!Number.isNaN(nextDate.getTime())) {
        const nextMonthValue = nextDate.getFullYear() * 100 + (nextDate.getMonth() + 1);
        const today = new Date();
        const currentMonthValue = today.getFullYear() * 100 + (today.getMonth() + 1);
        this.isCurrentMonthPaidFlag = nextMonthValue > currentMonthValue;
      }
    }

    // Sugerencia inteligente de monto
    const suggestedAmount = this.getSuggestedPaymentAmount();

    if (this.selectedPreviousBalance < 0 && suggestedAmount === Math.abs(Number(this.selectedPreviousBalance)) && suggestedAmount > 0) {
      this.isPreviousBalanceSelected = true;
    }

    this.applyPaymentAdjustment = true;
    this.paymentDto = {
      clientId: item.clientId ?? 0,
      movementType: 'CREDITO',
      concept: ` `,
      amount: suggestedAmount, 
      paymentMethodId: this.selectedPreferredPaymentId,
      date: new Date(),
      isAdvancePayment: false,
      advanceMonths: 0,
      skipFutureProjection: false,
      appliedIncreases: []
    };

    if (this.isPreviousBalanceSelected) {
      this.paymentDto.concept = 'Saldo anterior';
    } else {
      this.updateConceptFromDate(now);
    }
    this.dateString = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().split('T')[0];
    this.showPaymentModal = true;
    this.manualDateEnabled = false;

    this.checkIncreaseLogic();
    this.syncPaymentPreview();
    this.onAmountChange(this.paymentDto.amount);

    if (updatePresence) {
      this.paymentCollision = null;
      this.otherPaymentViewers = [];
      this.isSubmittingPayment = false;
      void this.joinPaymentPresence(this.paymentDto.clientId);
    }
  }

  @HostListener('document:keydown.escape', ['$event'])
  onEscapeKey(event: KeyboardEvent): void {
    if (this.showIncreaseOverlay) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.closeIncreaseModal();
      return;
    }
    if (this.showReceiptModal) {
      this.closeReceiptModal();
      return;
    }
    if (this.showPaymentModal) {
      this.closePaymentModal();
      return;
    }
  }

  closePaymentModal() { 
    const presenceClientId = this.activePresenceClientId;
    if (presenceClientId) {
      void this.paymentPresenceService.leaveClientRoom(presenceClientId);
      this.activePresenceClientId = 0;
    }

    this.showPaymentModal = false;
    this.selectedPreviousBalance = 0;
    this.selectedClientLastMonth = '';
    this.selectedClientLastRentPending = undefined;
    this.selectedClientFirstOpenRentMonth = '';
    this.advanceCreditApplied = 0;
    this.selectedClientNextIncreaseDay = null;
    this.selectedClientFrequency = 4;
    this.isCurrentMonthPaidFlag = false;
    this.paymentMonthBreakdown = [];
    this.paymentAmountManuallyEdited = false;
    this.manualDateEnabled = false;
    this.showIncreaseOverlay = false;
    this.currentIncreaseFlow = 'none';
    this.currentIncreaseStep = 0;
    this.increaseQueue = [];
    this.confirmedIncreases = [];
    this.currentPendingIncrease = null;
    this.originalBaseRentCopy = 0;
    this.paymentDto.isAdvancePayment = false;
    this.paymentDto.advanceMonths = 0;
    this.otherPaymentViewers = [];
    this.paymentCollision = null;
    this.isSubmittingPayment = false;
  }

  private async joinPaymentPresence(clientId: number): Promise<void> {
    if (!clientId) {
      return;
    }

    try {
      const snapshot = await this.paymentPresenceService.joinClientRoom(clientId);
      if (!snapshot || this.paymentDto.clientId !== clientId) {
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

      if (snapshot && this.paymentDto.clientId === clientId) {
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
    if (clientId !== this.paymentDto.clientId) {
      return;
    }

    const currentUserName = (localStorage.getItem('userName') ?? '').trim().toLowerCase();
    this.otherPaymentViewers = (viewers ?? []).filter(viewer =>
      !currentUserName || viewer.userName.trim().toLowerCase() !== currentUserName
    );
  }

  private handleExternalPayment(notice: PaymentCompletedNotice): void {
    if (!this.showPaymentModal || notice.clientId !== this.paymentDto.clientId) {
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
    this.LoadPedingRentals();
    this.LoadPayments();
  }

  private showPaymentCollisionAlert(notice: PaymentCompletedNotice, fallbackMessage?: string): void {
    const payer = notice.payerName || 'Otro usuario';
    const hasRecordedPayment = Number(notice.amount ?? 0) > 0;
    const collisionTitle = hasRecordedPayment ? 'Pago actualizado por otro usuario' : 'El estado de cuenta cambio';
    const collisionText = hasRecordedPayment
      ? undefined
      : (fallbackMessage ?? 'Actualiza los datos antes de continuar para no acreditar meses incorrectos.');
    const amount = this.formatARS(Number(notice.amount ?? 0));
    const time = notice.recordedAtUtc ? new Date(notice.recordedAtUtc).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }) : 'recién';

    Swal.fire({
      icon: 'warning',
      title: collisionTitle,
      text: hasRecordedPayment
        ? `${payer} registró un pago de ${amount} a las ${time}. Actualizá el estado antes de continuar para no acreditar meses incorrectos.`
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
    const clientId = this.paymentDto.clientId;
    if (!clientId) {
      return;
    }

    const snapshot = await this.paymentPresenceService.refreshClientState(clientId);
    if (snapshot && this.paymentDto.clientId === clientId) {
      this.paymentDto.expectedPaymentStateToken = snapshot.stateToken;
      this.handlePaymentPresenceChanged(clientId, snapshot.viewers);
    }

    this.paymentCollision = null;
    this.rentalService.getPendingRentals().subscribe({
      next: rentals => {
        this.pendingRentals = rentals;
        this.filteredPendingRentals = rentals;
        const refreshedRental = rentals.find(rental => rental.clientId === clientId);
        if (refreshedRental && this.showPaymentModal && this.paymentDto.clientId === clientId) {
          this.openPaymentModalWith(refreshedRental, false);
          if (snapshot) {
            this.paymentDto.expectedPaymentStateToken = snapshot.stateToken;
          }
        }
      },
      error: err => console.error('No se pudo actualizar el estado del cliente tras el conflicto.', err)
    });
    this.LoadPayments();
  }

  private handlePaymentConflictResponse(error: any): void {
    const details = error?.error ?? {};
    const notice: PaymentCompletedNotice = {
      clientId: Number(details.clientId ?? this.paymentDto.clientId),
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

  private getCommissionByMethodId(paymentMethodId: number): number {
    const id = Number(paymentMethodId);
    const method = this.paymentMethods.find(m => m.id === id);
    return method?.commission ?? 0; 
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

      if (this.selectedPreviousBalance !== 0 && (newAmount === Math.abs(Number(this.selectedPreviousBalance)) || this.newAmount === Math.abs(Number(this.selectedPreviousBalance))) && newAmount > 0) {
          this.isPreviousBalanceSelected = true;
          this.paymentDto.concept = 'Saldo anterior';
      } else if (this.isPreviousBalanceSelected && newAmount !== Math.abs(Number(this.selectedPreviousBalance)) && this.newAmount !== Math.abs(Number(this.selectedPreviousBalance))) {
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

      if (this.selectedPreviousBalance < 0 && debtCancelled === Math.abs(Number(this.selectedPreviousBalance)) && debtCancelled > 0) {
          this.isPreviousBalanceSelected = true;
          this.paymentDto.concept = 'Saldo anterior';
      } else if (this.isPreviousBalanceSelected && debtCancelled !== Math.abs(Number(this.selectedPreviousBalance))) {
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
    if (this.selectedPreviousBalance < 0) {
      this.paymentAmountManuallyEdited = true;
      this.isPreviousBalanceSelected = true;
      this.paymentDto.amount = Math.abs(Number(this.selectedPreviousBalance));
      this.paymentDto.concept = 'Saldo anterior';
      this.onAmountChange(this.paymentDto.amount);
    }
  }

  getAbsolutePreviousBalance(): number {
    return Math.abs(Number(this.selectedPreviousBalance ?? 0));
  }

  getTotalDebtAmount(): number {
    return this.isCurrentMonthPaidFlag
      ? (this.selectedBalance < 0 ? Math.abs(this.selectedBalance) : 0)
      : (this.selectedBalance < 0 ? Math.abs(this.selectedBalance) : this.selectedCurrentRent);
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

  filterPendingRentals(): void {
    const term = this.searchPending.toLowerCase().trim();
    this.filteredPendingRentals = this.pendingRentals.filter(item => {
      const clientName = (item.clientName ?? '').toString().toLowerCase();
      const paymentIdentifier = (item.paymentIdentifier ?? '').toString().toLowerCase();
      const lockerIdentifiers = (item.lockerIdentifiers ?? '').toString().toLowerCase();
      return (clientName.includes(term) || paymentIdentifier.includes(term) || lockerIdentifiers.includes(term));
    });
  }

  filterPayments(): void {
    const term = this.searchPayment.toLowerCase().trim();
    this.filteredPayments = this.payments.filter(item => {
      const clientName = (item.clientName ?? '').toString().toLowerCase();
      const paymentIdentifier = (item.paymentIdentifier ?? '').toString().toLowerCase();
      const paymentMethodId = (item.paymentMethodId ?? '').toString().toLowerCase();
      return (clientName.includes(term) || paymentIdentifier.includes(term) || paymentMethodId.includes(term));
    });
    this.filteredPayments.sort((a, b) => new Date(b.paymentDate).getTime() - new Date(a.paymentDate).getTime());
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

  private updateAdvanceConcept() {
    this.isPreviousBalanceSelected = false;
    this.syncPaymentPreview();
  }

  // =========================================================
  // --- LÓGICA DE AUMENTOS Y PAGOS ADELANTADOS (ACTUALIZADA) ---
  // =========================================================

  private roundRentAmount(targetAmount: number, methodName: string, originalRent: number, targetPercentage: number): number {
    if (targetAmount === 0 || targetPercentage <= 0 || originalRent <= 0) return targetAmount;
    return roundRentToPaymentStep(targetAmount, methodName);
  }

  private updateProjectedDate() {
    const stepMonths = (this.selectedClientFrequency || 4) - 1;

    if (this.currentIncreaseFlow === 'advance' && this.currentPendingIncrease) {
      const nextDate = this.addMonths(
        this.currentPendingIncrease.year,
        this.currentPendingIncrease.month,
        stepMonths);
      this.projectedNextIncreaseDate = new Date(nextDate.year, nextDate.month - 1, 1);
    } else if (this.selectedIncreaseAnchorDate) {
      const currentAnchor = new Date(this.selectedIncreaseAnchorDate);
      this.projectedNextIncreaseDate = new Date(
        currentAnchor.getFullYear(),
        currentAnchor.getMonth() + stepMonths,
        1);
    }
  }

  private getSelectedPaymentMonth(): { year: number; month: number } {
    if (this.manualDateEnabled && this.dateString) {
      const [year, month] = this.dateString.split('-').map(Number);
      return { year, month };
    }
    const baseDate = this.paymentDto.date ? new Date(this.paymentDto.date) : new Date();
    return { year: baseDate.getFullYear(), month: baseDate.getMonth() + 1 };
  }

  private parseMonthYear(value: string | null | undefined): { year: number; month: number } | null {
    const [mStr, yStr] = (value ?? '').split('/');
    const month = Number.parseInt(mStr, 10);
    const year = Number.parseInt(yStr, 10);
    return Number.isFinite(month) && Number.isFinite(year) ? { year, month } : null;
  }

  private getCoverageStartMonth(): { year: number; month: number } {
    // Un respaldo anterior no informa si el alquiler está pendiente: se deduce del saldo.
    return resolveCoverageStart(
      this.parseMonthYear(this.selectedClientLastMonth),
      this.selectedClientLastRentPending ?? this.selectedBalance < 0,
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

  private getMonthName(month: number): string {
    const monthNames = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    return monthNames[Math.max(0, Math.min(11, month - 1))];
  }

  private formatMonthLabel(year: number, month: number): string {
    return `${this.getMonthName(month)} ${year}`;
  }

  private getSuggestedPaymentAmount(): number {
    if (this.selectedBalance < 0) {
      return Math.abs(this.selectedBalance);
    }

    if (this.isCurrentMonthPaidFlag) return 0;
    return this.selectedCurrentRent;
  }

  private buildPaymentMonthBreakdown(): PaymentMonthBreakdown[] {
    if (!this.paymentDto.clientId) return [];

    const selectedMonths = this.paymentDto.isAdvancePayment && this.paymentDto.advanceMonths
      ? Math.max(1, this.paymentDto.advanceMonths)
      : 1;
    const coverageStart = this.getCoverageStartMonth();
    // Alquileres ya debitados dentro de la ventana (pago planificado): misma regla que Finanzas.
    const lastRent = this.selectedClientLastRentPending ? this.parseMonthYear(this.selectedClientLastMonth) : null;
    const issuedMonths = countIssuedMonths(coverageStart, lastRent);
    const monthsToCover = this.paymentDto.isAdvancePayment ? Math.max(selectedMonths, issuedMonths) : selectedMonths;
    const baseRent = Number(this.originalBaseRentCopy || this.selectedCurrentRent || 0);
    const currentDebt = this.selectedBalance < 0 ? Math.abs(Number(this.selectedBalance)) : 0;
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

      if (!(index === 0 && debtIsFirstMonth) && !alreadyIssued) {
        const sourceArray = this.paymentDto.appliedIncreases && this.paymentDto.appliedIncreases.length > 0
          ? this.paymentDto.appliedIncreases
          : this.increaseQueue;
        const activeIncrease = sourceArray
          .filter(inc => inc.newRentAmount !== undefined && (inc.year * 100 + inc.month) <= monthComparable)
          .sort((a, b) => (b.year * 100 + b.month) - (a.year * 100 + a.month))[0];

        if (activeIncrease?.newRentAmount) {
          amount = activeIncrease.newRentAmount;
        }
      }

      return {
        year: month.year,
        month: month.month,
        label: index === 0 && debtIsFirstMonth && issuedMonths > 1 && lastRent
          ? `${this.formatMonthLabel(month.year, month.month)} a ${this.formatMonthLabel(lastRent.year, lastRent.month)}`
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
    const onlyCharges = !this.paymentDto.isAdvancePayment && this.selectedBalance < 0
      && this.selectedClientLastRentPending === false && !!this.selectedClientLastMonth;
    this.paymentDto.concept = onlyCharges ? 'Saldo pendiente' : buildRentPreviewConcept(
      this.paymentMonthBreakdown.length > 0 ? this.paymentMonthBreakdown : [this.getSelectedPaymentMonth()]);
  }

  applyConfiguredIncrease(percentage: number): void {
    this.increasePercentage = percentage;
    this.calculateProjectedRent();
  }

  calculateProjectedRent() {
    const rent = this.selectedCurrentRent || 0;
    const perc = this.increasePercentage || 0;
    let newRent = rent + (rent * (perc / 100));

    const methodName = this.getNamePaymentMethodById(this.selectedPreferredPaymentId).toLowerCase();
    newRent = this.roundRentAmount(newRent, methodName, rent, perc);

    if (rent > 0) {
      const exactPerc = ((newRent - rent) / rent) * 100;
      this.increasePercentage = parseFloat(exactPerc.toFixed(4)); 
    }

    this.projectedNewRent = newRent;
    this.updateProjectedDate();
  }

  calculatePercentageFromRent() {
    const rent = this.selectedCurrentRent || 0;
    
    if (rent === 0) {
      this.increasePercentage = 0;
    } else {
      let newRent = this.projectedNewRent || 0;
      let perc = ((newRent - rent) / rent) * 100;
      this.increasePercentage = parseFloat(perc.toFixed(4));
    }
    
    this.updateProjectedDate();
  }

  onIncreasePercentageBlur() {
    const rent = this.selectedCurrentRent || 0;
    const perc = this.increasePercentage || 0;
    let newRent = rent + (rent * (perc / 100));

    const methodName = this.getNamePaymentMethodById(this.selectedPreferredPaymentId).toLowerCase();
    newRent = this.roundRentAmount(newRent, methodName, rent, perc);
      
    if (rent > 0) {
      this.increasePercentage = parseFloat((((newRent - rent) / rent) * 100).toFixed(4));
    }

    this.projectedNewRent = newRent;
    this.updateProjectedDate();
  }

  onProjectedRentBlur() {
    const rent = this.selectedCurrentRent || 0;
    let targetRent = this.projectedNewRent || 0;

    const methodName = this.getNamePaymentMethodById(this.selectedPreferredPaymentId).toLowerCase();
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

  checkIncreaseLogic() {
    this.increaseQueue = [];
    this.confirmedIncreases = [];
    this.hasIncreaseInPeriod = false;
    this.isIncreaseNextMonth = false;

    if (this.isPreviousBalanceSelected) return;

    if (!this.selectedIncreaseAnchorDate) return;

    const anchorString = this.selectedIncreaseAnchorDate.split('T')[0];
    const [aYear, aMonth] = anchorString.split('-').map(Number);
    let currentAnchorValue = aYear * 100 + aMonth;

    const coverageStart = this.getCoverageStartMonth();

    const monthsToCover = this.paymentDto.isAdvancePayment && this.paymentDto.advanceMonths
      ? Math.max(1, this.paymentDto.advanceMonths)
      : 1;

    let tempBaseRent = this.selectedCurrentRent;
    this.originalBaseRentCopy = this.selectedCurrentRent;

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

        const frequencyStep = Math.max(1, (this.selectedClientFrequency || 4) - 1);
        const advanced = this.addMonths(
          Math.floor(currentAnchorValue / 100),
          currentAnchorValue % 100,
          frequencyStep);
        currentAnchorValue = advanced.year * 100 + advanced.month;
      }
    }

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

  calculateAdvancePayment(): void {
    const suggestedAmount = this.getSuggestedPaymentAmount();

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
    this.advanceCreditApplied = advanceCreditToApply(monthsTotal, Number(this.selectedBalance));
    const totalToPay = Math.round((monthsTotal - this.advanceCreditApplied) * 100) / 100;

    this.paymentDto.amount = totalToPay;
    this.onAmountChange(totalToPay);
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

  // =========================================================
  // --- GUARDADO Y FLUJO DEL MODAL ---
  // =========================================================

  savePayment(dto: CreatePaymentDTO): void {
    if (!dto.amount || dto.amount <= 0) { Swal.fire({ icon: 'warning', title: 'Monto inválido', text: 'Debes ingresar un monto válido.'}); return; }
    if (!dto.paymentMethodId) { Swal.fire({ icon: 'warning', title: 'Método requerido', text: 'Seleccioná un método de pago.'}); return; }
    if (dto.isAdvancePayment && (!dto.advanceMonths || dto.advanceMonths < 1)) { Swal.fire({ icon: 'warning', title: 'Meses inválidos', text: 'Mínimo 1 mes.'}); return; }

    if (this.manualDateEnabled && this.dateString) {
      const [year, month, day] = this.dateString.split('-').map(Number);
      const currentTime = new Date();
      this.paymentDto.date = new Date(year, month - 1, day, currentTime.getHours(), currentTime.getMinutes(), currentTime.getSeconds());
    }

    this.checkIncreaseLogic();

    const isPriceLocked = this.paymentDto.isAdvancePayment
      && this.paymentDto.advanceMonths
      && this.paymentDto.advanceMonths >= 6;

    if (this.hasIncreaseInPeriod && !isPriceLocked && !this.increaseResolved) {
      this.currentIncreaseFlow = 'advance';
      this.processNextIncrease();
    } else {
      this.currentIncreaseFlow = 'none';
      this.showSummarySwal();
    }
  }

  processNextIncrease() {
    if (this.currentIncreaseStep < this.increaseQueue.length) {
      this.currentPendingIncrease = this.increaseQueue[this.currentIncreaseStep];

      if (this.currentPendingIncrease.isOnlyDebit) {
        this.increasePromptReason = `Al registrar este pago, el sistema debitará el mes de ${this.currentPendingIncrease.label} como deuda pendiente, al cual le corresponde una actualización de abono.`;
      } else {
        this.increasePromptReason = `Dentro de los meses que está pagando, el cliente tiene programado un aumento para ${this.currentPendingIncrease.label}.`;
      }

      this.selectedCurrentRent = this.currentPendingIncrease.baseRent;

      if (this.currentPendingIncrease.percentage !== undefined) {
        this.increasePercentage = this.currentPendingIncrease.percentage;
        this.projectedNewRent = this.currentPendingIncrease.newRentAmount;
      } else {
        this.increasePercentage = 0;
        this.projectedNewRent = this.selectedCurrentRent;
        this.calculateProjectedRent();
      }

      this.showIncreaseOverlay = true;
      return;
    }

    this.increaseResolved = true;
    this.showIncreaseOverlay = false;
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
      const currentIncrease = this.paymentDto.appliedIncreases.find(inc =>
        inc.year === coverageStart.year && inc.month === coverageStart.month);
      if (currentIncrease && !this.paymentAmountManuallyEdited) {
        // Igual que Finanzas: si se confirma el aumento del mes que se cobra,
        // el importe sugerido pasa al alquiler total actualizado.
        this.paymentDto.amount = currentIncrease.newRentAmount;
        this.onAmountChange(this.paymentDto.amount);
        this.syncPaymentPreview();
      }
    }

    this.showSummarySwal();
    this.selectedCurrentRent = this.originalBaseRentCopy;
  }

  confirmIncrease() {
    if (this.currentPendingIncrease) {
      this.currentPendingIncrease.percentage = this.increasePercentage;
      this.currentPendingIncrease.newRentAmount = this.projectedNewRent;

      if (this.currentIncreaseStep + 1 < this.increaseQueue.length) {
        this.increaseQueue[this.currentIncreaseStep + 1].baseRent = this.projectedNewRent;
      }
    }

    this.currentIncreaseStep++;
    this.processNextIncrease();
  }

  skipIncrease() {
    this.increaseQueue = [];
    this.confirmedIncreases = [];
    this.paymentDto.appliedIncreases = [];
    this.paymentDto.skipFutureProjection = true;

    this.increaseResolved = true;
    this.showIncreaseOverlay = false;
    this.selectedCurrentRent = this.originalBaseRentCopy;

    if (this.currentIncreaseFlow === 'advance') {
      if (!this.paymentAmountManuallyEdited) {
        this.calculateAdvancePayment();
      }
      this.showSummarySwal();
    } else {
      this.showSummarySwal();
    }
  }

  closeIncreaseModal(): void {
    if (this.isSubmittingPayment) return;
    this.showIncreaseOverlay = false;
    this.currentIncreaseFlow = 'none';
    this.increaseResolved = false;
    this.selectedCurrentRent = this.originalBaseRentCopy;
    this.currentIncreaseStep = 0;
    this.increaseQueue = [];
    this.confirmedIncreases = [];
    this.currentPendingIncrease = null;
    this.paymentDto.appliedIncreases = [];
    this.paymentDto.skipFutureProjection = false;
  }

  goBackFromIncrease() {
    if (this.currentIncreaseStep > 0) {
      this.currentIncreaseStep--;
      this.processNextIncrease();
      return;
    }

    this.showIncreaseOverlay = false;
    this.currentIncreaseFlow = 'none';
    this.increaseResolved = false;
    this.selectedCurrentRent = this.originalBaseRentCopy;
  }

  showSummarySwal() {
    const calc = this.getCalculatedAmounts(this.paymentDto.amount, this.paymentDto.paymentMethodId, this.selectedPreferredPaymentId);

    let commissionHtml = '';
    if (calc.isSurcharge) {
        commissionHtml = `<div class="flex justify-between items-center text-sm text-orange-700 font-semibold mt-3 pt-2.5 border-t border-gray-200"><span>Porción retenida por comisión / recargo</span><span class="font-bold">- ${this.formatARS(calc.difference)}</span></div>`;
    } else if (calc.isDiscount) {
        commissionHtml = `<div class="flex justify-between items-center text-sm text-emerald-700 font-semibold mt-3 pt-2.5 border-t border-gray-200"><span>Bonificación a favor aplicada</span><span class="font-bold">+ ${this.formatARS(calc.difference)}</span></div>`;
    } else {
        commissionHtml = `<div class="mt-3 pt-2.5 border-t border-gray-200 text-xs text-gray-500 font-medium flex items-center justify-between"><span>Método de pago habitual</span><span class="text-green-600 font-bold">Sin diferencias ($0.00)</span></div>`;
    }

    const clientName = this.selectedClientName || 'Cliente';
    const clientNumber = this.selectedPaymentIdentifier || '';
    const methodName = this.getNamePaymentMethodById(this.paymentDto.paymentMethodId);
    const dateStr = new Date(this.paymentDto.date).toLocaleDateString('es-AR');

    const scenario = this.getSurchargeScenario();
    const interestAmt = this.calculateInterestAmount();
    const isImmediate = (scenario === 'B' && this.selectedSurchargeAction === 'immediate') ||
                        (scenario === 'C' && this.applyScenarioCInterest && this.selectedSurchargeAction === 'immediate');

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
            <p class="text-xs text-emerald-700 mt-0.5">El recargo pendiente de <span class="font-bold">${this.formatARS(this.selectedPendingSurcharge)}</span> será eliminado automáticamente porque el pago se registra dentro del plazo (día ${this.getPaymentInterestRule().cutoffDay} o antes).</p>
          </div>
          <span class="pay-tone-green text-emerald-800 border border-emerald-300 px-2.5 py-1 rounded-lg text-[10px] font-semibold shrink-0">Día ≤ ${this.getPaymentInterestRule().cutoffDay}</span>
        </div>`;
    } else if (scenario === 'B') {
      surchargeBannerHtml = `
        <div class="payment-surcharge-notice pay-tone-muted border border-amber-200/80 p-4 rounded-xl mb-4 text-left shadow-2xs space-y-3">
          <div class="payment-surcharge-header flex items-start justify-between gap-3 border-b border-slate-200 pb-2.5">
            <div>
              <h4 class="text-xs font-bold text-amber-900 uppercase tracking-wider flex items-center gap-2">
                <span>Recargo por mora: ${this.formatARS(interestAmt)}</span>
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
                <span>Intereses por mora: ${this.formatARS(interestAmt)}</span>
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
              ${isImmediate ? 'Modificá este valor si el cliente entregó una suma diferente; la deuda neta cancelada se recalcula automáticamente.' : 'Modificá este valor si el cliente entregó una suma diferente.'}
            </p>
          </div>
        `;
    }

    const displayAmountEntered = calc.amountEntered + (isImmediate ? interestAmt : 0);
    const displayEquivalentDebtPaid = calc.equivalentDebtPaid + (isImmediate ? interestAmt : 0);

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

          ${warningBannerHtml}
          ${surchargeBannerHtml}
          ${moneyBoxesHtml}

          <!-- Tarjetas KPI (Dinero ingresado vs Deuda Cancelada) -->
          ${(!calc.isSurcharge && !calc.isDiscount) ? `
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
            <span id="swal-cobrado-display" class="text-lg font-black text-slate-900 tabular-nums shrink-0">${this.formatARS(displayAmountEntered)}</span>
            <span id="swal-debt-display" class="hidden">${this.formatARS(displayEquivalentDebtPaid)}</span>
          </div>
          ` : `
          <div class="grid grid-cols-2 gap-3 my-4">
            <div class="p-3 rounded-xl pay-tone-neutral border border-slate-200/80 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
              <div>
                <span class="text-[10px] font-bold text-slate-500 uppercase tracking-wider block leading-tight">Dinero Cobrado</span>
                <span class="text-[10px] text-slate-400 font-medium block leading-tight">Ingreso bruto a caja</span>
              </div>
              <span id="swal-cobrado-display" class="text-base sm:text-lg font-black text-slate-900 tabular-nums self-end sm:self-auto">${this.formatARS(displayAmountEntered)}</span>
            </div>
            <div class="p-3 rounded-xl ${calc.isDiscount ? 'pay-tone-green border-emerald-200/80' : 'pay-tone-blue border-indigo-200/80'} shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
              <div>
                <span class="text-[10px] font-bold ${calc.isDiscount ? 'text-emerald-700' : 'text-indigo-700'} uppercase tracking-wider block leading-tight">Deuda Cancelada</span>
                <span class="text-[10px] ${calc.isDiscount ? 'text-emerald-600' : 'text-indigo-600'} font-medium block leading-tight">Acreditación neta</span>
              </div>
              <span id="swal-debt-display" class="text-base sm:text-lg font-black ${calc.isDiscount ? 'text-emerald-900' : 'text-indigo-900'} tabular-nums self-end sm:self-auto">${this.formatARS(displayEquivalentDebtPaid)}</span>
            </div>
          </div>
          `}

          <!-- Desglose de Cuenta Corriente -->
          <div class="p-4 rounded-xl border border-gray-200/80 bg-white shadow-2xs">
            <div class="text-[11px] font-bold text-gray-400 mb-2 uppercase tracking-wider border-b border-gray-100 pb-2 flex items-center justify-between">
              <span>Desglose de Acreditación</span>
              <span>Monto</span>
            </div>
            <div class="flex justify-between items-center py-2 text-sm text-gray-800">
              <span class="font-bold">Acreditación base en cuenta</span>
              <span class="font-bold tabular-nums">${this.formatARS(calc.amountEntered)}</span>
            </div>
            ${isImmediate ? `<div class="flex justify-between items-center py-2 text-sm text-amber-800 font-medium border-t border-gray-100"><span>Interés por mora (cobrado en el acto)</span><span class="font-bold tabular-nums">+ ${this.formatARS(interestAmt)}</span></div>` : ''}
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

          const updateSummaryDisplays = (rawInputValue: number) => {
              const baseAmt = Math.max(0, rawInputValue - (isImmediate ? interestAmt : 0));
              const newCalc = this.getCalculatedAmounts(baseAmt, this.paymentDto.paymentMethodId, this.selectedPreferredPaymentId);
              const cobradoEl = document.getElementById('swal-cobrado-display');
              if (cobradoEl) cobradoEl.innerText = this.formatARS(newCalc.amountEntered + (isImmediate ? interestAmt : 0));
              const debtEl = document.getElementById('swal-debt-display');
              if (debtEl) debtEl.innerText = this.formatARS(newCalc.equivalentDebtPaid + (isImmediate ? interestAmt : 0));
          };

          const input = document.getElementById('swal-custom-amount') as HTMLInputElement;
          if (input) {
              this.attachCurrencyFormatListener(input, (newVal: number) => {
                  updateSummaryDisplays(newVal);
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
        // Si se cancela expresamente el resumen, descartamos la cola para que
        // el siguiente intento vuelva a evaluar los aumentos desde cero.
        this.paymentDto.appliedIncreases = [];
        this.increaseQueue = [];
        this.confirmedIncreases = [];
        this.paymentDto.skipFutureProjection = false;
        this.increaseResolved = false;
        this.selectedCurrentRent = this.originalBaseRentCopy;

        if (this.paymentDto.isAdvancePayment) {
          this.calculateAdvancePayment();
        }
      }
    });
  }

  async executeBackendCall(): Promise<void> {
    if (this.isSubmittingPayment) {
      return;
    }

    if (this.paymentCollision) {
      this.showPaymentCollisionAlert(this.paymentCollision);
      return;
    }

    this.isSubmittingPayment = true;
    if (!(await this.ensurePaymentStateToken())) {
      this.isSubmittingPayment = false;
      return;
    }

    const calc = this.getCalculatedAmounts(this.paymentDto.amount, this.paymentDto.paymentMethodId, this.selectedPreferredPaymentId);
    
    // Blindaje de TimeZone igual que en Finances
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

    this.paymentService.CreatePayment(payloadToSave).subscribe({
      next: (response: any) => {
        this.isSubmittingPayment = false;
        const recalculatedSurcharge = Number(response?.surchargeAmount ?? 0);
        const successText = response?.surchargeAction === 'next_payment' && recalculatedSurcharge > 0
          ? `El pago fue registrado. Se registró un débito de intereses de ${new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(recalculatedSurcharge)} para el próximo mes.`
          : 'El pago y el ajuste fueron registrados correctamente.';
        Swal.fire({ title: 'Pago registrado', text: successText, icon: 'success', confirmButtonColor: '#2563eb' });
        this.closePaymentModal();
        setTimeout(() => this.LoadPayments(), 100); 
        setTimeout(() => this.LoadPedingRentals(), 100);
      },
      error: (err) => {
        this.isSubmittingPayment = false;
        if (err?.paymentDecisionCancelled) {
          return;
        }
        console.error('Error al guardar payment:', err);
        if (err?.status === 409) {
          this.handlePaymentConflictResponse(err);
          return;
        }
        Swal.fire({ title: 'Error', text: 'Hubo un problema al registrar el pago.', icon: 'error', confirmButtonColor: '#2563eb' });
      }
    });
  }

  blurInput(event: Event): void {
    (event.target as HTMLElement).blur();
  }

  recalculateTotalAmount() {
    this.receiptTotalAmountCustom = this.receiptConcepts.reduce((acc, curr) => acc + (Number(curr.amount) || 0), 0);
  }

  openReceiptModal(item: Payment) {
    this.receiptPaymentInfo = item;
    const dt = new Date(item.paymentDate);
    const y = dt.getFullYear();
    const m = (dt.getMonth() + 1).toString().padStart(2, '0');
    const d = dt.getDate().toString().padStart(2, '0');
    this.receiptDateStr = `${y}-${m}-${d}`;

    this.receiptConcepts = [
      { description: 'SERVICIO DE BAULERAS', amount: item.amount }
    ];
    this.recalculateTotalAmount();
    this.showReceiptModal = true;
  }

  closeReceiptModal() {
    this.showReceiptModal = false;
    this.receiptPaymentInfo = null;
    this.receiptConcepts = [];
    this.receiptDateStr = '';
  }

  confirmGenerateReceipt() {
    if (!this.receiptPaymentInfo) return;
    if (this.receiptConcepts.some(c => !c.description.trim())) {
      Swal.fire('Atención', 'Todas las descripciones deben estar completas.', 'warning');
      return;
    }

    const [year, month, day] = this.receiptDateStr.split('-');
    const finalReceiptDate = `${day}/${month}/${year}`;

    this.pdfGeneratorService.generateBauleraReceipt({
      date: finalReceiptDate, 
      clientNumber: this.receiptPaymentInfo.paymentIdentifier ?? 0,
      clientName: this.receiptPaymentInfo.clientName ?? "",
      concepts: this.receiptConcepts,
      totalAmount: this.receiptTotalAmountCustom
    });
    this.closeReceiptModal();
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
}
