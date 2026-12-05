import { Component, OnInit, signal } from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common'; // Importar DatePipe
import { FormsModule } from '@angular/forms';
import { User } from '../../core/models/user';
import { PaymentMethod } from '../../core/models/payment-method';
import { UserService } from '../../core/services/user-service/user.service';
import { PaymentMethodService } from '../../core/services/paymentMethod-service/payment-method.service';
import { CreateUserDTO } from '../../core/dtos/user/CreateUserDTO';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { UserTypeService } from '../../core/services/userType-service/user-type.service';
import { UserType } from '../../core/models/user-type';
import { UpdatePaymentMethodDTO } from '../../core/dtos/paymentMethod/UpdatePaymentMethodDTO';
import { CreatePaymentMethodDTO } from '../../core/dtos/paymentMethod/CreatePaymentMethodDTO';
import { UpdateUserDTO } from '../../core/dtos/user/UpdateUserDTO';
import { BillingTypeService } from '../../core/services/billingType-service/billing-type.service';
import { BillingType } from '../../core/models/billing-type.model';
import { CreateBillingTypeDTO } from '../../core/dtos/billingType/create-billing-type.dto';
import Swal from '../../shared/services/ui-alert.service';
import { UpdateBillingTypeDTO } from '../../core/dtos/billingType/update-billing-type.dto';
import { MonthlyIncreaseService } from '../../core/services/monthlyIncrease-service/monthly-increase.service';
import { MonthlyIncreaseSetting } from '../../core/models/monthly-increase-setting';
import { CreateMonthlyIncreaseDto } from '../../core/dtos/monthlyIncrease/CreateMonthlyIncreaseDto';
import { UpdateMonthlyIncreaseDto } from '../../core/dtos/monthlyIncrease/UpdateMonthlyIncreaseDto';
import { MonthlyIncreaseDefaultDto } from '../../core/dtos/monthlyIncrease/MonthlyIncreaseDefaultDto';
import { MonthlyInterestService } from '../../core/services/monthlyInterest-service/monthly-interest.service';
import {
  CreateMonthlyInterestDto,
  MonthlyInterestOverview,
  MonthlyInterestRun,
  MonthlyInterestSetting,
} from '../../core/models/monthly-interest';
import { MonthlyInterestRule } from '../../core/utils/interest-rule';
import { SmtpConfig } from '../../core/models/smtp-config';
import { CommunicationService } from '../../core/services/communication-service/communication.service';
import { Warehouse } from '../../core/models/warehouse';
import { WarehouseService } from '../../core/services/warehouse-service/warehouse.service';
import { CreateWarehouseDto } from '../../core/dtos/warehouse/CreateWarehouseDto';
import { UpdateWarehouseDto } from '../../core/dtos/warehouse/UpdateWarehouseDto';
import { LockerTypeService } from '../../core/services/lockerType-service/locker-type.service';
import { LockerType } from '../../core/models/locker-type';
import { CreateLockerTypeDto } from '../../core/dtos/lockerType/CreateLockerTypeDto';
import { ɵɵDir } from "@angular/cdk/scrolling";
import { AuthService } from '../../core/services/auth-service/auth.service';
import { CreateAlertModalComponent } from '../../shared/components/create-alert-modal/create-alert-modal.component';
import { SyncService } from '../../core/services/offline-service/sync.service';
import { OfflinePaymentsComponent } from '../../shared/components/offline-payments/offline-payments.component';
import { DeleteConfirmationService } from '../../shared/services/delete-confirmation.service';
import { ActivityLogPanelComponent } from '../../shared/components/activity-log-panel/activity-log-panel.component';
import { MonthPickerComponent } from '../../shared/components/month-picker/month-picker.component';
import {
  MassCommunicationRecipient,
  MassCommunicationRecipientImportResult,
  UpsertMassCommunicationRecipient
} from '../../core/models/mass-communication-recipient';
import { MassCommunicationRecipientService } from '../../core/services/mass-communication-recipient-service/mass-communication-recipient.service';
import { ToastNotificationComponent } from '../../shared/components/toast-notification/toast-notification.component';
import { ActivatedRoute } from '@angular/router';
import { NgxPaginationModule } from 'ngx-pagination';

@Component({
  selector: 'app-settings',
  standalone: true,
  imports: [CommonModule, FormsModule, NgxPaginationModule, IconComponent, MonthPickerComponent, CreateAlertModalComponent, ActivityLogPanelComponent, ToastNotificationComponent, OfflinePaymentsComponent],
  templateUrl: './settings.component.html',
  styleUrl: './settings.component.css'
})
export class SettingsComponent implements OnInit {

  constructor(
    private userService: UserService,
    private paymentMethodService: PaymentMethodService,
    private userTypeService: UserTypeService,
    private warehouseService: WarehouseService,
    private billingTypeService: BillingTypeService,
    private monthlyIncreaseService: MonthlyIncreaseService,
    private monthlyInterestService: MonthlyInterestService,
    private communicationService: CommunicationService,
    private lockerTypeService: LockerTypeService,
    public authService: AuthService,
    public syncService: SyncService,
    private deleteConfirmation: DeleteConfirmationService,
    private massRecipientService: MassCommunicationRecipientService,
    private route: ActivatedRoute
  ) {}

  activeSection: string = 'usuarios';
  isCreateAlertOpen: boolean = false;
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' = 'success';

  openCreateAlertModal() {
    this.isCreateAlertOpen = true;
  }

  closeCreateAlertModal() {
    this.isCreateAlertOpen = false;
  }

  private showToastNotification(message: string, type: 'success' | 'error'): void {
    if (type === 'success') {
      this.showToast = false;
      void Swal.success(message, 'Los cambios se guardaron correctamente.');
      return;
    }
    this.toastMessage = message;
    this.toastType = type;
    this.showToast = true;

    setTimeout(() => {
      this.showToast = false;
    }, 3000);
  }

  users : User[] = [];
  userTypes: UserType[] = [];
  paymentMethods : PaymentMethod [] = [];
  billingTypes: BillingType[] = [];

  // --- Propiedades de Usuario ---
  userCreated: CreateUserDTO = {
    userName: '',
    firstName: '',
    lastName: '',
    password: '',
    userTypeId: 2,
  }

  userEdit: User = {
    id: 0,
    userName: '',
    firstName: '',
    lastName: '',
    userTypeId: 0,
  }

  userUpdated: UpdateUserDTO = {
    userName: '',
    firstName: '',
    lastName: '',
    userTypeId: 0,
  }

  SelectedUserId = 0;
  showCreateUserModal = false;
  showEditUserModal = false;

  // --- Propiedades de Medios de Pago ---
  paymentMethodUpdate: UpdatePaymentMethodDTO = {
    name: '',
    commission: 0,
  }
  SelectedPaymentMethodId = 0;
  SelectedPaymentMethodName = '';
  showUpdatePaymentMethodModal = false;
  createPaymentMethodDto: CreatePaymentMethodDTO = {
    name: '',
    commission: 0,
  }
  showCreatePaymentMethod = false;

  // --- Propiedades de Tipos de Factura ---
  showCreateBillingTypeModal = false;
  showEditBillingTypeModal = false;
  newBillingType: CreateBillingTypeDTO = { name: '' };
  editingBillingType: BillingType = { id: 0, name: '' };
  originalBillingTypeName: string = '';

