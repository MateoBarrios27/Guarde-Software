import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { firstValueFrom } from 'rxjs';
import { MonthlyIncreaseService } from './monthly-increase.service';
import { DataRefreshService } from '../data-refresh-service/data-refresh.service';

describe('MonthlyIncreaseService defaults', () => {
  let service: MonthlyIncreaseService;
  let http: HttpTestingController;
  let notify: jasmine.Spy;
  beforeEach(() => {
    notify = jasmine.createSpy('notify');
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(),
      { provide: DataRefreshService, useValue: { notify } }] });
    service = TestBed.inject(MonthlyIncreaseService);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  const effectiveRequest = (month: string) => (request: { url: string }) =>
    request.url.endsWith(`/MonthlyIncrease/effective/${month}`);
  const defaultRequest = (request: { url: string }) => request.url.endsWith('/MonthlyIncrease/default');

  it('asks for the effective percentage of the exact increase month', async () => {
    const result = firstValueFrom(service.getEffectiveForMonth(2026, 3));
    http.expectOne(effectiveRequest('2026-03')).flush({ month: '2026-03', percentage: 7.3, fromDefault: false });
    expect(await result).toEqual({ month: '2026-03', percentage: 7.3, fromDefault: false });
  });
  it('reads a fresh value each time the effective percentage is requested', async () => {
    const first = firstValueFrom(service.getEffectiveForMonth(2026, 11));
    http.expectOne(effectiveRequest('2026-11')).flush({ month: '2026-11', percentage: 10, fromDefault: true });
    expect((await first).percentage).toBe(10);
    const second = firstValueFrom(service.getEffectiveForMonth(2026, 11));
    http.expectOne(effectiveRequest('2026-11')).flush({ month: '2026-11', percentage: 9, fromDefault: false });
    expect((await second).percentage).toBe(9);
  });
  it('reads the default percentage', async () => {
    const result = firstValueFrom(service.getDefault());
    const request = http.expectOne(defaultRequest);
    expect(request.request.method).toBe('GET');
    request.flush({ percentage: 10, isStored: false });
    expect(await result).toEqual({ percentage: 10, isStored: false });
  });
  it('saves the default percentage and notifies the data change', async () => {
    const result = firstValueFrom(service.updateDefault(12.5));
    const request = http.expectOne(defaultRequest);
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual({ percentage: 12.5 });
    expect(notify).not.toHaveBeenCalled();
    request.flush(null, { status: 204, statusText: 'No Content' });
    await result;
    expect(notify).toHaveBeenCalledOnceWith('catalog');
  });
});
