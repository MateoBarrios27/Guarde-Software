import { ChangePaymentMethodModalComponent } from '../change-payment-method-modal/change-payment-method-modal.component';
import {
  Component,
  OnInit,
  HostListener,
  ChangeDetectorRef,
  ChangeDetectionStrategy,
  OnDestroy,
  Input,
  Output,
  EventEmitter,
  OnChanges,
  SimpleChanges,
  WritableSignal,
  signal,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { A11yModule } from '@angular/cdk/a11y';
import {
  FormBuilder,
  FormGroup,
  FormArray,
  Validators,
  ReactiveFormsModule,
  AbstractControl 
} from '@angular/forms';
import { IconComponent } from '../icon/icon.component';
import { MonthPickerComponent } from '../month-picker/month-picker.component';
import Swal from '../../services/ui-alert.service';

// --- Modelos y Servicios ---
import { Locker } from '../../../core/models/locker';
import { Warehouse } from '../../../core/models/warehouse';
import { PaymentMethod } from '../../../core/models/payment-method';
import { LockerType } from '../../../core/models/locker-type';
import { ClientDetailDTO } from '../../../core/dtos/client/ClientDetailDTO';
import { SpaceRequestDetailDto } from '../../../core/dtos/rentalSpaceRequest/GetSpaceRequestDetailDto';
import { CreateClientDTO } from '../../../core/dtos/client/CreateClientDTO'; 
import { LockerService } from '../../../core/services/locker-service/locker.service';
import { WarehouseService } from '../../../core/services/warehouse-service/warehouse.service';
import { PaymentMethodService } from '../../../core/services/paymentMethod-service/payment-method.service';
import { LockerTypeService } from '../../../core/services/lockerType-service/locker-type.service';
import { ClientService, ReactivationBalanceDecision } from '../../../core/services/client-service/client.service';
import { forkJoin, Observable, of, Subject } from 'rxjs'; 
import { debounceTime, distinctUntilChanged, switchMap, catchError, takeUntil } from 'rxjs/operators';
import { BillingType } from '../../../core/models/billing-type.model';
import { BillingTypeService } from '../../../core/services/billingType-service/billing-type.service';
import { PhoneInputDto } from '../../../core/dtos/phone/PhoneInputDto';
import { CurrencyFormatDirective } from "../../directives/currency-format.directive";
import { AuthService } from '../../../core/services/auth-service/auth.service';
import { naturalIdentifierCollator } from '../../utils/natural-sort';

interface LockerOption extends Locker {
  warehouse: Warehouse | null;
  lockerType: LockerType | null;
  selected: boolean;
  disabled: boolean;
  occupantNames: string;
}

@Component({
  selector: 'app-create-client-modal',
  standalone: true,
  imports: [CommonModule, A11yModule, ReactiveFormsModule, IconComponent, MonthPickerComponent, CurrencyFormatDirective, ChangePaymentMethodModalComponent],
  templateUrl: './create-client-modal.component.html',
  styleUrl: './create-client-modal.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CreateClientModalComponent implements OnInit, OnChanges, OnDestroy {
  private readonly formReset$ = new Subject<void>();
  private readonly destroyed$ = new Subject<void>();
  private optionInputs: unknown[] = [];
  private cachedOptions: LockerOption[] = [];
  private cachedFilteredLockers: Locker[] = [];
  private indexInputs: unknown[] = [];
  private lockerDetails = new Map<number, { locker: Locker; warehouse: Warehouse | null; lockerType: LockerType | null }>();
  public showMethodChange = false;
  public methodChangeMessage = '';

  onMethodChanged(result: { method: PaymentMethod; amount: number; message: string }): void {
    this.newClientForm.patchValue({ metodoPago: result.method, montoManual: result.amount });
    if (this.clientData) {
      this.clientData = { ...this.clientData, preferredPaymentMethod: result.method.name, rentAmount: result.amount, currentRentAmount: result.amount };
      this._clientData = this.clientData;
    }
    this.showMethodChange = false;
    this.methodChangeMessage = `Cambio guardado. ${result.message}`;
  }

  private _clientData: ClientDetailDTO | null = null;
  public isEditMode = false; 

  @Input() isReactivation = false;
  @Input() reactivationBalanceDecision: ReactivationBalanceDecision | null = null;
  @Input() clientData: ClientDetailDTO | null = null;
  @Output() closeModal = new EventEmitter<void>();
  @Output() saveSuccess = new EventEmitter<void>();

  public newClientForm!: FormGroup;
  public identifierError: string | null = null;

  // --- Datos ---
  public warehouses: Warehouse[] = [];
  public allLockers: Locker[] = [];
  public availableLockers: Locker[] = [];
  public lockerTypes: LockerType[] = [];
  public paymentMethods: PaymentMethod[] = [];
  public billingTypes: BillingType[] = [];
  isLoading: boolean = false;
  public hasAttemptedSubmit = false;
  public reactivationError = '';
  public isSavingReactivation = false;

  @HostListener('document:keydown.escape')
  onReactivationEscape(): void {
    if (this.isReactivation && !this.isSavingReactivation) this.closeModal.emit();
  }

  private areBasicDataLoaded = false;
  public phonesSignal: WritableSignal<PhoneInputDto[]> = signal([
    { number: '', whatsapp: true },
  ]);

    public assignmentMode: 'request' | 'direct' = 'request';

  constructor(
    private fb: FormBuilder,
    private lockerService: LockerService,
    private warehouseService: WarehouseService,
    private paymentMethodService: PaymentMethodService,
    private lockerTypeService: LockerTypeService,
    private billingTypeService: BillingTypeService,
    private clientService: ClientService,
    private authService: AuthService,
    private cdr: ChangeDetectorRef
  ) {
    this.newClientForm = this.fb.group({});
  }

  ngOnInit(): void {
    this.loadFormData();
  }

  ngOnDestroy(): void {
    this.formReset$.next();
    this.formReset$.complete();
    this.destroyed$.next();
    this.destroyed$.complete();
  }

  ngOnChanges(changes: SimpleChanges): void {
    
    // Si cambia clientData o isReactivation, reinicializamos la lógica
    if (changes['clientData'] || changes['isReactivation']) {
        
        // Actualizamos variables locales
        this.showMethodChange = false;
        this.methodChangeMessage = '';
        this._clientData = this.clientData;
        this.isEditMode = !!this.clientData;

        // 1. Inicializar formulario (Aquí 'this.isReactivation' YA TIENE el valor correcto)
        this.initNewClientForm();

        // 2. Si ya tenemos los datos maestros (warehouses, etc), poblamos el form
        if (this.areBasicDataLoaded) {
            this.updateAvailableLockers();
            this.tryPopulateForm();
            this.cdr.markForCheck();
        }
    }
  }

  private loadFormData(): void {
    this.isLoading = true;
    this.areBasicDataLoaded = false;

    const commonObservables = {
      warehouses: this.warehouseService.getWarehouses(),
      paymentMethods: this.paymentMethodService.getPaymentMethods(),
      billingTypes: this.billingTypeService.getBillingTypes(),
      lockers: this.lockerService.getLockers(),           
      lockerTypes: this.lockerTypeService.getLockerTypes()
    };

    forkJoin(commonObservables).pipe(takeUntil(this.destroyed$)).subscribe({
      next: (results: any) => {
        this.warehouses = results.warehouses;
        this.paymentMethods = results.paymentMethods;
        this.billingTypes = results.billingTypes;
        this.lockerTypes = results.lockerTypes; 

        this.allLockers = results.lockers;
        this.updateAvailableLockers();

        this.areBasicDataLoaded = true;
        this.isLoading = false;
        
        this.tryPopulateForm();
        this.cdr.markForCheck();
      },
      error: (err) => {
        this.isLoading = false;
        this.cdr.markForCheck();
        console.error('Error cargando datos:', err);
        if (this.isReactivation) {
          this.reactivationError = 'No se pudieron cargar los datos necesarios. Cerrá el formulario e intentá nuevamente.';
          this.cdr.markForCheck();
        }
        else Swal.fire('Error', 'No se pudieron cargar los datos necesarios.', 'error');
      },
    });
  }

  private tryPopulateForm(): void {
    if (this.newClientForm && Object.keys(this.newClientForm.controls).length > 0) {
        
        if (this.isEditMode && this._clientData) {
            console.log('Poblando formulario. Reactivación:', this.isReactivation);
            this.populateForm(this._clientData);
        } else if (!this.isEditMode) {
            // Modo Creación
            this.newClientForm.get('isLegacyClient')?.enable();
            this.phonesSignal.set([{ number: '', whatsapp: true }]);
        }
    }
  }

  private initNewClientForm(): void {
    this.formReset$.next();
    this.hasAttemptedSubmit = false;

    // 1. Inicialización Base: TODOS los controles deben existir desde el principio
    const defaultMode = this.isReactivation ? 'keep_old' : (this.isEditMode ? 'manual' : 'auto');

    this.newClientForm = this.fb.group({
      numeroIdentificacion: [{ value: '', disabled: defaultMode !== 'manual' }],
      reactivationIdentifierMode: [defaultMode],
      nombreCompleto: ['', Validators.required],
      tipoDocumento: ['DNI'],
      numeroDocumento: ['', Validators.required],
      cuit: [''],
      emails: this.fb.array([
        this.fb.control('', [Validators.required, Validators.email]),
      ]),
      telefonos: this.fb.array([this.createPhoneGroup()]),
      direccion: ['', Validators.required],
      codigoPostal: [''],
      receiveCommunications: [true],
      condicionIVA: [null, Validators.required],
      metodoPago: [null, Validators.required],
      billingTypeId: [null, Validators.required],

      //legacy
      isLegacyClient: [false], 
      legacyStartDate: [{ value: null, disabled: true }],
      legacyInitialAmount: [{ value: null, disabled: true }],
      legacyNextIncreaseDate: [{ value: null, disabled: true }],
      isLegacy6MonthPromo: [{ value: false, disabled: true }],
      prepaidMonths: [{ value: null, disabled: true }],

      observaciones: [''],
      montoManual: [null,[Validators.required, Validators.min(0)]],
      proportionalMode: ['automatic'],
      proportionalDays: [this.getAutomaticProportionalDays()],
      proportionalAmount: [null],
      contractedM3: [0],
      occupiedSpaces: [null],

      // --- SIEMPRE INICIALIZAMOS LOS CONTROLES DE LOCKERS Y ESPACIOS ---
      spaceRequests: this.fb.array([]), // Para el modo 'request'
      lockersAsignados: this.fb.array([]), // Para el modo 'direct' o edición
      lockerSearch: [''],
      selectedWarehouse: ['all'],
      selectedLockerType: ['all'],
    });

    // 2. Suscripciones y lógica de negocio para los FormArrays
    
    this.newClientForm.get('reactivationIdentifierMode')?.valueChanges.pipe(takeUntil(this.formReset$), takeUntil(this.destroyed$)).subscribe((mode) => {
      const numCtrl = this.newClientForm.get('numeroIdentificacion');
      if (mode === 'manual') {
        numCtrl?.enable();
      } else if (mode === 'keep_old') {
        numCtrl?.disable();
        if (this.clientData?.paymentIdentifier) {
          numCtrl?.setValue(this.clientData.paymentIdentifier);
        }
      } else if (mode === 'auto') {
        numCtrl?.disable();
        numCtrl?.setValue('Cargando...');
        this.clientService.getNextPaymentIdentifier().pipe(takeUntil(this.formReset$), takeUntil(this.destroyed$)).subscribe({
          next: (res) => {
            if (this.newClientForm.get('reactivationIdentifierMode')?.value === 'auto') {
               numCtrl?.setValue(res.nextIdentifier);
               this.cdr.markForCheck();
            }
          },
          error: (err) => {
            console.error(err);
            numCtrl?.setValue('Error');
            this.cdr.markForCheck();
          }
        });
      }
    });

    if (defaultMode === 'auto') {
      this.newClientForm.get('reactivationIdentifierMode')?.updateValueAndValidity({ emitEvent: true });
    }

    this.newClientForm.get('numeroIdentificacion')?.valueChanges.pipe(
      debounceTime(400),
      distinctUntilChanged(),
      switchMap(value => {
        const mode = this.newClientForm.get('reactivationIdentifierMode')?.value;
        if (mode === 'manual' && value !== null && value !== '') {
          const excludeId = this.isEditMode ? this.clientData?.id : undefined;
          return this.clientService.checkPaymentIdentifierExists(Number(value), excludeId);
        }
        return of(null);
      }),
      takeUntil(this.formReset$), takeUntil(this.destroyed$)
    ).subscribe(res => {
      this.cdr.markForCheck();
      if (res?.exists) {
        this.identifierError = 'Este número ya está en uso por otro cliente.';
        this.newClientForm.get('numeroIdentificacion')?.setErrors({ taken: true });
      } else {
        this.identifierError = null;
        if (this.newClientForm.get('numeroIdentificacion')?.hasError('taken')) {
          const currentErrors = this.newClientForm.get('numeroIdentificacion')?.errors;
          if (currentErrors) {
            delete currentErrors['taken'];
            this.newClientForm.get('numeroIdentificacion')?.setErrors(Object.keys(currentErrors).length ? currentErrors : null);
          }
        }
      }
    });

    // A. Lógica para Lockers Físicos
    const lockersAsignados = this.newClientForm.get('lockersAsignados') as FormArray;
    lockersAsignados.valueChanges.pipe(takeUntil(this.formReset$), takeUntil(this.destroyed$)).subscribe((ids: (number | null)[]) => {
      const validIds = ids.filter((id): id is number => typeof id === 'number' && id > 0);
      
      // Solo recalculamos los M3 basados en lockers físicos si estamos editando
      // o si estamos creando en modo "directo"
      if (this.isEditMode || (!this.isEditMode && this.assignmentMode === 'direct')) {
          this.newClientForm.get('contractedM3')?.setValue(this.calculateTotalM3(validIds), { emitEvent: false });
      }
    });

    const spaceRequests = this.newClientForm.get('spaceRequests') as FormArray;
    if (!this.isEditMode || this.isReactivation) {
        this.addSpaceRequest();
        this.setAssignmentMode(this.assignmentMode);
    }
    
    spaceRequests.valueChanges.pipe(takeUntil(this.formReset$), takeUntil(this.destroyed$)).subscribe((requests: any[]) => {
      let totalM3 = 0;
      requests.forEach((req) => {
        const m3 = parseFloat(req.m3) || 0;
        const qty = parseInt(req.quantity, 10) || 0;
        totalM3 += m3 * qty;
      });
      
      // Solo recalculamos los M3 basados en solicitudes si estamos creando en modo "request"
      if (!this.isEditMode && this.assignmentMode === 'request') {
          this.newClientForm.get('contractedM3')?.setValue(totalM3, { emitEvent: false });
      }
    });

    // 3. Suscripción Legacy
    if (this.isEditMode && !this.isReactivation) {
      ['legacyStartDate', 'legacyInitialAmount', 'legacyNextIncreaseDate'].forEach(field => {
        this.newClientForm.get(field)?.setValidators(Validators.required);
        this.newClientForm.get(field)?.updateValueAndValidity({ emitEvent: false });
      });
    }

    this.newClientForm.get('isLegacyClient')?.valueChanges.pipe(takeUntil(this.formReset$), takeUntil(this.destroyed$)).subscribe((isLegacy) => {
       if (this.isEditMode) return;
       const fields = ['legacyStartDate', 'legacyInitialAmount', 'legacyNextIncreaseDate', 'isLegacy6MonthPromo', 'prepaidMonths'];
       const requiredFields = ['legacyStartDate', 'legacyInitialAmount', 'legacyNextIncreaseDate'];
       if (isLegacy) {
          fields.forEach(field => this.newClientForm.get(field)?.enable());
          requiredFields.forEach(field => this.newClientForm.get(field)?.setValidators(Validators.required));
       } else {
          fields.forEach(field => {
             this.newClientForm.get(field)?.disable();
             this.newClientForm.get(field)?.clearValidators();
             this.newClientForm.get(field)?.reset();
          });
          this.newClientForm.get('isLegacy6MonthPromo')?.setValue(false);
          this.newClientForm.get('prepaidMonths')?.setValue(0);
       }
       fields.forEach(field => this.newClientForm.get(field)?.updateValueAndValidity());
       this.updateProportionalControls();
    });

    this.newClientForm.get('proportionalMode')?.valueChanges.pipe(takeUntil(this.formReset$), takeUntil(this.destroyed$)).subscribe(() => {
      this.updateProportionalControls();
    });

    this.newClientForm.get('proportionalDays')?.valueChanges.pipe(takeUntil(this.formReset$), takeUntil(this.destroyed$)).subscribe(() => {
      if (this.shouldGenerateProportional && this.isManualProportional) {
        this.recalculateManualProportionalAmount();
      }
    });

    this.newClientForm.get('montoManual')?.valueChanges.pipe(takeUntil(this.formReset$), takeUntil(this.destroyed$)).subscribe(() => {
      if (this.shouldGenerateProportional) {
        this.recalculateManualProportionalAmount();
      }
    });

    this.updateProportionalControls();
  }

  public get shouldGenerateProportional(): boolean {
    if (!this.newClientForm || this.isEditMode || this.isReactivation) return false;
    if (this.newClientForm.get('isLegacyClient')?.value) return false;

    return this.getArgentinaToday().getDate() >= 10;
  }

  public get isManualProportional(): boolean {
    return this.newClientForm?.get('proportionalMode')?.value === 'manual';
  }

  public get proportionalDaysInMonth(): number {
    const today = this.getArgentinaToday();
    return new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  }

  public get automaticProportionalDays(): number {
    return this.getAutomaticProportionalDays();
  }

  public get automaticProportionalAmount(): number {
    return this.calculateProportionalAmount(this.automaticProportionalDays);
  }

  public setProportionalMode(mode: 'automatic' | 'manual'): void {
    this.newClientForm.get('proportionalMode')?.setValue(mode);
  }

  private updateProportionalControls(): void {
    const modeControl = this.newClientForm.get('proportionalMode');
    const daysControl = this.newClientForm.get('proportionalDays');
    const amountControl = this.newClientForm.get('proportionalAmount');
    if (!modeControl || !daysControl || !amountControl) return;

    if (!this.shouldGenerateProportional) {
      modeControl.setValue('automatic', { emitEvent: false });
      daysControl.clearValidators();
      amountControl.clearValidators();
      daysControl.setValue(this.getAutomaticProportionalDays(), { emitEvent: false });
      amountControl.setValue(null, { emitEvent: false });
    } else if (modeControl.value === 'manual') {
      daysControl.setValidators([
        Validators.required,
        Validators.min(0),
        Validators.max(this.proportionalDaysInMonth),
        Validators.pattern(/^\d+$/),
      ]);
      amountControl.setValidators([Validators.required, Validators.min(0)]);

      const currentDays = Number(daysControl.value);
      if (!Number.isInteger(currentDays) || currentDays < 0 || currentDays > this.proportionalDaysInMonth) {
        daysControl.setValue(this.getAutomaticProportionalDays(), { emitEvent: false });
      }
      this.recalculateManualProportionalAmount();
    } else {
      daysControl.clearValidators();
      amountControl.clearValidators();
      daysControl.setValue(this.getAutomaticProportionalDays(), { emitEvent: false });
      amountControl.setValue(this.automaticProportionalAmount, { emitEvent: false });
    }

    daysControl.updateValueAndValidity({ emitEvent: false });
    amountControl.updateValueAndValidity({ emitEvent: false });
  }

  private recalculateManualProportionalAmount(): void {
    const days = Number(this.newClientForm.get('proportionalDays')?.value);
    const amount = Number.isFinite(days) ? this.calculateProportionalAmount(days) : null;
    this.newClientForm.get('proportionalAmount')?.setValue(amount, { emitEvent: false });
  }

  private calculateProportionalAmount(days: number): number {
    const monthlyAmount = Number(this.newClientForm?.get('montoManual')?.value);
    if (!Number.isFinite(monthlyAmount) || monthlyAmount < 0 || !Number.isFinite(days)) return 0;

    const rawAmount = (monthlyAmount / this.proportionalDaysInMonth) * days;
    return Math.round(rawAmount / 1000) * 1000;
  }

  private getAutomaticProportionalDays(): number {
    const today = this.getArgentinaToday();
    const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
    return daysInMonth - today.getDate();
  }

  private getArgentinaToday(): Date {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Argentina/Buenos_Aires',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map(part => [part.type, Number(part.value)]));
    return new Date(values['year'], values['month'] - 1, values['day']);
  }

  createPhoneGroup(): FormGroup {
    return this.fb.group({
      number: [''],
      whatsapp: [true],
    });
  }

  
  get spaceRequests(): FormArray {
    return this.newClientForm.get('spaceRequests') as FormArray;
  }

  createSpaceRequestGroup(): FormGroup {
    return this.fb.group({
      warehouseId: [null, Validators.required],
      m3: [null, [Validators.min(0)]], // <-- Le quitamos el Validators.required y cambiamos el min a 0
      quantity: [1, [Validators.required, Validators.min(1)]],
      comment: [''], // <-- Nuevo campo para el texto del comentario
      showComment: [false] // <-- Flag auxiliar para la UI (ocultar/mostrar input)
    });
  }

  addSpaceRequest(): void {
    this.spaceRequests.push(this.createSpaceRequestGroup());
  }

  removeSpaceRequest(index: number): void {
    if (this.spaceRequests.length > 0) { 
      this.spaceRequests.removeAt(index);
    }
  }

  updateQuantity(index: number, change: number): void {
      const control = this.spaceRequests.at(index).get('quantity');
      if (control) {
          let newValue = (control.value || 0) + change;
          if (newValue < 1) newValue = 1;
          control.setValue(newValue);
      }
  }

  private formatDateToYYYYMM(date: Date | string | null | undefined): string | null {
    if (!date) return null;
    try {
      const d = new Date(date);
      const year = d.getUTCFullYear(); 
      const month = (d.getUTCMonth() + 1).toString().padStart(2, '0');
      return `${year}-${month}`;
    } catch (e) { return null; }
  }
  
  private formatDateToYYYYMMDD(date: Date | string | null | undefined): string | null {
    if (!date) return null;
    try {
      const d = new Date(date);
      return d.toISOString().split('T')[0];
    } catch (e) { return null; }
  }

  private populateForm(data: ClientDetailDTO): void {
      this.emails.clear();
      this.telefonos.clear();
      
      // SOLO cargar lockers si NO es reactivación
      if (!this.isReactivation) {
          const lockersFormArray = this.newClientForm.get('lockersAsignados') as FormArray;
          if (lockersFormArray) {
            lockersFormArray.clear();
            if (data.lockersList && data.lockersList.length > 0) {
                data.lockersList.forEach(locker => {
                    if (locker?.id > 0) lockersFormArray.push(this.fb.control(locker.id));
                });
            }
          }
      }

      if (data.email?.length > 0) data.email.forEach(e => this.emails.push(this.fb.control(e, [Validators.required, Validators.email]))); else this.addEmail();
      
      if (data.phones && data.phones.length > 0) {
        data.phones.forEach(p => this.telefonos.push(this.fb.group({ number: [p.number], whatsapp: [p.whatsapp] })));
      } else {
        this.addTelefono(); 
      }

      const matchingPaymentMethod = this.paymentMethods.find(m => m.name === data.preferredPaymentMethod);

      this.newClientForm.patchValue({
        numeroIdentificacion: data.paymentIdentifier,
        nombreCompleto: data.fullName,
        numeroDocumento: data.dni,
        cuit: data.cuit,
        condicionIVA: data.ivaCondition,
        metodoPago: matchingPaymentMethod || null,
        direccion: data.address,
        observaciones: data.notes,
        montoManual: this.isEditMode && !this.isReactivation ? (data.currentRentAmount ?? data.rentAmount) : data.rentAmount,
        billingTypeId: data.billingTypeId || null,
        occupiedSpaces: data.occupiedSpaces || 0,
        receiveCommunications: data.receiveCommunications ?? true,
      });

      // En la reactivación el período empieza como un alta: no se precargan ni habilitan los datos de ingreso.
      if (!this.isReactivation) {
          this.newClientForm.patchValue({
            isLegacyClient: true,
            legacyStartDate: this.formatDateToYYYYMMDD(data.registrationDate),
            legacyInitialAmount: data.initialAmount,
            legacyNextIncreaseDate: this.formatDateToYYYYMM(data.nextIncreaseDay),
            isLegacy6MonthPromo: data.isSixMonthPromotion ?? data.increaseFrequencyMonths === 6,
          });
          const initialLockerIds = this.newClientForm.get('lockersAsignados')?.value || [];
          const validInitialIds = initialLockerIds.filter((id: any): id is number => typeof id === 'number' && id > 0);
          this.newClientForm.get('contractedM3')?.setValue(this.calculateTotalM3(validInitialIds));
          const legacyFields = ['legacyStartDate', 'legacyInitialAmount', 'legacyNextIncreaseDate', 'isLegacy6MonthPromo', 'prepaidMonths'];
          legacyFields.forEach(field => this.newClientForm.get(field)?.enable());
      }
  }

  get emails(): FormArray { return this.newClientForm.get('emails') as FormArray; }
  addEmail(): void { this.emails.push(this.fb.control('', [Validators.required, Validators.email])); }
  removeEmail(index: number): void { if (this.emails.length > 1) this.emails.removeAt(index); }
  
  get telefonos(): FormArray {
    return this.newClientForm.get('telefonos') as FormArray;
  }

  addTelefono(): void {
    this.telefonos.push(this.createPhoneGroup());
  }

  removeTelefono(index: number): void {
    if (this.telefonos.length > 1) {
      this.telefonos.removeAt(index);
    }
  }
  
  getWarehouseName(id: number | null): string {
    if (!id) return 'N/A';
    const w = this.warehouses.find(w => w.id === id);
    return w ? w.name : 'Desconocido';
  }
  
  get filteredLockers(): Locker[] {
    this.updateLockerOptions();
    return this.cachedFilteredLockers;
  }

  get lockerOptions(): LockerOption[] {
    this.updateLockerOptions();
    return this.cachedOptions;
  }

  private updateAvailableLockers(): void {
    const owned = new Set(this.clientData?.lockersList?.map(locker => locker.id) ?? []);
    this.availableLockers = this.allLockers.filter(locker =>
      locker.status.toLowerCase() === 'disponible' ||
      (locker.isFreeSpace && locker.status.toUpperCase() !== 'OCUPADO') || owned.has(locker.id));
  }

  private updateLockerOptions(): void {
    const search = this.normalizeLockerIdentifier(this.newClientForm.value.lockerSearch);
    const warehouseId = this.newClientForm.value.selectedWarehouse;
    const typeId = this.newClientForm.value.selectedLockerType;
    const assignedLockerIds = this.newClientForm.get('lockersAsignados')?.value || [];
    const inputs = [this.allLockers, this.availableLockers, this.warehouses, this.lockerTypes,
      this.clientData, this.isEditMode, this.assignmentMode, search, warehouseId, typeId, assignedLockerIds];
    if (inputs.every((value, index) => value === this.optionInputs[index])) return;
    this.optionInputs = inputs;
    if (!this.isEditMode && this.assignmentMode !== 'direct') {
      this.cachedFilteredLockers = [];
      this.cachedOptions = [];
      return;
    }
    const assigned = new Set<number>(assignedLockerIds);
    const availableLockerIds = new Set(this.availableLockers.map(locker => locker.id));
    const exactOccupiedMatches = this.isEditMode && search !== ''
      ? this.allLockers.filter(locker =>
          !availableLockerIds.has(locker.id)
          && this.normalizeLockerIdentifier(locker.identifier) === search
          && locker.status.toUpperCase() === 'OCUPADO'
        )
      : [];
    const lockersToFilter = [...this.availableLockers, ...exactOccupiedMatches];
    
    const filtered = lockersToFilter.filter((locker) => {
      const searchMatch = search === ''
        || this.normalizeLockerIdentifier(locker.identifier).includes(search)
        || (locker.features && locker.features.toLocaleLowerCase('es-AR').includes(search));
      const warehouseMatch = warehouseId === 'all' || locker.warehouseId === Number(warehouseId);
      const typeMatch = typeId === 'all' || locker.lockerTypeId === Number(typeId);
      
      return searchMatch && warehouseMatch && typeMatch;
    });

    this.cachedFilteredLockers = filtered.sort((a, b) => {
      const aAssigned = assigned.has(a.id) ? 1 : 0;
      const bAssigned = assigned.has(b.id) ? 1 : 0;
      
      if (aAssigned !== bAssigned) {
        return bAssigned - aAssigned;
      }
      
      return naturalIdentifierCollator.compare(a.identifier, b.identifier);
    });
    const owned = new Set(this.clientData?.lockersList?.map(locker => locker.id) ?? []);
    this.cachedOptions = this.cachedFilteredLockers.map(locker => {
      const details = this.getLockerDetails(locker.id);
      return { ...locker, warehouse: details.warehouse, lockerType: details.lockerType,
        selected: assigned.has(locker.id), disabled: !owned.has(locker.id) && locker.status.toUpperCase() === 'OCUPADO',
        occupantNames: this.getLockerOccupantNames(locker) };
    });
  }

  trackByLockerId(_index: number, locker: Locker): number { return locker.id; }
  
  getLockerDetails(lockerId: number | null) {
    const inputs = [this.allLockers, this.warehouses, this.lockerTypes];
    if (inputs.some((value, index) => value !== this.indexInputs[index])) {
      this.indexInputs = inputs;
      const warehouses = new Map(this.warehouses.map(item => [item.id, item]));
      const types = new Map(this.lockerTypes.map(item => [item.id, item]));
      this.lockerDetails = new Map(this.allLockers.map(locker => [locker.id, {
        locker, warehouse: warehouses.get(locker.warehouseId) ?? null, lockerType: types.get(locker.lockerTypeId) ?? null,
      }]));
    }
    return (lockerId != null && lockerId > 0 ? this.lockerDetails.get(lockerId) : null)
      ?? { locker: null, warehouse: null, lockerType: null };
  }

  isLockerDisabled(locker: Locker): boolean {
    const belongsToCurrentClient = this.clientData?.lockersList?.some(
      assignedLocker => assignedLocker.id === locker.id
    ) === true;

    return !belongsToCurrentClient && locker.status.toUpperCase() === 'OCUPADO';
  }

  getLockerOccupantNames(locker: Locker): string {
    const structuredNames = locker.clients
      ?.map(client => client.fullName?.trim())
      .filter((name): name is string => !!name) ?? [];

    if (structuredNames.length > 0) {
      return structuredNames.join(', ');
    }

    return (locker.clientNames || locker.clientName || '').trim();
  }
  
  handleLockerToggle(lockerId: number): void {
    const locker = this.allLockers.find(item => item.id === lockerId);
    if (locker && this.isLockerDisabled(locker)) return;

    const assigned = this.newClientForm.get('lockersAsignados') as FormArray;
    const index = assigned.controls.findIndex((ctrl) => ctrl.value === lockerId);
    if (index > -1) assigned.removeAt(index); else assigned.push(this.fb.control(lockerId));
  }

  private normalizeLockerIdentifier(value: unknown): string {
    return String(value ?? '').trim().toLocaleLowerCase('es-AR');
  }

  
  onSubmit(): void {
  if (this.isReactivation && this.isLoading) return;
  this.reactivationError = '';
  const formValue = this.newClientForm.getRawValue();

  if (this.newClientForm.invalid) {
    this.hasAttemptedSubmit = true;
    this.newClientForm.markAllAsTouched();
    console.warn('Formulario inválido:', formValue);
    const invalidField = this.getFirstInvalidField();
    const fieldLabel = this.getFieldLabel(invalidField?.getAttribute('formControlName') ?? null);
    const isRequired = this.getControlForElement(invalidField)?.hasError('required') ?? false;

    if (this.isReactivation) {
      this.reactivationError = isRequired ? `El campo ${fieldLabel} es obligatorio.` : `Revisá el campo ${fieldLabel}.`;
      this.revealInvalidField(invalidField);
      return;
    }
    Swal.fire({
      icon: 'warning',
      title: isRequired ? `Falta ${fieldLabel}` : `Revisá ${fieldLabel}`,
      text: isRequired
        ? `El campo ${fieldLabel} es obligatorio.`
        : `El campo ${fieldLabel} tiene un valor inválido.`,
      confirmButtonText: 'Completar campo',
    }).then(() => this.revealInvalidField(invalidField));
    return;
  }

  // --- ROBUST PAYMENT METHOD VALIDATION ---
  const paymentMethodId = formValue.metodoPago?.id;
  if (!paymentMethodId || paymentMethodId <= 0) {
    console.error('Valor de metodoPago inválido:', formValue.metodoPago);
    if (this.isReactivation) {
      this.reactivationError = 'Seleccioná un método de pago válido.';
      return;
    }
    Swal.fire(
      'Error de Validación',
      'Método de pago no seleccionado o inválido.',
      'error'
    );
    return;
  }

  const isEditing = this.isEditMode;
  const isLegacy = formValue.isLegacyClient;

  if (isLegacy && !isEditing) {
    if (
      !formValue.legacyStartDate ||
      !formValue.legacyInitialAmount ||
      !formValue.legacyNextIncreaseDate
    ) {
      Swal.fire(
        'Datos Incompletos',
        'Para un cliente antiguo, la Fecha de Ingreso, Monto Inicial y Próximo Aumento son requeridos.',
        'warning'
      );
      return;
    }
  }

  this.isLoading = true;

  let nextIncreaseDate: Date | null = null;
  let legacyStartDate: Date | null = null;

  if (isLegacy) {
    if (formValue.legacyNextIncreaseDate)
      nextIncreaseDate = new Date(
        formValue.legacyNextIncreaseDate + '-01T12:00:00Z'
      );
    if (formValue.legacyStartDate)
      legacyStartDate = new Date(formValue.legacyStartDate + 'T12:00:00Z');
  } else if (isEditing && !this.isReactivation) {
    nextIncreaseDate = this.clientData?.nextIncreaseDay
      ? new Date(this.clientData.nextIncreaseDay)
      : null;
  }

  const safeRegistrationDate =
    isEditing && this.clientData?.registrationDate
      ? new Date(this.clientData.registrationDate)
      : new Date();

  const dto: CreateClientDTO = {
    id: isEditing ? this.clientData?.id : undefined,
    paymentIdentifier: (this.isReactivation && formValue.reactivationIdentifierMode === 'auto') ? 0 : (Number(formValue.numeroIdentificacion) || 0),
    fullName: formValue.nombreCompleto,
    notes: formValue.observaciones || null,
    dni: formValue.numeroDocumento || null,
    cuit: formValue.cuit || null,
    billingTypeId: formValue.billingTypeId,
    emails: formValue.emails.filter(
      (e: string | null): e is string => !!e && !!e.trim()
    ),
    phones: formValue.telefonos
      .filter((p: any) => p.number && p.number.trim())
      .map((p: any) => ({
        number: p.number.trim(),
        whatsapp: !!p.whatsapp,
      })),

    addressDto: {
      street: formValue.direccion,
      city: '',
      province: '',
    },
    receiveCommunications: !!formValue.receiveCommunications,
    preferredPaymentMethodId: paymentMethodId,
    ivaCondition: formValue.condicionIVA || null,
    amount: formValue.montoManual,
    useManualProportional: this.shouldGenerateProportional && formValue.proportionalMode === 'manual',
    proportionalDays: this.shouldGenerateProportional && formValue.proportionalMode === 'manual'
      ? Number(formValue.proportionalDays)
      : undefined,
    proportionalAmount: this.shouldGenerateProportional && formValue.proportionalMode === 'manual'
      ? Number(formValue.proportionalAmount)
      : undefined,
    userID: 1, 

    registrationDate:
      isLegacy && legacyStartDate ? legacyStartDate : safeRegistrationDate,
    startDate:
      isLegacy && legacyStartDate ? legacyStartDate : safeRegistrationDate,

    prepaidMonths: isLegacy ? Number(formValue.prepaidMonths) : 0,
    isLegacyClient: isLegacy,
    isLegacy6MonthPromo: formValue.isLegacy6MonthPromo,
    isSixMonthPromotion: !!formValue.isLegacy6MonthPromo,
    legacyInitialAmount: isLegacy ? formValue.legacyInitialAmount : null,
    legacyNextIncreaseDate: nextIncreaseDate || undefined,

    lockerIds: [],
    spaceRequests: [],
    contractedM3: formValue.contractedM3 || 0,
    occupiedSpaces: formValue.occupiedSpaces || 0,
  };

  if (isEditing) {
      dto.lockerIds = formValue.lockersAsignados.filter(
        (id: any): id is number => typeof id === 'number' && id > 0
      );
      dto.spaceRequests = []; 
    } else {
      if (this.assignmentMode === 'request') {
        dto.spaceRequests = formValue.spaceRequests.map((req: any) => ({
           warehouseId: req.warehouseId,
           m3: req.m3 || 0,
           quantity: req.quantity,
           comment: req.comment || null
        }));
        dto.lockerIds = []; 
      } else {
        dto.spaceRequests = [];
        dto.lockerIds = formValue.lockersAsignados.filter(
          (id: any): id is number => typeof id === 'number' && id > 0
        );
      }
    }

  let apiCall: Observable<any>;
    
    if (this.isReactivation) {
      this.isSavingReactivation = true;
      apiCall = this.clientService.reactivateClient(this.clientData!.id, dto, this.reactivationBalanceDecision);
    } else if (isEditing) {
      apiCall = this.clientService.updateClient(this.clientData!.id, dto);
    } else {
      apiCall = this.clientService.CreateClient(dto);
    }

  apiCall.pipe(takeUntil(this.destroyed$)).subscribe({
    next: (response) => {
      this.isLoading = false;
      this.isSavingReactivation = false;
      this.cdr.markForCheck();
      if (this.isReactivation) {
        this.saveSuccess.emit();
        return;
      }
      this.saveSuccess.emit();
      Swal.fire({
        icon: 'success',
        title: `Cliente ${isEditing ? 'actualizado' : 'creado'}`,
        text: `El cliente se ha guardado correctamente.`,
        confirmButtonColor: '#2563eb',
      });
    },
    error: (err) => {
      this.isLoading = false;
      this.isSavingReactivation = false;
      this.cdr.markForCheck();
      console.error('Error al guardar:', err);
      const actionLabel = isEditing ? 'actualizar' : 'crear';
      const backendUnavailable = err?.status === 0;
      let errorDetails = '';

      if (err.error && err.error.errors) {
        errorDetails = Object.entries(err.error.errors)
          .map(
            ([key, value]) =>
              `${key}: ${Array.isArray(value) ? value.join(', ') : String(value)}`
          )
          .join('\n');
      }

      const apiMessage =
        typeof err.error?.message === 'string' ? err.error.message : '';
      const errorMsg = backendUnavailable
        ? 'No se pudo conectar con el backend. Verificá que la API esté encendida y volvé a intentarlo.'
        : errorDetails ||
          apiMessage ||
          (err.status >= 500
            ? 'El servidor encontró un problema al procesar la solicitud.'
            : err.statusText || 'Ocurrió un error inesperado al guardar el cliente.');

      if (this.isReactivation) {
        this.reactivationError = errorMsg;
        this.cdr.markForCheck();
        return;
      }
      Swal.fire({
        icon: 'error',
        title: `No se pudo ${actionLabel} el cliente`,
        text: errorMsg,
        confirmButtonColor: '#2563eb',
      });
    },
  });
}


  private getFirstInvalidField(): HTMLElement | null {
    return document.querySelector(
      'app-create-client-modal input.ng-invalid, app-create-client-modal select.ng-invalid, app-create-client-modal textarea.ng-invalid'
    ) as HTMLElement | null;
  }

  private getControlForElement(element: HTMLElement | null): AbstractControl | null {
    if (!element) return null;

    const controlName = element.getAttribute('formControlName');
    if (!controlName) return null;

    const parentArray = element.closest('[formArrayName]');
    if (parentArray) {
      const arrayName = parentArray.getAttribute('formArrayName');
      const groupIndex = element.closest('[formGroupName]')?.getAttribute('formGroupName');
      const formArray = arrayName ? this.newClientForm.get(arrayName) as FormArray : null;

      if (formArray && groupIndex !== null && groupIndex !== undefined) {
        return formArray.at(Number(groupIndex))?.get(controlName) ?? null;
      }

      if (formArray && /^\d+$/.test(controlName)) {
        return formArray.at(Number(controlName)) ?? null;
      }
    }

    return this.newClientForm.get(controlName);
  }

  private getFieldLabel(controlName: string | null): string {
    const labels: Record<string, string> = {
      numeroIdentificacion: 'Número de Identificación',
      nombreCompleto: 'Nombre Completo',
      numeroDocumento: 'Nº Doc. (DNI)',
      direccion: 'Dirección Completa',
      condicionIVA: 'Condición IVA',
      billingTypeId: 'Tipo Factura',
      metodoPago: 'Método de Pago',
      legacyStartDate: 'Fecha de Ingreso',
      legacyInitialAmount: 'Monto Inicial',
      legacyNextIncreaseDate: 'Próx. Aumento',
      proportionalDays: 'Días del proporcional',
      proportionalAmount: 'Monto proporcional',
      warehouseId: 'Depósito',
      quantity: 'Cantidad',
      montoManual: 'Abono',
    };

    if (controlName && /^\d+$/.test(controlName)) return 'Email';
    return controlName ? (labels[controlName] ?? 'el campo indicado') : 'el campo indicado';
  }

  private revealInvalidField(field: HTMLElement | null): void {
    const target = field ?? this.getFirstInvalidField();
    if (!target) return;

    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    window.setTimeout(() => target.focus({ preventScroll: true }), 350);
  }

  // --- Métodos Helper de Cálculo ---
  private calculateTotalM3(ids: number[]): number {
     let totalM3 = 0;
     ids.forEach((id) => {
       const details = this.getLockerDetails(id);
       if (details.lockerType && details.lockerType.m3) {
         totalM3 += details.lockerType.m3;
       }
     });
     return Math.round(totalM3 * 100) / 100;
   }

  blurInput(event: Event): void {
    (event.target as HTMLElement).blur();
  }

  setAssignmentMode(mode: 'request' | 'direct'): void {
    this.assignmentMode = mode;
    const spaceRequests = this.newClientForm.get('spaceRequests') as FormArray;
    
    if (mode === 'direct') {
      spaceRequests.disable(); 
    } else {
      spaceRequests.enable();
    }
  }
}