  // --- Propiedades de Aumentos Mensuales ---
  monthlyIncreases: MonthlyIncreaseSetting[] = [];
  showCreateIncreaseModal = false;
  showEditIncreaseModal = false;
  newIncrease: CreateMonthlyIncreaseDto = { effectiveDate: '', percentage: 0 };
  editingIncrease: MonthlyIncreaseSetting = { id: 0, effectiveDate: new Date(), percentage: 0 };
  originalIncreasePercentage: number = 0;
  increaseDefault: MonthlyIncreaseDefaultDto | null = null;
  increaseDefaultDraft: number | null = 10;
  increaseDefaultLoadError = false;
  isSavingIncreaseDefault = false;

  // --- Propiedades de Intereses por mora ---
  interestOverview: MonthlyInterestOverview | null = null;
  interestLoadError = false;
  isSavingInterest = false;
  showCreateInterestModal = false;
  showEditInterestModal = false;
  newInterest: CreateMonthlyInterestDto = { effectiveDate: '', percentage: 10, applyDay: 11 };
  editingInterest: MonthlyInterestSetting | null = null;
  editInterestForm = { percentage: 10, applyDay: 11 };

  // --- Propiedades SMTP ---
  smtpConfigs = signal<SmtpConfig[]>([]);
  isModalOpen = signal(false);
  showSmtpPassword = false;

  currentConfig = signal<SmtpConfig>({
    id: null,
    name: '',
    host: '',
    port: 465,
    email: '',
    password: '',
    useSsl: true,
    enableBcc: false,
    bccEmail: 'estadodecuenta@abono.com.ar', // Default value
    isReceiptDefault: false
  });

  // --- Receptores externos para comunicados masivos ---
  massRecipients: MassCommunicationRecipient[] = [];
  massRecipientSearchTerm = '';
  massRecipientCurrentPage = 1;
  massRecipientItemsPerPage = 10;
  readonly massRecipientItemsPerPageOptions = [10, 25, 50];
  showMassRecipientModal = false;
  editingMassRecipientId: number | null = null;
  massRecipientForm: UpsertMassCommunicationRecipient = {
    name: '',
    email: '',
    phone: '',
    type: ''
  };
  showMassRecipientImportModal = false;
  massRecipientImportFile: File | null = null;
  massRecipientImportType = 'Inmobiliaria';
  massRecipientImportReactivateInactive = false;
  massRecipientImportPreview: MassCommunicationRecipientImportResult | null = null;
  isLoadingMassRecipientImport = false;

  // --- LockerTypes properties ---
  lockerTypes: LockerType[] = [];
  newLockerType: CreateLockerTypeDto = { name: '', m3: 0 };
  editingLockerType: LockerType = { id: 0, name: '', m3: 0 };
  showCreateLockerTypeModal = false;
  showEditLockerTypeModal = false;

  // --- Warehouses properties ---
  warehouses: Warehouse[] = [];

  showCreateWarehouseModal = false;
  showEditWarehouseModal = false;
  newWarehouse: CreateWarehouseDto = { name: '', address: '' };
  editingWarehouse: Warehouse = { id: 0, name: '', address: ''};

  /** El Observador consulta sólo estas secciones, sin crear, editar ni eliminar. */
  private static readonly observerSections = ['depositos', 'medios-pago', 'locker-types'];
  isObserver = false;

  ngOnInit(): void {
    const isAdmin = this.authService.isAdmin ? this.authService.isAdmin() : false; 
    this.isObserver = this.authService.isObserver();
    
    this.configSections = this.configSections.filter(section => this.isObserver
      ? SettingsComponent.observerSections.includes(section.id)
      : !section.adminOnly || isAdmin);

    if (!this.configSections.some(s => s.id === this.activeSection)) {
      this.activeSection = this.configSections[0].id;
    }

    this.route.queryParamMap.subscribe(params => {
      const requestedSection = params.get('section');
      if (requestedSection && this.configSections.some(section => section.id === requestedSection)) {
        this.activeSection = requestedSection;
      }
    });

    this.loadPaymentMethods();
    this.loadWarehouses();
    this.loadLockerTypes();
    if (this.isObserver) return;

    this.loadUsers();
    this.loadUserTypes();
    this.loadBillingTypes();
    this.loadMonthlyIncreases();
    this.loadIncreaseDefault();
    this.loadMonthlyInterests();
    this.loadConfigs();
    this.loadMassRecipients();
  }

  // --- Métodos de Carga ---
  loadMonthlyIncreases(): void {
    this.monthlyIncreaseService.getSettings().subscribe({
      next: (data) => {
        this.monthlyIncreases = data;
      },
      error: (err) => {
        console.error('Error al cargar aumentos mensuales', err);
        Swal.fire('Error', 'No se pudieron cargar las configuraciones de aumentos', 'error');
      },
    });
  }

  loadBillingTypes(): void {
    this.billingTypeService.getBillingTypes().subscribe({
      next: (data) => {
        this.billingTypes = data;
      },
      error: (err) => {
        console.error('Error al cargar tipos de factura', err);
        Swal.fire('Error', 'No se pudieron cargar los tipos de factura', 'error');
      },
    });
  }

  loadUserTypes(): void{
    this.userTypeService.getUserTypes().subscribe({
      next: (data) => {
        this.userTypes = data;
      },
      error: (err) => console.log('error al obtener tipos de usuario',err)
    });
  }

  loadUsers(): void{
    this.userService.getUsers().subscribe({
      next: (data) =>{
        this.users = data;
      },
      error: (err) => {
        console.error('error: ', err)
      }
    });
  }

  loadPaymentMethods(): void{
    this.paymentMethodService.getPaymentMethods().subscribe({
      next: (data) => {
        this.paymentMethods = data;
      },
      error: (err) => {
        console.error('error: ',err);
      }
    });
  }

  loadLockerTypes(): void{
    this.lockerTypeService.getLockerTypes().subscribe({
      next: (data) => {
        this.lockerTypes = data;
      },
      error: (err) => {
        console.error('error: ',err);
      }
    });
  }

  

  // --- Navegación ---
  configSections = [
    { id: 'usuarios', title: 'Usuarios', icon: 'users', adminOnly: true },
    { id: 'activity-log', title: 'Registro de actividad', icon: 'clock', adminOnly: true },
    { id: 'medios-pago', title: 'Medios de Pago', icon: 'credit-card' },
    { id: 'facturacion', title: 'Facturación', icon: 'receipt' },
    { id: 'locker-types', title: 'Tipos de Bauleras', icon: 'boxes' },
    { id: 'depositos', title: 'Depósitos', icon: 'warehouse' },
    { id: 'aumentos', title: 'Aumentos Mensuales', icon: 'trending-up' },
    { id: 'intereses', title: 'Intereses por mora', icon: 'percent' },
    { id: 'smtp', title: 'Configuración de Mails', icon: 'envelope' },
    { id: 'mass-recipients', title: 'Receptores de comunicados', icon: 'users' },
    { id: 'offline', title: 'Modo Offline', icon: 'save' }
    // { id: 'datos', title: 'Datos', icon: '🗄️' }
  ].sort((firstSection, secondSection) => firstSection.title.localeCompare(secondSection.title, 'es'));

  setActive(section: string) {
    this.activeSection = section;
  }

