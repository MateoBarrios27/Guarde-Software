import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { FinancesComponent } from './finances.component';
import { PaymentPresenceService } from '../../core/services/payment-presence/payment-presence.service';

describe('FinancesComponent', () => {
  let component: FinancesComponent;
  let fixture: ComponentFixture<FinancesComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [FinancesComponent],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])]
    })
    .compileComponents();

    // SignalR no pasa por HttpClientTesting: sin esto intenta conectar con la API real.
    spyOn(TestBed.inject(PaymentPresenceService), 'startConnection').and.resolveTo();

    fixture = TestBed.createComponent(FinancesComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
