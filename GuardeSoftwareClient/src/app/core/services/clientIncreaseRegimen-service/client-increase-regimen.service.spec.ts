import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { ClientIncreaseRegimenService } from './client-increase-regimen.service';

describe('ClientIncreaseRegimenService', () => {
  let service: ClientIncreaseRegimenService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(ClientIncreaseRegimenService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });
});