  getUserTypeName(userTypeId: number): string {
    if (!userTypeId || this.userTypes.length === 0) {
      return 'Desconocido';
    }
    const type = this.userTypes.find(t => t.id === userTypeId);
    return type ? type.name : 'Desconocido';
  }

  // --- Métodos de Gestión de Usuarios (Actualizados a Swal) ---
  closeCreateUserModal() { this.showCreateUserModal = false; }
  
  openCreateUserModal(){ 
    this.userCreated = { // Resetear
      userName: '', firstName: '', lastName: '', password: '', userTypeId: 2,
    };
    this.showCreateUserModal = true;     
  }
 
  saveCreateUser(dto: CreateUserDTO){
    dto.userName = dto.userName?.trim() || '';
    dto.firstName = dto.firstName?.trim() || '';
    dto.lastName = dto.lastName?.trim() || '';
    dto.password = dto.password?.trim() || '';

    if (!dto.userName || !dto.firstName || !dto.lastName || !dto.password || !dto.userTypeId || dto.userTypeId <= 0) {
      Swal.fire('Campos incompletos', 'Por favor, completa todos los campos requeridos.', 'warning');
      return;
    }
    if (/\s/.test(dto.userName)) {
      Swal.fire('Error', 'El nombre de usuario no puede contener espacios.', 'warning');
      return;
    }

    this.userService.createUser(dto).subscribe({
      next: () => {
        Swal.success('Usuario creado', 'El usuario se agregó correctamente.');
        this.loadUsers(); 
        this.closeCreateUserModal();
      },
      error: (err) => {
        console.error('Error al crear usuario:', err);
        Swal.fire('Error', 'No se pudo crear el usuario.', 'error');
      }
    });
  }

  async deleteUser(id: number): Promise<void>{
    if (!id || id <= 0) {
      Swal.fire('Error', 'ID de usuario inválido.', 'error');
      return;
    }

    const confirmed = await this.deleteConfirmation.confirm({
      message: 'Esta acción eliminará este usuario y no se puede deshacer.'
    });
    if (!confirmed) return;

    this.userService.deleteUser(id).subscribe({
      next: () => {
        Swal.success('Usuario eliminado', 'El usuario ha sido eliminado.');
        this.users = this.users.filter(u => u.id !== id);
      },
      error: () => {
        Swal.fire('Error', 'No se pudo eliminar el usuario.', 'error');
      }
    });
  }

  closeEditUserModal() { this.showEditUserModal = false; }
  
  openEditModalModal(item: User){
    this.userEdit = { ...item }; // Copiar objeto
    this.showEditUserModal = true; 
  }

  SaveUpdateUserModal(item: User){
    if (!item || !item.userName?.trim() || !item.firstName?.trim() || !item.lastName?.trim() || !item.userTypeId) {
      Swal.fire('Campos incompletos', 'Por favor, completa todos los campos requeridos.', 'warning');
      return;
    }

    this.userUpdated = {
      userTypeId: item.userTypeId,
      userName: item.userName.trim(),
      firstName: item.firstName.trim(),
      lastName: item.lastName.trim(),
    }
    this.SelectedUserId = item.id;

    this.userService.updateUser(this.SelectedUserId, this.userUpdated).subscribe({
      next: () => {
        Swal.success('Usuario actualizado', 'Los cambios del usuario se guardaron correctamente.');
        this.loadUsers();
        this.showEditUserModal = false; 
      },
      error: (err) => {
        console.log('error actualizando el usuario.', err);
        Swal.fire('Error', 'No se pudo actualizar el usuario.', 'error');
      }
    });
  }

  changeUserPassword(user: User): void {
    Swal.fire({
      title: `Cambiar contraseña de ${user.userName}`,
      input: 'password',
      inputLabel: 'Nueva contraseña',
      inputPlaceholder: 'Escribe la nueva contraseña',
      inputAttributes: {
        autocapitalize: 'off',
        autocorrect: 'off'
      },
      showCancelButton: true,
      confirmButtonText: 'Guardar',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#2563EB',
      cancelButtonColor: '#6B7280',
      preConfirm: (newPassword) => {
        if (!newPassword || !newPassword.trim()) {
          Swal.showValidationMessage('La contraseña no puede estar vacía');
          return false;
        }
        return newPassword.trim();
      }
    }).then((result) => {
      if (result.isConfirmed && result.value) {
        this.userService.changePassword(user.id, result.value).subscribe({
          next: () => {
            Swal.success('Contraseña actualizada', 'La nueva contraseña se guardó correctamente.');
          },
          error: (err) => {
            console.error('Error al cambiar contraseña:', err);
            const msg = err.error ? (typeof err.error === 'string' ? err.error : err.error.message) : 'No se pudo cambiar la contraseña.';
            Swal.fire('Error', msg || 'No se pudo cambiar la contraseña.', 'error');
          }
        });
      }
    });
  }

  // --- Métodos de Medios de Pago (Actualizados a Swal) ---
  closeUpdatePaymentMethodModal() { this.showUpdatePaymentMethodModal = false; }

  openUpdatePaymentModal(item: PaymentMethod){
    this.paymentMethodUpdate = {
      name: item.name,
      commission : item.commission,
    }
    this.SelectedPaymentMethodId = item.id;
    this.SelectedPaymentMethodName = item.name;
    this.showUpdatePaymentMethodModal = true;
  }
    
  updatePaymentMethod(id: number,dto: UpdatePaymentMethodDTO){
    if (!id) {
      Swal.fire('Error', 'Debes seleccionar un método de pago.', 'warning');
      return;
    }
    if (dto.commission === undefined || dto.commission < 0 || dto.commission > 100) {
      Swal.fire('Valor incorrecto', 'La comisión debe ser un valor entre 0 y 100.', 'warning');
      return;
    }

    this.paymentMethodService.UpdatePaymentMethod(id,dto).subscribe({
      next: () => {
        Swal.success('Método de pago actualizado', 'Los cambios se guardaron correctamente.');
        this.loadPaymentMethods();
        this.closeUpdatePaymentMethodModal();
      },
      error: (err) =>{
        console.log('error al actualizar el metodo de pago: ',err);
        Swal.fire('Error', 'No se pudo actualizar el método de pago.', 'error');
      } 
    });
  }

  closeCreatePaymentMethodModal() { 
    this.createPaymentMethodDto = {
      name: '',
      commission: 0,
    }
    this.showCreatePaymentMethod = false; 
  }

  openCreatePaymentMethod(){ 
    this.showCreatePaymentMethod = true;
  }

  createPaymentMethod(dto: CreatePaymentMethodDTO){
    dto.name = dto.name?.trim() || '';

    if (!dto.name) {
      Swal.fire('Campo requerido', 'Debes ingresar un nombre de método de pago.', 'warning');
      return;
    }
    if (dto.commission === undefined || dto.commission < 0 || dto.commission > 100) {
      Swal.fire('Valor incorrecto', 'La comisión debe ser un valor entre 0 y 100.', 'warning');
      return;
    }

    this.paymentMethodService.createPaymentMethod(dto).subscribe({
      next: () => {
        Swal.success('Método de pago creado', 'El método de pago se agregó correctamente.');
        this.loadPaymentMethods();
        this.closeCreatePaymentMethodModal();
      },
      error: (err) => {
        console.log('error al crear metodo de pago', err);
        Swal.fire('Error', 'No se pudo crear el método de pago.', 'error');
      }
    });
  }

