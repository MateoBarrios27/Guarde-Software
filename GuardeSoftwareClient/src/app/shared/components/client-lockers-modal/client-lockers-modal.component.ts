import { A11yModule } from '@angular/cdk/a11y';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, EventEmitter, HostListener, Input, OnInit, Output, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { Subscription, forkJoin } from 'rxjs';

import { ClientDetailDTO } from '../../../core/dtos/client/ClientDetailDTO';
import { Locker } from '../../../core/models/locker';
import { Warehouse } from '../../../core/models/warehouse';
import { DataRefreshService } from '../../../core/services/data-refresh-service/data-refresh.service';
import { LockerService } from '../../../core/services/locker-service/locker.service';
import { LockerTypeService } from '../../../core/services/lockerType-service/locker-type.service';
import { ObserverService } from '../../../core/services/observer.service';
import { WarehouseService } from '../../../core/services/warehouse-service/warehouse.service';
import { naturalIdentifierCollator } from '../../utils/natural-sort';
import { IconComponent } from '../icon/icon.component';

interface LockerOption {
  locker: Locker;
  warehouse: string;
  type: string;
  searchText: string;
  initiallyAssigned: boolean;
}

/** «Cambiar bauleras» del Observador: edita únicamente qué bauleras tiene el contrato activo. */
@Component({
  selector: 'app-client-lockers-modal',
  imports: [CommonModule, A11yModule, FormsModule, IconComponent],
  templateUrl: './client-lockers-modal.component.html',
  styleUrl: './client-lockers-modal.component.css'
})
export class ClientLockersModalComponent implements OnInit {
  private readonly data = inject(ObserverService);
  private readonly lockers = inject(LockerService);
  private readonly warehouses = inject(WarehouseService);
  private readonly types = inject(LockerTypeService);
  private readonly refresh = inject(DataRefreshService);
  private readonly destroyRef = inject(DestroyRef);
  // Clientes usa OnPush: las respuestas de la API tienen que pedir el redibujado.
  private readonly cdr = inject(ChangeDetectorRef);

  @Input({ required: true }) client!: ClientDetailDTO;
  @Output() closed = new EventEmitter<void>();
  @Output() saved = new EventEmitter<void>();
  /** La ficha quedó desactualizada: hay que volver a pedirla. */
  @Output() outdated = new EventEmitter<void>();

  loading = false;
  saving = false;
  error = '';
  conflict = false;
  search = '';
  warehouseFilter = '';
  warehouseOptions: Warehouse[] = [];
  visibleOptions: LockerOption[] = [];
  selectedIds = new Set<number>();
  addedLabels: string[] = [];
  removedLabels: string[] = [];

  private options: LockerOption[] = [];
  private expectedIds: number[] = [];
  private catalogRequest?: Subscription;

  ngOnInit(): void {
    this.load();
  }

  get canSave(): boolean {
    return !this.saving && !this.loading && !this.conflict
      && (this.addedLabels.length > 0 || this.removedLabels.length > 0);
  }

  load(): void {
    this.catalogRequest?.unsubscribe();
    this.loading = true;
    this.error = '';
    this.expectedIds = (this.client.lockersList ?? []).map(locker => locker.id);
    this.selectedIds = new Set(this.expectedIds);

    this.catalogRequest = forkJoin({
      lockers: this.lockers.getLockers(), warehouses: this.warehouses.getWarehouses(), types: this.types.getLockerTypes()
    }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: ({ lockers, warehouses, types }) => {
        this.warehouseOptions = warehouses;
        const namesById = new Map(warehouses.map(warehouse => [warehouse.id, warehouse.name]));
        const typesById = new Map(types.map(type => [type.id, type.name]));
        this.options = lockers
          .filter(locker => this.selectedIds.has(locker.id) || (locker.isFreeSpace
            ? locker.status !== 'OCUPADO' : locker.status === 'DISPONIBLE' && !locker.rentalId))
          .map(locker => {
            const warehouse = namesById.get(locker.warehouseId) ?? '';
            const type = typesById.get(locker.lockerTypeId) ?? '';
            return {
              locker, warehouse, type, initiallyAssigned: this.selectedIds.has(locker.id),
              searchText: this.normalize([locker.identifier, warehouse, type].join(' '))
            };
          })
          .sort((first, second) => Number(second.initiallyAssigned) - Number(first.initiallyAssigned)
            || naturalIdentifierCollator.compare(first.locker.identifier ?? '', second.locker.identifier ?? ''));
        this.filter();
        this.updateChanges();
        this.loading = false;
        this.cdr.markForCheck();
      },
      error: () => {
        this.loading = false;
        this.error = 'No pudimos cargar las bauleras disponibles.';
        this.cdr.markForCheck();
      }
    });
  }

  filter(): void {
    const search = this.normalize(this.search.trim());
    this.visibleOptions = this.options.filter(option => option.searchText.includes(search)
      && (!this.warehouseFilter || String(option.locker.warehouseId) === this.warehouseFilter));
  }

  toggle(id: number, checked: boolean): void {
    if (this.saving || this.conflict) return;
    if (checked) this.selectedIds.add(id);
    else this.selectedIds.delete(id);
    this.updateChanges();
  }

  @HostListener('document:keydown.escape')
  close(): void {
    if (!this.saving) this.closed.emit();
  }

  save(): void {
    const client = this.client;
    if (!client.rentalId || !this.canSave) return;
    this.saving = true;
    this.error = '';
    this.data.updateLockers(client.id, client.rentalId, this.expectedIds, [...this.selectedIds])
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.saving = false;
          this.refresh.notify(['clients', 'lockers'], 'observer');
          this.saved.emit();
        },
        error: response => {
          this.saving = false;
          this.conflict = response.status === 409;
          this.error = response.error?.message || (this.conflict
            ? 'Las bauleras cambiaron. Actualizá la ficha.'
            : 'No pudimos guardar. Revisá la conexión e intentá de nuevo.');
          this.cdr.markForCheck();
        }
      });
  }

  private updateChanges(): void {
    const label = (identifier: string, warehouse: string) => [identifier, warehouse].filter(Boolean).join(' · ');
    this.addedLabels = this.options
      .filter(option => !option.initiallyAssigned && this.selectedIds.has(option.locker.id))
      .map(option => label(option.locker.identifier, option.warehouse));
    this.removedLabels = (this.client.lockersList ?? [])
      .filter(locker => !this.selectedIds.has(locker.id))
      .map(locker => label(locker.identifier, locker.warehouse));
  }

  private normalize(text: string): string {
    return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('es-AR');
  }
}
