import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { CashService } from './cash.service';

describe('CashService', () => {
  let service: CashService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(CashService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });
});
