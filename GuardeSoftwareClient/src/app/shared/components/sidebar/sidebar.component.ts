import { Component, EventEmitter, Input, OnInit, Output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterModule } from '@angular/router';
import { IconComponent } from '../icon/icon.component';
import { AuthService } from '../../../core/services/auth-service/auth.service';
import { ChatService } from '../../../core/services/chat-service/chat.service';

interface MenuItem {
  path: string;
  title: string;
  icon: string;
  adminOnly?: boolean;
  hiddenForObserver?: boolean;
}

@Component({
  selector: 'app-sidebar',
  standalone: true,
  imports: [CommonModule, RouterModule, IconComponent],
  templateUrl: './sidebar.component.html',
  styleUrls: ['./sidebar.component.css'],
})
export class SidebarComponent implements OnInit {
  constructor(public authService: AuthService, private router: Router, public chat: ChatService) {}

  userName = '';
  firstName = '';
  lastName = '';

  @Input() isOpen = false;
  @Output() closeSidebar = new EventEmitter<void>();

  menuItems: MenuItem[] = [
    { path: '/clients', title: 'Clientes', icon: 'user' },
    { path: '/finances', title: 'Finanzas', icon: 'dollar-sign', hiddenForObserver: true },
    { path: '/chat', title: 'Chat en vivo', icon: 'message-square', hiddenForObserver: true },
    { path: '/communications', title: 'Comunicaciones', icon: 'message-circle' },
    { path: '/lockers', title: 'Bauleras', icon: 'package' },
    { path: '/statistics', title: 'Estadísticas', icon: 'file-text', hiddenForObserver: true },
    { path: '/settings', title: 'Configuración', icon: 'settings' },
    { path: '/cash', title: 'Caja', icon: 'dollar', adminOnly: true, hiddenForObserver: true },
  ];

  ngOnInit(): void {
    this.userName = localStorage.getItem('userName') ?? '';
    this.firstName = localStorage.getItem('firstName') ?? '';
    this.lastName = localStorage.getItem('lastName') ?? '';
  }

  get userInitial(): string {
    const name = (this.firstName || localStorage.getItem('firstName') || this.userName || localStorage.getItem('userName') || 'U').trim();
    return name ? name.charAt(0).toUpperCase() : 'U';
  }

  onLinkClick(): void {
    if (window.innerWidth < 1024) {
      this.closeSidebar.emit();
    }
  }

  isMenuItemVisible(item: MenuItem): boolean {
    return (!item.adminOnly || this.authService.isAdmin())
      && (!item.hiddenForObserver || !this.authService.isObserver());
  }

  async logout(): Promise<void> {
    // SweetAlert is only needed after the user presses Logout, so keep it out
    // of the critical JavaScript required to paint the Clients route.
    const { default: Swal } = await import('../../services/ui-alert.service');
    const result = await Swal.fire({
      title: '¿Cerrar sesión?',
      text: 'Tu sesión actual se cerrará',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: 'Sí, cerrar sesión',
      cancelButtonText: 'Cancelar',
      reverseButtons: true,
      confirmButtonColor: '#d33',
      cancelButtonColor: '#3085d6'
    });

    if (result.isConfirmed) {
      this.authService.logout();
      await this.router.navigate(['/login']);
    }
  }
}