  async deletePaymentMethod(id: number): Promise<void>{
    if (!id) {
      console.log('id de medio de pago no valido.');
      return;
    }

    const confirmed = await this.deleteConfirmation.confirm({
      message: 'Esta acción eliminará este método de pago.'
    });
    if (!confirmed) return;

    this.paymentMethodService.deletePaymentMethod(id).subscribe({
      next: () => {
        Swal.success('Método de pago eliminado', 'El método de pago ha sido eliminado.');
        this.loadPaymentMethods();
      },
      error: () => {
        console.log('error al eliminar el metodo de pago');
        Swal.fire('Error', 'No se pudo eliminar el método de pago.', 'error');
      }
    });
  }
 
  // --- Métodos de Tipos de Factura (Billing Types) ---
  openCreateBillingTypeModal(): void {
    this.newBillingType = { name: '' }; 
    this.showCreateBillingTypeModal = true;
  }
  
  closeCreateBillingTypeModal(): void {
    this.showCreateBillingTypeModal = false;
  }

  saveNewBillingType(): void {
    if (!this.newBillingType.name || this.newBillingType.name.trim() === '') {
      Swal.fire('Error', 'El nombre no puede estar vacío', 'warning');
      return;
    }
    this.billingTypeService.createBillingType(this.newBillingType).subscribe({
      next: (created) => {
        Swal.success('Tipo de factura creado', `El tipo de factura “${created.name}” se agregó correctamente.`);
        this.loadBillingTypes(); 
        this.closeCreateBillingTypeModal();
      },
      error: (err) => {
        console.error('Error al crear tipo de factura', err);
        Swal.fire('Error', 'No se pudo crear el tipo de factura', 'error');
      }
    });
  }

  openEditBillingTypeModal(billingType: BillingType): void {
    this.editingBillingType = { ...billingType }; 
    this.originalBillingTypeName = billingType.name; 
    this.showEditBillingTypeModal = true;
  }

  closeEditBillingTypeModal(): void {
    this.showEditBillingTypeModal = false;
  }

  saveUpdatedBillingType(): void {
    if (!this.editingBillingType.name || this.editingBillingType.name.trim() === '') {
      Swal.fire('Error', 'El nombre no puede estar vacío', 'warning');
      return;
    }
    if (this.editingBillingType.name.trim() === this.originalBillingTypeName) {
      Swal.fire('Sin cambios', 'No se detectaron cambios en el nombre.', 'info');
      this.closeEditBillingTypeModal();
      return;
    }

    const dto: UpdateBillingTypeDTO = { name: this.editingBillingType.name.trim() };
    this.billingTypeService.updateBillingType(this.editingBillingType.id, dto).subscribe({
      next: () => {
        Swal.success('Tipo de factura actualizado', 'Los cambios se guardaron correctamente.');
        this.loadBillingTypes();
        this.closeEditBillingTypeModal();
      },
      error: (err) => {
        console.error('Error al actualizar tipo de factura', err);
        Swal.fire('Error', 'No se pudo actualizar el tipo de factura', 'error');
      }
    });
  }

  async deleteBillingType(billingType: BillingType): Promise<void> {
    const confirmed = await this.deleteConfirmation.confirm({
      message: 'Esta acción eliminará el tipo de factura',
      highlightedText: billingType.name,
      messageSuffix: 'Esta acción no se puede revertir.'
    });
    if (!confirmed) return;

    this.billingTypeService.deleteBillingType(billingType.id).subscribe({
      next: () => {
        Swal.success('Tipo de factura eliminado', 'El tipo de factura ha sido eliminado.');
        this.loadBillingTypes();
      },
      error: (err) => {
        console.error('Error al eliminar tipo de factura', err);
        const errorMsg = err.error?.message || 'No se pudo eliminar. Es posible que esté en uso por algún cliente.';
        Swal.fire('Error', errorMsg, 'error');
      }
    });
  }

  // --- Métodos de Aumentos Mensuales ---
  loadIncreaseDefault(): void {
    this.monthlyIncreaseService.getDefault().subscribe({
      next: value => {
        this.increaseDefault = value;
        this.increaseDefaultDraft = value.percentage;
        this.increaseDefaultLoadError = false;
      },
      error: err => {
        console.error('Error al cargar el aumento predeterminado', err);
        this.increaseDefault = null;
        this.increaseDefaultDraft = null;
        this.increaseDefaultLoadError = true;
      },
    });
  }

  saveIncreaseDefault(): void {
    if (this.isSavingIncreaseDefault) return;
    const percentage = this.increaseDefaultDraft;
    if (typeof percentage !== 'number' || !Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
      Swal.fire('Datos inválidos', 'El porcentaje debe estar entre 0 y 100.', 'warning');
      return;
    }
    this.isSavingIncreaseDefault = true;
    this.monthlyIncreaseService.updateDefault(percentage).subscribe({
      next: () => {
        this.isSavingIncreaseDefault = false;
        Swal.success('Aumento predeterminado guardado', 'Los cambios se guardaron correctamente.');
        this.loadIncreaseDefault();
      },
      error: err => {
        this.isSavingIncreaseDefault = false;
        console.error('Error al guardar el aumento predeterminado', err);
        const message = err?.status === 409
          ? 'Falta aplicar la migración Update_Add_MonthlyIncreaseDefault.sql en la base de datos.'
          : 'No se pudo guardar el aumento predeterminado.';
        Swal.fire('No se pudo guardar', message, 'error');
      },
    });
  }

  openCreateIncreaseModal(): void {
    const nextMonth = new Date();
    nextMonth.setMonth(nextMonth.getMonth() + 1);
    const nextMonthString = nextMonth.toISOString().split('T')[0].substring(0, 7);
    
    this.newIncrease = { effectiveDate: nextMonthString, percentage: 0 };
    this.showCreateIncreaseModal = true;
  }

  closeCreateIncreaseModal(): void {
    this.showCreateIncreaseModal = false;
  }

  saveNewIncrease(): void {
    if (!this.newIncrease.effectiveDate || this.newIncrease.percentage <= 0) {
      Swal.fire('Datos inválidos', 'Debe seleccionar un mes (formato AAAA-MM) y un porcentaje mayor a 0.', 'warning');
      return;
    }
    this.monthlyIncreaseService.createSetting(this.newIncrease).subscribe({
      next: (created) => {
        Swal.success('Aumento creado', `Se guardó el aumento del ${created.percentage}% para ${this.formatDateToMonthYear(created.effectiveDate)}.`);
        this.loadMonthlyIncreases();
        this.closeCreateIncreaseModal();
      },
      error: (err) => {
        console.error('Error al crear aumento', err);
        Swal.fire('Error', 'No se pudo crear el aumento. ¿Quizás ya existe para ese mes?', 'error');
      }
    });
  }

  openEditIncreaseModal(increase: MonthlyIncreaseSetting): void {
    this.editingIncrease = { ...increase }; // Copia
    this.originalIncreasePercentage = increase.percentage;
    this.showEditIncreaseModal = true;
  }

  closeEditIncreaseModal(): void {
    this.showEditIncreaseModal = false;
  }

