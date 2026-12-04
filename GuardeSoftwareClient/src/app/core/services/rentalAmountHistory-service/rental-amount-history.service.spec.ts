import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { RentalAmountHistoryService } from './rental-amount-history.service';

describe('RentalAmountHistoryService', () => {
  let service: RentalAmountHistoryService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(RentalAmountHistoryService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });
});
