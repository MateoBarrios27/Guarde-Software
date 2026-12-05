import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { LockerTypeService } from './locker-type.service';

describe('LockerTypeService', () => {
  let service: LockerTypeService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(LockerTypeService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });
});
