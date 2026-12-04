import { Injectable } from '@angular/core';
import * as signalR from '@microsoft/signalr';
import { BehaviorSubject, Subject } from 'rxjs';
import { environment } from '../../../../environments/environments';

/** Una pestaña con la Caja abierta (CashHub → CashPresenceChanged). */
export interface CashPresenceEntry {
  connectionId: string;
  userKey: string;
  userName: string;
  displayName: string;
  month: number;
  year: number;
  /** Cuenta cuyo saldo tiene en foco; null si sólo está mirando. */
  editingAccountId: number | null;
  joinedAtUtc: string;
  editingSinceUtc: string | null;
}

@Injectable({
  providedIn: 'root'
})
export class CashSignalrService {
  private hubConnection: signalR.HubConnection | undefined;
  private startPromise?: Promise<void>;
  private stopPromise?: Promise<void>;

  // Observable que emite cuando la caja fue actualizada por cualquier cliente
  private cashUpdatedSource = new Subject<void>();
  public onCashUpdated$ = this.cashUpdatedSource.asObservable();

  // Presencia: foto completa de quién tiene la Caja abierta y en qué saldo está.
  private presenceSource = new BehaviorSubject<CashPresenceEntry[]>([]);
  public presence$ = this.presenceSource.asObservable();

  /** Lo que esta pestaña anunció, para volver a anunciarlo al reconectar. */
  private joinedPeriod: { month: number; year: number } | null = null;
  private focusedAccountId: number | null = null;

  /** Id de la conexión de esta pestaña (para no mostrarse a sí misma en la presencia). */
  get connectionId(): string | null {
    return this.hubConnection?.connectionId ?? null;
  }

  /**
   * Inicia la conexión SignalR con el Hub de Caja.
   */
  public startConnection(): Promise<void> {
    // Volver a Caja mientras la conexión anterior todavía se está cerrando: esperar el cierre y conectar de nuevo.
    if (this.hubConnection?.state === signalR.HubConnectionState.Disconnecting && this.stopPromise) {
      return this.stopPromise.then(() => this.startConnection());
    }
    if (this.hubConnection && this.hubConnection.state !== signalR.HubConnectionState.Disconnected) {
      return this.startPromise ?? Promise.resolve(); // Ya está conectado o conectando
    }

    const token = localStorage.getItem('authToken');
    const hubUrl = environment.apiUrl.replace('/api', '') + '/hubs/cash';

    this.hubConnection = new signalR.HubConnectionBuilder()
      .withUrl(hubUrl, {
        accessTokenFactory: () => token ?? '',
        skipNegotiation: false,
        transport: signalR.HttpTransportType.WebSockets
      })
      .withAutomaticReconnect()
      .configureLogging(signalR.LogLevel.Warning)
      .build();

    // Escuchar el evento que emite el backend
    this.hubConnection.on('CashUpdated', () => {
      this.cashUpdatedSource.next();
    });
    this.hubConnection.on('CashPresenceChanged', (entries: CashPresenceEntry[]) => {
      this.presenceSource.next(entries ?? []);
    });
    this.hubConnection.onreconnecting(() => this.presenceSource.next([]));
    // Al reconectar el servidor ya no conoce esta pestaña (cambió el connectionId): volver a anunciarse.
    this.hubConnection.onreconnected(() => { void this.announce(); });

    this.startPromise = this.hubConnection
      .start()
      .then(() => this.announce())
      .catch(err => console.error('[CashSignalrService] Error al conectar SignalR:', err));
    return this.startPromise;
  }

  /**
   * Detiene la conexión SignalR.
   */
  public stopConnection(): void {
    this.joinedPeriod = null;
    this.focusedAccountId = null;
    this.presenceSource.next([]);
    if (this.hubConnection) {
      this.stopPromise = this.hubConnection.stop()
        .catch(err => console.error('[CashSignalrService] Error al detener SignalR:', err));
    }
    this.startPromise = undefined;
  }

  /** Anuncia que esta pestaña mira la Caja de ese mes (también al cambiar de mes). */
  public joinCash(month: number, year: number): void {
    this.joinedPeriod = { month, year };
    this.focusedAccountId = null;
    void this.invokeWhenConnected('JoinCash', month, year);
  }

  /** El usuario hizo foco en el saldo de una cuenta: los demás lo ven «editando». */
  public focusAccount(accountId: number | null | undefined): void {
    if (!accountId || this.focusedAccountId === accountId) return;
    this.focusedAccountId = accountId;
    void this.invokeWhenConnected('FocusAccount', accountId);
  }

  /** El usuario dejó el saldo de esa cuenta. */
  public blurAccount(accountId: number | null | undefined): void {
    if (!accountId || this.focusedAccountId !== accountId) return;
    this.focusedAccountId = null;
    void this.invokeWhenConnected('BlurAccount', accountId);
  }

  private async announce(): Promise<void> {
    if (!this.joinedPeriod) return;
    await this.invokeWhenConnected('JoinCash', this.joinedPeriod.month, this.joinedPeriod.year);
    if (this.focusedAccountId) {
      await this.invokeWhenConnected('FocusAccount', this.focusedAccountId);
    }
  }

  /** La presencia es un extra: si el hub no responde, la Caja sigue funcionando sin ella. */
  private async invokeWhenConnected(method: string, ...args: unknown[]): Promise<void> {
    if (this.hubConnection?.state !== signalR.HubConnectionState.Connected) return;
    try {
      await this.hubConnection.invoke(method, ...args);
    } catch (err) {
      console.warn(`[CashSignalrService] ${method} falló:`, err);
    }
  }
}
