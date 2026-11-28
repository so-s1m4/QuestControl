import { HttpClient, HttpErrorResponse } from "@angular/common/http";
import { Component, computed, DestroyRef, effect, inject, input, output, signal, untracked } from "@angular/core";
import QRCode from "qrcode";
import { firstValueFrom, timeout } from "rxjs";

type Pair = { id: string; expiresAt: string; checkId: string | null; revision: number };
type PairLink = { url: string; image: string };
const endpoint = "/api/compliance/audit-capture";

@Component({
  selector: "app-audit-phone-link",
  template: `
    <section class="phone-link" aria-labelledby="audit-phone-heading">
      <div class="top">
        <div>
          <h2 id="audit-phone-heading">Телефон для аудита</h2>
          @if (pair()) {
            <p role="status">{{ syncing() ? 'Открываем выбранную проверку на телефоне…' : 'Телефон следует за выбранной проверкой.' }}</p>
          } @else {
            <p>Подключите телефон один раз, чтобы добавлять фото, QR-метки и файлы в течение аудита.</p>
          }
        </div>
        <div class="actions">
          @if (pair()) {
            @if (link()) {
              <button type="button" class="secondary" (click)="showQr.update(toggleQr)">{{ showQr() ? 'Скрыть QR' : 'Показать QR' }}</button>
            } @else {
              <button type="button" class="secondary" [disabled]="working()" (click)="connect()">Новый QR</button>
            }
            <button type="button" class="secondary" [disabled]="working()" (click)="disconnect()">Отключить телефон</button>
          } @else {
            <button type="button" class="secondary" [disabled]="working()" (click)="connect()">Подключить телефон</button>
          }
        </div>
      </div>
      @if (showQr() && link(); as current) {
        <div class="qr">
          <img [src]="current.image" width="152" height="152" alt="QR-код для подключения телефона ко всему аудиту">
          <div>
            <p>Отсканируйте QR-код камерой и держите страницу открытой на телефоне.</p>
            <a [href]="current.url" target="_blank" rel="noopener noreferrer">Открыть ссылку</a>
          </div>
        </div>
      }
      @if (error()) { <p class="problem" role="alert">{{ error() }}</p> }
    </section>
  `,
  styles: `
    .phone-link{display:grid;gap:12px;margin:12px 0;padding:16px;background:var(--card,#fff);border:1px solid var(--line,#dce2eb);border-radius:14px}
    .top,.actions,.qr{display:flex;align-items:center;flex-wrap:wrap;gap:10px}.top{justify-content:space-between}.qr{gap:14px}
    h2,p{margin:0}h2{font-size:17px}p{color:var(--muted,#526074)}h2+p{margin-top:4px}
    .qr img{width:152px;height:152px;border-radius:10px;background:#fff}
    a{display:inline-block;margin-top:6px;color:inherit;text-underline-offset:3px}
    button.secondary{background:var(--surface,#fff);border:1px solid var(--line,#dce2eb);color:var(--ink,#111827);box-shadow:none}
    .problem{color:#af262f}:host-context(.dark-theme) .problem{color:#ffc0c4}
  `,
})
export class AuditPhoneLinkComponent {
  private readonly http = inject(HttpClient);
  private readonly destroy = inject(DestroyRef);
  readonly userId = input.required<string>();
  readonly locationId = input.required<string>();
  readonly month = input.required<string>();
  readonly checkId = input<string | null>(null);
  readonly linked = output<boolean>();
  readonly pair = signal<Pair | null>(null);
  readonly link = signal<PairLink | null>(null);
  readonly showQr = signal(false);
  readonly working = signal(false);
  readonly syncing = signal(false);
  readonly error = signal("");
  readonly toggleQr = (value: boolean) => !value;
  private readonly storageKey = computed(() => `questcontrol.audit-phone.${this.userId()}.${this.locationId()}.${this.month()}`);
  private readonly syncingPairs = new Set<string>();
  private lastRevision = 0;
  private verifyRestored = false;
  private retry?: ReturnType<typeof setTimeout>;

  constructor() {
    effect(() => {
      const key = this.storageKey();
      untracked(() => {
        clearTimeout(this.retry);
        this.working.set(false);
        this.syncing.set(false);
        this.link.set(null);
        this.showQr.set(false);
        this.error.set("");
        const restored = this.restore(key);
        this.verifyRestored = Boolean(restored);
        this.pair.set(restored);
      });
    });
    effect(onCleanup => {
      const pair = this.pair();
      const expiresAt = pair ? Date.parse(pair.expiresAt) : 0;
      untracked(() => this.linked.emit(expiresAt > Date.now()));
      if (!pair) return;
      const timer = setTimeout(() => {
        if (this.pair()?.id === pair.id) this.reset("Подключение истекло. Чтобы продолжить, создайте новый QR.");
      }, Math.max(0, expiresAt - Date.now()));
      onCleanup(() => clearTimeout(timer));
    });
    effect(() => {
      const pair = this.pair();
      const selected = this.checkId();
      if (pair && (this.verifyRestored || selected !== pair.checkId)) untracked(() => void this.syncSelection(pair.id));
    });
    this.destroy.onDestroy(() => clearTimeout(this.retry));
  }

