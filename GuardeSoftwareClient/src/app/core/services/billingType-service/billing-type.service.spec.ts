import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { BillingTypeService } from './billing-type.service';

describe('BillingTypeService', () => {
  let service: BillingTypeService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(BillingTypeService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });
});
