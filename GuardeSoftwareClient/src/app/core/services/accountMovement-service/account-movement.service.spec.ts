import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { AccountMovementService } from './account-movement.service';

describe('AccountMovementService', () => {
  let service: AccountMovementService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(AccountMovementService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });
});
