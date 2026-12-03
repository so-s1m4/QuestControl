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
            <p role="status">{{ syncing() ? 'Открываем выбранную проверку на телефоне…' : 'Выбранная проверка синхронизируется с телефоном.' }}</p>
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
  readonly selectionChanged = output<string | null>();
  readonly pair = signal<Pair | null>(null);
  readonly link = signal<PairLink | null>(null);
  readonly showQr = signal(false);
  readonly working = signal(false);
  readonly syncing = signal(false);
  readonly error = signal("");
  readonly toggleQr = (value: boolean) => !value;
  private readonly storageKey = computed(() => `questcontrol.audit-phone.${this.userId()}.${this.locationId()}.${this.month()}`);
  private readonly syncingPairs = new Set<string>();
  private readonly readingPairs = new Set<string>();
  private desktopScope = "";
  private desktopCheckId: string | null = null;
  private desktopSelectionVersion = 0;
  private restoringPairId: string | null = null;
  private lastRevision = 0;
  private retry?: ReturnType<typeof setTimeout>;

  constructor() {
    effect(() => {
      const key = this.storageKey();
      untracked(() => {
        this.desktopSelectionVersion++;
        this.clearRetry();
        this.working.set(false);
        this.syncing.set(false);
        this.link.set(null);
        this.showQr.set(false);
        this.error.set("");
        const restored = this.restore(key);
        this.restoringPairId = restored?.id ?? null;
        this.pair.set(restored);
        if (restored) void this.pollSelection();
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
      const key = this.storageKey();
      const selected = this.checkId();
      untracked(() => {
        const changed = this.desktopScope === key && this.desktopCheckId !== selected;
        this.desktopScope = key;
        this.desktopCheckId = selected;
        if (!changed) return;
        this.desktopSelectionVersion++;
        this.restoringPairId = null;
        this.clearRetry();
        const pair = this.pair();
        if (pair && selected !== pair.checkId) void this.syncSelection(pair.id);
      });
    });
    const poll = setInterval(() => void this.pollSelection(), 2500);
    const onVisibilityChange = () => { if (!document.hidden) void this.pollSelection(); };
    document.addEventListener("visibilitychange", onVisibilityChange);
    this.destroy.onDestroy(() => {
      this.clearRetry();
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    });
  }

  async connect() {
    if (this.working()) return;
    const key = this.storageKey();
    this.working.set(true);
    this.error.set("");
    let connectedId: string | undefined;
    try {
      const { token, ...pair } = await firstValueFrom(this.http.post<Pair & { token: string }>(endpoint, {
        locationId: this.locationId(), month: this.month(), checkId: this.checkId(),
      }).pipe(timeout(15_000)));
      if (!this.validPair(pair) || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error("Invalid audit pairing");
      if (!this.currentScope(key)) return;
      this.restoringPairId = null;
      this.store(key, pair);
      this.pair.set(pair);
      connectedId = pair.id;
      const url = new URL("/compliance/capture", location.origin);
      url.hash = token;
      const image = await QRCode.toDataURL(url.href, { width: 304 });
      if (!this.currentScope(key) || this.pair()?.id !== pair.id) return;
      this.link.set({ url: url.href, image });
      this.showQr.set(true);
    } catch {
      if (this.currentScope(key)) this.error.set("Не удалось подключить телефон. Попробуйте ещё раз.");
    } finally {
      if (this.currentScope(key)) {
        this.working.set(false);
        if (connectedId && this.pair()?.id === connectedId && this.pair()?.checkId !== this.checkId()) {
          void this.syncSelection(connectedId);
        }
      }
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

  private async pollSelection() {
    const pair = this.pair();
    if (!pair || document.hidden || this.working() || this.retry !== undefined
      || this.syncingPairs.has(pair.id) || this.readingPairs.has(pair.id)) return;
    const key = this.storageKey();
    const selected = this.checkId();
    const selectionVersion = this.desktopSelectionVersion;
    const current = () => this.currentScope(key) && this.pair()?.id === pair.id && !document.hidden && !this.working()
      && !this.syncingPairs.has(pair.id) && this.retry === undefined
      && this.checkId() === selected && this.desktopSelectionVersion === selectionVersion;
    this.readingPairs.add(pair.id);
    try {
      const updated = await firstValueFrom(this.http.get<Pair>(`${endpoint}/${pair.id}`).pipe(timeout(10_000)));
      if (!current() || !this.validPair(updated) || updated.id !== pair.id) return;
      const revision = this.pair()?.revision ?? 0;
      if (updated.revision < revision || (updated.revision === revision && this.restoringPairId !== pair.id)) return;
      this.restoringPairId = null;
      this.store(key, updated);
      this.pair.set(updated);
      if (updated.checkId !== this.checkId()) this.selectionChanged.emit(updated.checkId);
    } catch (failure) {
      if (current() && this.missing(failure)) this.reset("Подключение закрыто. Чтобы продолжить, создайте новый QR.");
    } finally {
      this.readingPairs.delete(pair.id);
    }
  }

  private async syncSelection(pairId: string) {
    if (this.working() || this.syncingPairs.has(pairId)) return;
    const key = this.storageKey();
    const current = () => this.currentScope(key) && this.pair()?.id === pairId;
    this.clearRetry();
    this.syncingPairs.add(pairId);
    this.syncing.set(true);
    try {
      // Finish requests in order so a slower response cannot move the phone back to an earlier check.
      while (current()) {
        const checkId = this.checkId();
        if (this.pair()?.checkId === checkId) break;
        const revision = Math.max(Date.now(), this.lastRevision + 1, (this.pair()?.revision ?? 0) + 1);
        this.lastRevision = revision;
        const updated = await firstValueFrom(this.http.patch<Pair>(`${endpoint}/${pairId}`, { checkId, revision }).pipe(timeout(10_000)));
        if (!current()) break;
        if (!this.validPair(updated) || updated.id !== pairId) throw new Error("Invalid audit pairing");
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
        this.retry = setTimeout(() => {
          this.retry = undefined;
          if (current()) void this.syncSelection(pairId);
        }, 2500);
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
  private clearRetry() {
    clearTimeout(this.retry);
    this.retry = undefined;
  }
  private reset(message = "") {
    this.clearRetry();
    this.restoringPairId = null;
    this.store(this.storageKey(), null);
    this.pair.set(null);
    this.link.set(null);
    this.showQr.set(false);
    this.syncing.set(false);
    this.error.set(message);
  }
}
