import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { environment } from '../../../environments/environments';

/** La única escritura propia del Observador: reasignar las bauleras de un contrato activo. */
@Injectable({ providedIn: 'root' })
export class ObserverService {
  private readonly http = inject(HttpClient);
  private readonly base = environment.apiUrl + '/observer';

  updateLockers(id: number, rentalId: number, expectedLockerIds: number[], lockerIds: number[]) {
    return this.http.put<void>(this.base + '/clients/' + id + '/lockers', { rentalId, expectedLockerIds, lockerIds });
  }
}