  saveUpdatedIncrease(): void {
    if (this.editingIncrease.percentage <= 0) {
      Swal.fire('Datos inválidos', 'El porcentaje debe ser mayor a 0.', 'warning');
      return;
    }
    if (this.editingIncrease.percentage === this.originalIncreasePercentage) {
      this.closeEditIncreaseModal();
      return;
    }
    
    const dto: UpdateMonthlyIncreaseDto = { percentage: this.editingIncrease.percentage };
    this.monthlyIncreaseService.updateSetting(this.editingIncrease.id, dto).subscribe({
      next: () => {
        Swal.success('Aumento actualizado', 'El porcentaje de aumento se guardó correctamente.');
        this.loadMonthlyIncreases();
        this.closeEditIncreaseModal();
      },
      error: (err) => {
        console.error('Error al actualizar aumento', err);
        Swal.fire('Error', 'No se pudo actualizar el aumento.', 'error');
      }
    });
  }

  async deleteIncrease(increase: MonthlyIncreaseSetting): Promise<void> {
    const confirmed = await this.deleteConfirmation.confirm({
      message: `Esta acción eliminará el aumento del ${increase.percentage}% para ${this.formatDateToMonthYear(increase.effectiveDate)}.`
    });
    if (!confirmed) return;

    this.monthlyIncreaseService.deleteSetting(increase.id).subscribe({
      next: () => {
        Swal.success('Aumento eliminado', 'El aumento ha sido eliminado.');
        this.loadMonthlyIncreases();
      },
      error: () => {
        console.error('Error al eliminar aumento');
        Swal.fire('Error', 'No se pudo eliminar el aumento.', 'error');
      }
    });
  }

  // --- Métodos de Intereses por mora ---
  loadMonthlyInterests(): void {
    this.monthlyInterestService.getOverview().subscribe({
      next: overview => {
        this.interestOverview = overview;
        this.interestLoadError = false;
      },
      error: err => {
        console.error('Error al cargar la configuración de intereses', err);
        this.interestLoadError = true;
      },
    });
  }

