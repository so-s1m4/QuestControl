import { HttpClient } from "@angular/common/http";
import { Component, DestroyRef, computed, inject, input, output, signal } from "@angular/core";
import QRCode from "qrcode";
import { firstValueFrom, timeout } from "rxjs";
import { CountPhoneLink } from "./inventory-count-scanner.component";

@Component({
  selector: "app-inventory-count-phone-link",
  template: `
    <section>
      <div class="top">
        <div>
          <h4>Телефон для инвентаризации</h4>
          <p role="status">{{ link()?.connected ? 'Телефон подключён. Результаты появляются здесь автоматически.'
            : link() ? 'Ожидаем подключения телефона.' : 'Сканируйте наклейки с телефона и следите за списком на компьютере.' }}</p>
        </div>
        <div class="actions">
          @if (link()) {
            @if (qr()) {
              <button type="button" class="secondary" (click)="showQr.set(!showQr())">{{ showQr() ? 'Скрыть QR' : 'Показать QR' }}</button>
            } @else {
              <button type="button" class="secondary" (click)="connect()" [disabled]="working()">Новый QR</button>
            }
            <button type="button" class="secondary" (click)="disconnect()" [disabled]="working()">Отключить телефон</button>
          } @else {
            <button type="button" (click)="connect()" [disabled]="working()">Подключить телефон</button>
          }
        </div>
      </div>
      @if (showQr() && qr(); as code) {
        <div class="qr">
          <img [src]="code.image" alt="QR-код для подключения телефона к инвентаризации" width="152" height="152">
          <div>
            <p>Откройте QR камерой телефона один раз на всю проверку.</p>
            <a [href]="code.url" target="_blank" rel="noopener noreferrer">Открыть ссылку</a>
          </div>
        </div>
      }
      @if (error()) { <p class="error" role="alert">{{ error() }}</p> }
    </section>
  `,
  styles: `
    section{display:grid;gap:12px;padding:14px;border:1px solid var(--line);border-radius:14px;background:var(--surface)}
    .top,.actions,.qr{display:flex;align-items:center;flex-wrap:wrap;gap:10px}
    .top{justify-content:space-between}.qr{gap:14px}h4,p{margin:0}p{color:var(--muted);font-size:13px;margin-top:3px}
    .qr img{border-radius:10px;background:#fff}a{display:inline-block;margin-top:6px;color:var(--ink);text-underline-offset:3px}
    button.secondary{background:var(--surface);border:1px solid var(--line);color:var(--ink);box-shadow:none}
    .error{color:var(--danger)}
  `,
})
export class InventoryCountPhoneLinkComponent {
  private readonly http = inject(HttpClient);
  private readonly destroy = inject(DestroyRef);
  readonly countId = input.required<string>();
  readonly link = input<CountPhoneLink | null>(null);
  readonly linkChanged = output<CountPhoneLink | null>();
  readonly working = signal(false);
  readonly error = signal("");
  readonly showQr = signal(false);
  private readonly generated = signal<{ id: string; url: string; image: string } | null>(null);
  readonly qr = computed(() => {
    const generated = this.generated();
    return generated?.id === this.link()?.id ? generated : null;
  });

  async connect() {
    const countId = this.countId();
    const endpoint = this.endpoint(countId);
    this.working.set(true);
    this.error.set("");
    try {
      const { token, ...link } = await firstValueFrom(this.http.post<CountPhoneLink & { token: string }>(endpoint, {}).pipe(timeout(15_000)));
      if (!this.current(countId)) return;
      this.linkChanged.emit(link);
      const url = new URL("/inventory/phone", location.origin);
      url.hash = token;
      const image = await QRCode.toDataURL(url.href, { width: 304 });
      if (!this.current(countId)) return;
      this.generated.set({ id: link.id, url: url.href, image });
      this.showQr.set(true);
    } catch {
      if (this.current(countId)) this.error.set("Не удалось создать QR. Попробуйте ещё раз.");
    } finally {
      if (!this.destroy.destroyed) this.working.set(false);
    }
  }

  async disconnect() {
    const link = this.link();
    if (!link || this.working()) return;
    const countId = this.countId();
    this.working.set(true);
    this.error.set("");
    try {
      await firstValueFrom(this.http.delete(`${this.endpoint(countId)}/${link.id}`).pipe(timeout(15_000)));
      if (this.current(countId) && this.link()?.id === link.id) {
        this.linkChanged.emit(null);
        this.generated.set(null);
        this.showQr.set(false);
      }
    } catch {
      if (this.current(countId)) this.error.set("Не удалось отключить телефон. Попробуйте ещё раз.");
    } finally {
      if (!this.destroy.destroyed) this.working.set(false);
    }
  }

  private endpoint(countId: string) {
    return `/api/inventory/electronics/counts/${countId}/phone-link`;
  }

  private current(countId: string) {
    return !this.destroy.destroyed && this.countId() === countId;
  }
}
