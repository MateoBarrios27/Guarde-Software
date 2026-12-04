import { CommonModule } from '@angular/common';
import { Component, NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router, RouterOutlet } from '@angular/router';
import { AppComponent } from './app.component';
import { AuthService } from './core/services/auth-service/auth.service';

@Component({ standalone: true, template: '' })
class BlankPageComponent {}

describe('AppComponent', () => {
  let fixture: ComponentFixture<AppComponent>;
  let app: AppComponent;
  let element: HTMLElement;

  const navigate = async (url: string): Promise<void> => {
    await TestBed.inject(Router).navigateByUrl(url);
    fixture.detectChanges();
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideRouter([
          { path: 'clients', component: BlankPageComponent, data: { title: 'Clientes' } },
          { path: 'untitled', component: BlankPageComponent },
          { path: 'login', component: BlankPageComponent },
        ]),
        { provide: AuthService, useValue: { isLoggedIn: () => false, isObserver: () => false } },
      ],
    })
      // Solo se prueba el armazón: los hijos tienen sus propios specs y efectos (IndexedDB, SignalR).
      .overrideComponent(AppComponent, {
        set: { imports: [CommonModule, RouterOutlet], schemas: [NO_ERRORS_SCHEMA] },
      })
      .compileComponents();

    fixture = TestBed.createComponent(AppComponent);
    app = fixture.componentInstance;
    element = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
  });

  it('should create the app', () => {
    expect(app).toBeTruthy();
  });

  it('should render the title of the active route', async () => {
    await navigate('/clients');

    expect(element.querySelector('h1')?.textContent?.trim()).toBe('Clientes');
  });

  it('should fall back to Dashboard when the route has no title', async () => {
    await navigate('/untitled');

    expect(element.querySelector('h1')?.textContent?.trim()).toBe('Dashboard');
  });

  it('should hide the application shell on the login route', async () => {
    await navigate('/login');

    expect(app.isLoginRoute).toBeTrue();
    expect(element.querySelector('.app-shell')).toBeNull();
  });

  it('should open and close the sidebar', () => {
    app.toggleSidebar();
    expect(app.isSidebarOpen).toBeTrue();

    app.closeSidebar();
    expect(app.isSidebarOpen).toBeFalse();
  });
});