  async connect() {
    if (this.working()) return;
    const key = this.storageKey();
    this.working.set(true);
    this.error.set("");
    try {
      const { token, ...pair } = await firstValueFrom(this.http.post<Pair & { token: string }>(endpoint, {
        locationId: this.locationId(), month: this.month(), checkId: this.checkId(),
      }).pipe(timeout(15_000)));
      if (!this.validPair(pair) || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error("Invalid audit pairing");
      if (!this.currentScope(key)) return;
      this.verifyRestored = false;
      this.store(key, pair);
      this.pair.set(pair);
      const url = new URL("/compliance/capture", location.origin);
      url.hash = token;
      const image = await QRCode.toDataURL(url.href, { width: 304 });
      if (!this.currentScope(key) || this.pair()?.id !== pair.id) return;
      this.link.set({ url: url.href, image });
      this.showQr.set(true);
    } catch {
      if (this.currentScope(key)) this.error.set("Не удалось подключить телефон. Попробуйте ещё раз.");
    } finally {
      if (this.currentScope(key)) this.working.set(false);
    }
  }

  async disconnect() {
    const pair = this.pair();
    if (!pair || this.working()) return;
    const key = this.storageKey();
    this.working.set(true);
    this.error.set("");
    try {
      await firstValueFrom(this.http.delete(`${endpoint}/${pair.id}`).pipe(timeout(10_000)));
      if (this.currentScope(key)) this.reset();
    } catch (failure) {
      if (!this.currentScope(key)) return;
      if (this.missing(failure)) this.reset();
      else this.error.set("Не удалось отключить телефон. Попробуйте ещё раз.");
    } finally {
      if (this.currentScope(key)) this.working.set(false);
    }
  }

  private async syncSelection(pairId: string) {
    if (this.syncingPairs.has(pairId)) return;
    const key = this.storageKey();
    const current = () => this.currentScope(key) && this.pair()?.id === pairId;
    clearTimeout(this.retry);
    this.syncingPairs.add(pairId);
    this.syncing.set(true);
    try {
      // Finish requests in order so a slower response cannot move the phone back to an earlier check.
      while (current()) {
        const checkId = this.checkId();
        if (!this.verifyRestored && this.pair()?.checkId === checkId) break;
        const revision = Math.max(Date.now(), this.lastRevision + 1, (this.pair()?.revision ?? 0) + 1);
        this.lastRevision = revision;
        const updated = await firstValueFrom(this.http.patch<Pair>(`${endpoint}/${pairId}`, { checkId, revision }).pipe(timeout(10_000)));
        if (!current()) break;
        if (!this.validPair(updated) || updated.id !== pairId) throw new Error("Invalid audit pairing");
        this.verifyRestored = false;
        this.store(key, updated);
        this.pair.set(updated);
        this.error.set("");
      }
    } catch (failure) {
      if (!current()) return;
      if (this.missing(failure)) {
        this.reset("Подключение закрыто. Чтобы продолжить, создайте новый QR.");
      } else if (failure instanceof HttpErrorResponse && failure.status >= 400 && failure.status < 500 && failure.status !== 429) {
        this.error.set("Не удалось открыть эту проверку на телефоне.");
      } else {
        this.error.set("Связь прервалась. Повторяем переключение проверки.");
        this.retry = setTimeout(() => { if (current()) void this.syncSelection(pairId); }, 2500);
      }
    } finally {
      this.syncingPairs.delete(pairId);
      if (current()) this.syncing.set(false);
    }
  }

  private currentScope(key: string) { return !this.destroy.destroyed && this.storageKey() === key; }
  private missing(error: unknown) {
    return error instanceof HttpErrorResponse && (error.status === 410 || error.error?.error === "AUDIT_CAPTURE_NOT_FOUND");
  }
  private validPair(pair: Pair | null): pair is Pair {
    return Boolean(pair?.id && (pair.checkId === null || typeof pair.checkId === "string")
      && Number.isSafeInteger(pair.revision) && pair.revision >= 0 && Date.parse(pair.expiresAt) > Date.now());
  }
  private restore(key: string): Pair | null {
    try {
      const pair = JSON.parse(sessionStorage.getItem(key) || "null") as Pair | null;
      if (this.validPair(pair)) return pair;
      sessionStorage.removeItem(key);
    } catch { /* Session storage can be unavailable. */ }
    return null;
  }
  private store(key: string, pair: Pair | null) {
    try {
      if (pair) sessionStorage.setItem(key, JSON.stringify(pair));
      else sessionStorage.removeItem(key);
    } catch { /* The current tab can still use its in-memory pairing. */ }
  }
  private reset(message = "") {
    clearTimeout(this.retry);
    this.verifyRestored = false;
    this.store(this.storageKey(), null);
    this.pair.set(null);
    this.link.set(null);
    this.showQr.set(false);
    this.syncing.set(false);
    this.error.set(message);
  }
}
