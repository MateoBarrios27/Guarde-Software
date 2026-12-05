import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { IncreaseRegimenService } from './increase-regimen.service';

describe('IncreaseRegimenService', () => {
  let service: IncreaseRegimenService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(IncreaseRegimenService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });
});
