import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { CashComponent } from './cash.component';
import { CashSignalrService } from '../../core/services/cash-signalr/cash-signalr.service';

describe('CashComponent', () => {
  let component: CashComponent;
  let fixture: ComponentFixture<CashComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CashComponent],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])]
    })
    .compileComponents();

    // SignalR no pasa por HttpClientTesting: sin esto intenta conectar con la API real.
    spyOn(TestBed.inject(CashSignalrService), 'startConnection');

    fixture = TestBed.createComponent(CashComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
