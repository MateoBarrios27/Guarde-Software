import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { LockersComponent } from './lockers.component';

describe('LockersComponent', () => {
  let component: LockersComponent;
  let fixture: ComponentFixture<LockersComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [LockersComponent],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(LockersComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