  get interestSettings(): MonthlyInterestSetting[] {
    return [...(this.interestOverview?.settings ?? [])]
      .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate));
  }

  get interestRuns(): MonthlyInterestRun[] {
    return (this.interestOverview?.runs ?? []).slice(0, 6);
  }

  get interestDefaultPercentage(): number {
    return this.interestOverview?.defaultPercentage ?? 10;
  }

  get interestDefaultApplyDay(): number {
    return this.interestOverview?.defaultApplyDay ?? 11;
  }

  /** Mes en curso y siguiente según la fecha del servidor (la misma que usa el job). */
  get interestMonthCards(): { title: string; label: string; rule: MonthlyInterestRule; run: MonthlyInterestRun | null }[] {
    const base = this.interestServerToday();
    return [0, 1].map(offset => {
      const date = new Date(base.getFullYear(), base.getMonth() + offset, 1);
      const key = this.interestMonthKey(date);
      return {
        title: offset === 0 ? 'Este mes' : 'Próximo mes',
        label: this.interestMonthLabel(key),
        rule: this.monthlyInterestService.ruleForMonth(date.getFullYear(), date.getMonth() + 1),
        run: this.interestRunFor(key),
      };
    });
  }

  interestRunFor(monthKeyOrDate: string): MonthlyInterestRun | null {
    const key = String(monthKeyOrDate).slice(0, 7);
    return this.interestOverview?.runs.find(run => run.period.slice(0, 7) === key) ?? null;
  }

  interestStatus(setting: MonthlyInterestSetting): 'applied' | 'locked' | 'scheduled' {
    if (this.interestRunFor(setting.effectiveDate)) return 'applied';
    return setting.isLocked ? 'locked' : 'scheduled';
  }

  interestMonthLabel(value: string): string {
    const [year, month] = String(value).slice(0, 7).split('-').map(Number);
    if (!year || !month) return String(value);
    const name = new Date(year, month - 1, 1).toLocaleDateString('es-AR', { month: 'long' });
    return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${year}`;
  }

  formatInterestPercentage(value: number): string {
    return `${Number(value ?? 0).toLocaleString('es-AR', { maximumFractionDigits: 2 })} %`;
  }

  formatInterestDate(value: string): string {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? ''
      : date.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }

  formatInterestAmount(value: number): string {
    return Number(value ?? 0).toLocaleString('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
  }

  openCreateInterestModal(): void {
    // Propone el primer mes futuro que todavía no tiene configuración.
    const base = this.interestServerToday();
    const configured = new Set(this.interestSettings.map(setting => setting.effectiveDate.slice(0, 7)));
    let next = new Date(base.getFullYear(), base.getMonth() + 1, 1);
    while (configured.has(this.interestMonthKey(next))) {
      next = new Date(next.getFullYear(), next.getMonth() + 1, 1);
    }
    this.newInterest = {
      effectiveDate: this.interestMonthKey(next),
      percentage: this.interestDefaultPercentage,
      applyDay: this.interestDefaultApplyDay,
    };
    this.showCreateInterestModal = true;
  }

  closeCreateInterestModal(): void {
    if (this.isSavingInterest) return;
    this.showCreateInterestModal = false;
  }

  saveNewInterest(): void {
    const error = this.validateInterest(this.newInterest.percentage, this.newInterest.applyDay)
      ?? (/^\d{4}-\d{2}$/.test(this.newInterest.effectiveDate ?? '') ? null : 'Elegí el mes.');
    if (error) {
      Swal.fire('Datos inválidos', error, 'warning');
      return;
    }
    const dto: CreateMonthlyInterestDto = {
      effectiveDate: this.newInterest.effectiveDate,
      percentage: Number(this.newInterest.percentage),
      applyDay: Number(this.newInterest.applyDay),
    };
    this.isSavingInterest = true;
    this.monthlyInterestService.createSetting(dto).subscribe({
      next: created => {
        this.isSavingInterest = false;
        this.showCreateInterestModal = false;
        Swal.success('Intereses guardados',
          `${this.interestMonthLabel(created.effectiveDate)}: ${this.formatInterestPercentage(created.percentage)} el día ${created.applyDay}.`);
        this.loadMonthlyInterests();
      },
      error: err => {
        this.isSavingInterest = false;
        Swal.fire('No se pudo guardar', this.interestErrorMessage(err), 'error');
      },
    });
  }

  openEditInterestModal(setting: MonthlyInterestSetting): void {
    if (setting.isLocked) return;
    this.editingInterest = setting;
    this.editInterestForm = { percentage: setting.percentage, applyDay: setting.applyDay };
    this.showEditInterestModal = true;
  }

  closeEditInterestModal(): void {
    if (this.isSavingInterest) return;
    this.showEditInterestModal = false;
    this.editingInterest = null;
  }

  saveUpdatedInterest(): void {
    const setting = this.editingInterest;
    if (!setting) return;
    const error = this.validateInterest(this.editInterestForm.percentage, this.editInterestForm.applyDay);
    if (error) {
      Swal.fire('Datos inválidos', error, 'warning');
      return;
    }
    const percentage = Number(this.editInterestForm.percentage);
    const applyDay = Number(this.editInterestForm.applyDay);
    if (percentage === setting.percentage && applyDay === setting.applyDay) {
      this.closeEditInterestModal();
      return;
    }
    this.isSavingInterest = true;
    this.monthlyInterestService.updateSetting(setting.id, { percentage, applyDay }).subscribe({
      next: () => {
        this.isSavingInterest = false;
        this.closeEditInterestModal();
        Swal.success('Intereses actualizados',
          `${this.interestMonthLabel(setting.effectiveDate)}: ${this.formatInterestPercentage(percentage)} el día ${applyDay}.`);
        this.loadMonthlyInterests();
      },
      error: err => {
        this.isSavingInterest = false;
        Swal.fire('No se pudo actualizar', this.interestErrorMessage(err), 'error');
      },
    });
  }

  async deleteInterest(setting: MonthlyInterestSetting): Promise<void> {
    if (setting.isLocked) return;
    const confirmed = await this.deleteConfirmation.confirm({
      message: `${this.interestMonthLabel(setting.effectiveDate)} volverá al valor por defecto: ${this.formatInterestPercentage(this.interestDefaultPercentage)} el día ${this.interestDefaultApplyDay}.`
    });
    if (!confirmed) return;
    this.monthlyInterestService.deleteSetting(setting.id).subscribe({
      next: () => {
        Swal.success('Configuración eliminada', `${this.interestMonthLabel(setting.effectiveDate)} usa el valor por defecto.`);
        this.loadMonthlyInterests();
      },
      error: err => Swal.fire('No se pudo eliminar', this.interestErrorMessage(err), 'error'),
    });
  }

  private validateInterest(percentage: number, applyDay: number): string | null {
    const pct = Number(percentage);
    const day = Number(applyDay);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return 'El porcentaje debe estar entre 0 y 100.';
    if (Math.abs(Math.round(pct * 100) - pct * 100) > 1e-6) return 'El porcentaje admite hasta dos decimales.';
    if (!Number.isInteger(day) || day < 2 || day > 28) return 'El día debe estar entre 2 y 28.';
    return null;
  }

  private interestErrorMessage(err: any): string {
    const message = err?.error?.message;
    if (typeof message === 'string' && message.trim()) return message;
    const errors = err?.error?.errors;
    if (errors && typeof errors === 'object') {
      const first = (Object.values(errors) as unknown[]).flat()[0];
      if (typeof first === 'string') return first;
    }
    return 'Revisá los datos e intentá de nuevo.';
  }

  private interestServerToday(): Date {
    const today = this.interestOverview?.today;
    if (today && /^\d{4}-\d{2}-\d{2}$/.test(today)) {
      const [y, m, d] = today.split('-').map(Number);
      return new Date(y, m - 1, d);
    }
    return new Date();
  }

  private interestMonthKey(date: Date): string {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
  }

  // --- Offline Snapshot Methods ---
  offlineBusy = false;
  async useLocalMode(): Promise<void> {
    this.syncService.offlineService.setManualMode(true);
  }
  async reconnectOffline(): Promise<void> {
    await this.syncService.checkConnection();
    this.syncService.offlineService.setManualMode(false);
    if (!await this.syncService.checkConnection()) await Swal.fire({ icon: 'warning', title: 'El servidor sigue sin responder', text: 'Podés seguir consultando el respaldo local.' });
  }
  async downloadSnapshot(): Promise<void> {
    if (this.offlineBusy) return;
    this.offlineBusy = true;
    try {
      await this.syncService.downloadSnapshot();
      Swal.success('Respaldo descargado', 'El archivo de respaldo se descargó correctamente.');
    } catch (err) {
      console.error(err);
      Swal.fire('Error', 'No se pudo generar el archivo de respaldo.', 'error');
    } finally { this.offlineBusy = false; }
  }

  async importSnapshot(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    if (!input.files || input.files.length === 0) return;
    
    const file = input.files[0];
    this.offlineBusy = true;
    try {
      const snapshot = await this.syncService.readSnapshot(file);
      const confirm = await Swal.fire({ icon: 'question', title: 'Cargar respaldo local',
        text: `Se reemplazarán los datos de consulta por los del ${new Date(snapshot.generatedAt).toLocaleString('es-AR')}. Los cobros locales se conservan. Si es un archivo anterior, también se verán saldos anteriores.`,
        showCancelButton: true, confirmButtonText: 'Importar respaldo', cancelButtonText: 'Cancelar' });
      if (!confirm.isConfirmed) return;
      const success = await this.syncService.importSnapshot(file, true);
      if (success) {
        Swal.success('Respaldo importado', 'El respaldo se guardó localmente para uso sin conexión.');
      } else {
        Swal.fire('Error', this.syncService.importError, 'error');
      }
    } catch (err) {
      console.error(err);
      Swal.fire('Error', err instanceof Error ? err.message : 'Hubo un problema al importar el archivo.', 'error');
    } finally {
      input.value = ''; // Reset input
      this.offlineBusy = false;
    }
  }

  // Helper para mostrar "Noviembre 2025"
  formatDateToMonthYear(dateInput: Date | string): string {
      const date = new Date(dateInput);
      return date.toLocaleDateString('es-ES', { month: 'long', year: 'numeric', timeZone: 'UTC' }); 
  }

  // --- SMTP Config Methods ---
  loadConfigs() {
    this.communicationService.getAllSmtpConfigs().subscribe({
      next: (data) => this.smtpConfigs.set(data),
      error: (err) => console.error('Error al cargar configs SMTP', err)
    });
  }

  openModal(config?: SmtpConfig) {
    this.showSmtpPassword = false;
    if (config) {
      this.currentConfig.set({ ...config });
    } else {
      this.resetForm();
    }
    this.isModalOpen.set(true);
  }

  closeModal() {
    this.isModalOpen.set(false);
  }

  resetForm() {
    this.currentConfig.set({
      id: null,
      name: '',
      host: '',
      port: 587,
      email: '',
      password: '',
      useSsl: true,
      enableBcc: false,
      bccEmail: '',
      isReceiptDefault: false
    });
  }

  updateSmtpField(field: keyof SmtpConfig, value: string | number | boolean): void {
    this.currentConfig.update(config => ({
      ...config,
      [field]: value
    } as SmtpConfig));
  }

  toggleSmtpPassword(): void {
    this.showSmtpPassword = !this.showSmtpPassword;
  }

  saveConfig() {
    const config = {
      ...this.currentConfig(),
      name: this.currentConfig().name.trim(),
      host: this.currentConfig().host.trim(),
      email: this.currentConfig().email.trim(),
      bccEmail: this.currentConfig().bccEmail.trim()
    };

    if (!config.name || !config.host || !config.email || !config.password) {
      Swal.fire({
        icon: 'warning',
        title: 'Faltan datos',
        text: 'Completá el nombre, host, usuario y contraseña del servidor.'
      });
      return;
    }

    if (!this.isValidEmail(config.email) || (config.enableBcc && !this.isValidEmail(config.bccEmail))) {
      Swal.fire({
        icon: 'warning',
        title: 'Email inválido',
        text: 'Revisá la dirección de correo ingresada antes de continuar.'
      });
      return;
    }

    if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
      Swal.fire({
        icon: 'warning',
        title: 'Puerto inválido',
        text: 'Ingresá un puerto entre 1 y 65535.'
      });
      return;
    }

    if (config.enableBcc && !config.bccEmail) {
      Swal.fire({
        icon: 'warning',
        title: 'Falta el correo de copia',
        text: 'Ingresá una dirección para activar la copia oculta.'
      });
      return;
    }

    this.currentConfig.set(config);
    
    if (config.id) {
      // Update vía Service
      this.communicationService.updateSmtpConfig(config).subscribe({
        next: () => {
          this.loadConfigs();
          this.closeModal();
          Swal.success('Servidor SMTP actualizado', `Los cambios de “${config.name}” se guardaron correctamente.`);
        },
        error: () => Swal.fire({
          icon: 'error',
          title: 'No se pudo actualizar',
          text: 'Revisá los datos e intentá nuevamente.'
        })
      });
    } else {
      // Create vía Service
      this.communicationService.createSmtpConfig(config).subscribe({
        next: () => {
          this.loadConfigs();
          this.closeModal();
          Swal.success('Servidor SMTP creado', `El servidor “${config.name}” se agregó correctamente.`);
        },
        error: () => Swal.fire({
          icon: 'error',
          title: 'No se pudo crear',
          text: 'El servidor no fue guardado. Revisá los datos e intentá nuevamente.'
        })
      });
    }
  }

  private isValidEmail(email: string): boolean {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }

  async deleteConfig(id: number): Promise<void> {
    const confirmed = await this.deleteConfirmation.confirm({
      headerTitle: 'Confirmar Eliminación',
      message: 'Las comunicaciones futuras ya no podrán usar esta configuración.'
    });
    if (!confirmed) return;

    this.communicationService.deleteSmtpConfig(id).subscribe({
      next: () => {
        this.loadConfigs();
        Swal.success('Servidor SMTP eliminado', 'La configuración del servidor se eliminó correctamente.');
      },
      error: () => Swal.fire({
        icon: 'error',
        title: 'No se pudo eliminar',
        text: 'Intentá nuevamente en unos instantes.'
      })
    });
  }

  // --- Receptores externos para comunicados masivos ---
  loadMassRecipients(): void {
    this.massRecipientService.getAll().subscribe({
      next: (data) => {
        this.massRecipients = data;
        this.ensureMassRecipientPageInRange();
      },
      error: (err) => {
        console.error('Error al cargar receptores de comunicados', err);
        this.showToastNotification('No se pudieron cargar los receptores de comunicados.', 'error');
      }
    });
  }

  get filteredMassRecipients(): MassCommunicationRecipient[] {
    const searchTerm = this.normalizeMassRecipientSearchValue(this.massRecipientSearchTerm);
    if (!searchTerm) return this.massRecipients;

    return this.massRecipients.filter(recipient =>
      [recipient.name, recipient.type, recipient.email, recipient.phone]
        .some(value => this.normalizeMassRecipientSearchValue(value).includes(searchTerm))
    );
  }

  get massRecipientRangeStart(): number {
    return this.filteredMassRecipients.length === 0
      ? 0
      : (this.massRecipientCurrentPage - 1) * this.massRecipientItemsPerPage + 1;
  }

  get massRecipientRangeEnd(): number {
    return Math.min(
      this.massRecipientCurrentPage * this.massRecipientItemsPerPage,
      this.filteredMassRecipients.length
    );
  }

  onMassRecipientSearchChanged(): void {
    this.massRecipientCurrentPage = 1;
  }

  clearMassRecipientSearch(): void {
    this.massRecipientSearchTerm = '';
    this.massRecipientCurrentPage = 1;
  }

  onMassRecipientItemsPerPageChanged(): void {
    this.massRecipientCurrentPage = 1;
  }

  onMassRecipientPageChanged(page: number): void {
    this.massRecipientCurrentPage = page;
  }

  private ensureMassRecipientPageInRange(): void {
    const totalPages = Math.max(
      1,
      Math.ceil(this.filteredMassRecipients.length / this.massRecipientItemsPerPage)
    );
    this.massRecipientCurrentPage = Math.min(this.massRecipientCurrentPage, totalPages);
  }

  private normalizeMassRecipientSearchValue(value: string | null | undefined): string {
    return (value ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toLocaleLowerCase('es-AR');
  }

  openMassRecipientModal(recipient?: MassCommunicationRecipient): void {
    if (recipient) {
      this.editingMassRecipientId = recipient.id;
      this.massRecipientForm = {
        name: recipient.name ?? '',
        email: recipient.email ?? '',
        phone: recipient.phone ?? '',
        type: recipient.type ?? ''
      };
    } else {
      this.editingMassRecipientId = null;
      this.massRecipientForm = {
        name: '',
        email: '',
        phone: '',
        type: ''
      };
    }

    this.showMassRecipientModal = true;
  }

  closeMassRecipientModal(): void {
    this.showMassRecipientModal = false;
  }

  saveMassRecipient(): void {
    const dto: UpsertMassCommunicationRecipient = {
      name: this.massRecipientForm.name?.trim() ?? '',
      email: this.massRecipientForm.email?.trim() ?? '',
      phone: this.massRecipientForm.phone?.trim() ?? '',
      type: this.massRecipientForm.type?.trim() ?? ''
    };

    if (dto.email && !this.isValidEmail(dto.email)) {
      this.showToastNotification('Revisá la dirección de correo ingresada antes de continuar.', 'error');
      return;
    }

    const request = this.editingMassRecipientId
      ? this.massRecipientService.update(this.editingMassRecipientId, dto)
      : this.massRecipientService.create(dto);

    request.subscribe({
      next: () => {
        const wasEditing = this.editingMassRecipientId !== null;
        this.loadMassRecipients();
        this.closeMassRecipientModal();
        this.showToastNotification(
          wasEditing ? 'Receptor actualizado' : 'Receptor agregado',
          'success'
        );
      },
      error: (err) => {
        console.error('Error al guardar receptor de comunicados', err);
        this.showToastNotification('No se pudo guardar el receptor.', 'error');
      }
    });
  }

  async deleteMassRecipient(id: number): Promise<void> {
    const confirmed = await this.deleteConfirmation.confirm({
      headerTitle: 'Eliminar receptor',
      message: 'El contacto dejará de participar en los próximos comunicados masivos.'
    });
    if (!confirmed) return;

    this.massRecipientService.delete(id).subscribe({
      next: () => {
        this.massRecipients = this.massRecipients.filter(recipient => recipient.id !== id);
        this.ensureMassRecipientPageInRange();
        this.showToastNotification('Receptor eliminado', 'success');
      },
      error: (err) => {
        console.error('Error al eliminar receptor de comunicados', err);
        this.showToastNotification('No se pudo eliminar el receptor.', 'error');
      }
    });
  }

  openMassRecipientImportModal(): void {
    this.massRecipientImportFile = null;
    this.massRecipientImportType = 'Inmobiliaria';
    this.massRecipientImportReactivateInactive = false;
    this.massRecipientImportPreview = null;
    this.isLoadingMassRecipientImport = false;
    this.showMassRecipientImportModal = true;
  }

  closeMassRecipientImportModal(): void {
    if (this.isLoadingMassRecipientImport) return;
    this.showMassRecipientImportModal = false;
    this.massRecipientImportFile = null;
    this.massRecipientImportPreview = null;
  }

  onMassRecipientImportFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    if (!file) return;

    const extension = file.name.toLowerCase().split('.').pop();
    if (!extension || !['csv', 'tsv', 'xlsx'].includes(extension)) {
      this.massRecipientImportFile = null;
      this.massRecipientImportPreview = null;
      this.showToastNotification('El archivo debe ser CSV, TSV o XLSX.', 'error');
      return;
    }

    this.massRecipientImportFile = file;
    this.massRecipientImportPreview = null;
  }

  previewMassRecipientImport(): void {
    if (!this.massRecipientImportFile) {
      this.showToastNotification('Seleccioná un archivo para continuar.', 'error');
      return;
    }

    const recipientType = this.massRecipientImportType.trim();
    if (!recipientType) {
      this.showToastNotification('Indicá el rubro que tendrán los receptores.', 'error');
      return;
    }

    this.isLoadingMassRecipientImport = true;
    this.massRecipientService.import(
      this.massRecipientImportFile,
      recipientType,
      this.massRecipientImportReactivateInactive,
      true
    ).subscribe({
      next: result => {
        this.massRecipientImportPreview = result;
        this.isLoadingMassRecipientImport = false;
      },
      error: err => {
        console.error('Error al previsualizar la importación de receptores', err);
        this.isLoadingMassRecipientImport = false;
        this.showToastNotification(
          err?.error?.message || 'No se pudo analizar el archivo seleccionado.',
          'error'
        );
      }
    });
  }

  onMassRecipientImportOptionsChanged(): void {
    if (this.massRecipientImportFile) {
      this.previewMassRecipientImport();
    }
  }

  confirmMassRecipientImport(): void {
    const preview = this.massRecipientImportPreview;
    if (!this.massRecipientImportFile || !preview || preview.validRows === 0) return;

    this.isLoadingMassRecipientImport = true;
    this.massRecipientService.import(
      this.massRecipientImportFile,
      this.massRecipientImportType.trim(),
      this.massRecipientImportReactivateInactive,
      false
    ).subscribe({
      next: result => {
        this.isLoadingMassRecipientImport = false;
        this.loadMassRecipients();
        this.closeMassRecipientImportModal();
        this.showToastNotification(
          `Importación completada: ${result.importedCount} receptores nuevos.`,
          'success'
        );
      },
      error: err => {
        console.error('Error al importar receptores de comunicados', err);
        this.isLoadingMassRecipientImport = false;
        this.showToastNotification(
          err?.error?.message || 'No se pudo completar la importación.',
          'error'
        );
      }
    });
  }

  loadWarehouses(): void {
    this.warehouseService.getWarehouses().subscribe({
      next: (data) => this.warehouses = data,
      error: (err) => console.error('Error cargando depósitos', err)
    });
  }

  // --- Warehouses methods ---
  
  openCreateWarehouseModal() {
    this.newWarehouse = { name: '', address: '' };
    this.showCreateWarehouseModal = true;
  }
  
  closeCreateWarehouseModal() { this.showCreateWarehouseModal = false; }
  
  saveNewWarehouse() {
    if(!this.newWarehouse.name) {
       Swal.fire('Error', 'El nombre es obligatorio', 'warning');
       return;
    }
    this.warehouseService.createWarehouse(this.newWarehouse).subscribe({
      next: () => {
         Swal.success('Depósito creado', 'El depósito se agregó correctamente.');
         this.loadWarehouses();
         this.closeCreateWarehouseModal();
      },
      error: (err) => Swal.fire('Error', 'No se pudo crear el depósito', 'error')
    });
  }

  openEditWarehouseModal(wh: Warehouse) {
      this.editingWarehouse = { ...wh };
      this.showEditWarehouseModal = true;
  }
  
  closeEditWarehouseModal() { this.showEditWarehouseModal = false; }
  
  saveUpdatedWarehouse() {
     if(!this.editingWarehouse.name) {
       Swal.fire('Error', 'El nombre es obligatorio', 'warning');
       return;
    }
    const dto: UpdateWarehouseDto = { 
        name: this.editingWarehouse.name, 
        address: this.editingWarehouse.address 
    };
    this.warehouseService.updateWarehouse(this.editingWarehouse.id, dto).subscribe({
      next: () => {
         Swal.success('Depósito actualizado', 'Los cambios se guardaron correctamente.');
         this.loadWarehouses();
         this.closeEditWarehouseModal();
      },
      error: (err) => Swal.fire('Error', 'No se pudo actualizar', 'error')
    });
  }

  async deleteWarehouse(wh: Warehouse): Promise<void> {
    const confirmed = await this.deleteConfirmation.confirm({
      message: 'Esta acción eliminará el depósito',
      highlightedText: wh.name,
      messageSuffix: '.'
    });
    if (!confirmed) return;

    this.warehouseService.deleteWarehouse(wh.id).subscribe({
      next: () => {
        Swal.success('Depósito eliminado', 'El depósito se eliminó correctamente.');
        this.loadWarehouses();
      },
      error: (err) => {
        const msg = err.error?.message || 'Error al eliminar.';
        Swal.fire('Error', msg, 'error');
      }
    });
  }

  openCreateLockerTypeModal() {
    this.newLockerType = { name: '', m3: 0 };
    this.showCreateLockerTypeModal = true;
  }

  closeCreateLockerTypeModal() { this.showCreateLockerTypeModal = false; }

  saveNewLockerType() {
    if(!this.newLockerType.name) {
       Swal.fire('Error', 'El nombre es obligatorio', 'warning');
       return;
    }
    this.lockerTypeService.createLockerType(this.newLockerType).subscribe({
      next: () => {
         Swal.success('Tipo de baulera creado', 'El tipo de baulera se agregó correctamente.');
          this.loadLockerTypes();
          this.closeCreateLockerTypeModal();
      },
      error: (err) => Swal.fire('Error', 'No se pudo crear el tipo de baulera', 'error')
    });
  }

  openUpdateLockerTypeModal(lt: LockerType) {
    this.editingLockerType = { ...lt };
    this.showEditLockerTypeModal = true;
  }

  async deleteLockerType(lt: LockerType): Promise<void> {
    const confirmed = await this.deleteConfirmation.confirm({
      message: 'Esta acción eliminará el tipo de baulera',
      highlightedText: lt.name,
      messageSuffix: '.'
    });
    if (!confirmed) return;

    this.lockerTypeService.deleteLockerType(lt.id).subscribe({
      next: () => {
        Swal.success('Tipo de baulera eliminado', 'El tipo de baulera se eliminó correctamente.');
        this.loadLockerTypes();
      },
      error: (err) => {
        const msg = err.error?.message || 'Error al eliminar.';
        Swal.fire('Error', msg, 'error');
      }
    });
  }

  closeEditLockerTypeModal() { this.showEditLockerTypeModal = false; }
  
  saveUpdatedLockerType() {
    if(!this.editingLockerType.name) {
       Swal.fire('Error', 'El nombre es obligatorio', 'warning');
       return;
    }
    const dto: CreateLockerTypeDto = {
      name: this.editingLockerType.name,
      m3: this.editingLockerType.m3
    };
    this.lockerTypeService.updateLockerType(this.editingLockerType.id, dto).subscribe({
      next: () => {
         Swal.success('Tipo de baulera actualizado', 'Los cambios se guardaron correctamente.');
         this.loadLockerTypes();
         this.closeEditLockerTypeModal();
      },
      error: (err) => Swal.fire('Error', 'No se pudo actualizar el tipo de baulera', 'error')
    });
  }

}
