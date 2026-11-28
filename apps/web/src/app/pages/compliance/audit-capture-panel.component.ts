import { HttpClient, HttpErrorResponse } from "@angular/common/http";
import { Component, DestroyRef, effect, inject, input, output, signal, untracked } from "@angular/core";
import QRCode from "qrcode";
import { catchError, exhaustMap, firstValueFrom, map, of, timeout, timer } from "rxjs";

export type CaptureItem = {
  id: string;
  type: "PHOTO" | "QR" | "FILE";
  filename: string | null;
  mimeType: string | null;
  value: string | null;
  updatedAt: string;
};

type CaptureState = { items: CaptureItem[]; expiresAt: string | null };
const labels: Record<CaptureItem["type"], string> = { PHOTO: "Фото", QR: "QR-код", FILE: "Файл" };

@Component({
  selector: "app-audit-capture-panel",
  template: `
    <section class="handoff" aria-labelledby="handoff-heading">
      <div class="heading">
        <div>
          <h3 id="handoff-heading">Доказательства с телефона</h3>
          <p>Снимите фото или отсканируйте метку на телефоне. Отправьте проверку с компьютера.</p>
        </div>
        <button type="button" class="secondary" [disabled]="working() || locked()" (click)="connect()">
          {{ link() ? 'Обновить QR' : 'Подключить телефон' }}
        </button>
      </div>
      @if (link(); as current) {
        <div class="qr">
          <img [src]="current.image" width="152" height="152" alt="QR-код для отправки доказательств с телефона">
          <div>
            <p>Наведите камеру телефона на QR-код.</p>
            <p>Ссылка действует 30 минут. Полученные материалы сохраняются при обновлении QR.</p>
            <a [href]="current.url" target="_blank" rel="noopener noreferrer">Открыть ссылку</a>
          </div>
        </div>
      } @else if (expired()) {
        <p role="status">Срок ссылки истёк. Подключите телефон снова, чтобы продолжить.</p>
      }
      @if (error()) { <p role="alert" class="handoff-error">{{ error() }}</p> }
      @if (syncError()) { <p role="status">Связь прервалась. Повторяем проверку новых вложений.</p> }
      @if (items().length) {
        <p class="received" aria-live="polite">Получено с телефона: {{ items().length }}</p>
        <ul class="evidence-list">
          @for (item of items(); track item.id) {
            <li>
              <span><strong>{{ labels[item.type] }}</strong> @if (item.filename) { · {{ item.filename }} }</span>
              <div class="actions">
                @if (item.type !== 'QR') {
                  <button type="button" class="secondary" [disabled]="working() || locked()" (click)="openFile(item)">
                    {{ item.type === 'PHOTO' ? (preview()?.id === item.id ? 'Скрыть фото' : 'Посмотреть фото') : 'Скачать файл' }}
                  </button>
                }
                <button type="button" class="secondary" [disabled]="working() || locked()" (click)="remove(item)">Убрать</button>
              </div>
              @if (preview(); as shown) {
                @if (shown.id === item.id) { <img class="preview" [src]="shown.url" alt="Фото доказательства с телефона"> }
              }
            </li>
          }
        </ul>
      }
    </section>
  `,
  styles: `
    .handoff{display:grid;gap:12px;margin:16px 0;padding:16px;background:var(--surface,#fff);border:1px solid var(--line,#dce2eb);border-radius:14px;color:var(--ink,#111827)}
    .heading,.qr{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px}
    .heading h3,.handoff p{margin:0}.heading p,.qr p{margin-top:4px;color:var(--muted,#526074)}
    .qr{justify-content:flex-start}.qr img{width:152px;height:152px;border-radius:10px;background:#fff}
    a{display:inline-block;margin-top:6px;color:inherit;text-underline-offset:3px}
    button.secondary{background:var(--surface,#fff);border:1px solid var(--line,#dce2eb);color:var(--ink,#111827);box-shadow:none}
    .received{font-weight:700}.handoff-error{color:#af262f}.evidence-list{display:grid;gap:8px;list-style:none;padding:0;margin:0}
    li{display:grid;gap:8px;padding:10px;border:1px solid var(--line,#dce2eb);border-radius:10px;overflow-wrap:anywhere}
    .actions{display:flex;gap:8px;flex-wrap:wrap}.preview{max-width:100%;max-height:360px;object-fit:contain;border-radius:8px}
    :host-context(.dark-theme) .handoff-error{color:#ffc0c4}
  `,
})
export class AuditCapturePanelComponent {
  private readonly http = inject(HttpClient);
  private readonly destroyRef = inject(DestroyRef);
  readonly checkId = input.required<string>();
  readonly locked = input(false);
  readonly itemsChanged = output<{ checkId: string; items: CaptureItem[] }>();
  readonly items = signal<CaptureItem[]>([]);
  readonly link = signal<{ url: string; image: string; expiresAt: number } | null>(null);
  readonly preview = signal<{ id: string; url: string } | null>(null);
  readonly expired = signal(false);
  readonly working = signal(false);
  readonly error = signal("");
  readonly syncError = signal(false);
  readonly labels = labels;
  private revision = 0;
  private syncUntil = 0;

  constructor() {
    effect(onCleanup => {
      const checkId = this.checkId();
      untracked(() => {
        ++this.revision;
        this.syncUntil = 0;
        this.link.set(null);
        this.expired.set(false);
        this.working.set(false);
        this.error.set("");
        this.syncError.set(false);
        this.setItems(checkId, []);
      });
      let firstPoll = true;
      const updates = timer(0, 2500).pipe(exhaustMap(() => {
        const currentLink = this.link();
        const now = Date.now();
        if (currentLink && currentLink.expiresAt <= now) {
          this.link.set(null);
          this.expired.set(true);
        }
        if (this.working()) return of(null);
        if (!firstPoll && (document.hidden || (this.syncUntil <= now && !this.syncError()))) return of(null);
        firstPoll = false;
        const revision = this.revision;
        return this.http.get<CaptureState>(this.endpoint(checkId)).pipe(
          timeout(8000),
          map(state => ({ revision, state: Array.isArray(state?.items) ? state : null })),
          catchError(() => of({ revision, state: null })),
        );
      })).subscribe(update => {
        if (!update || !this.current(checkId, update.revision)) return;
        this.syncError.set(!update.state);
        if (update.state) this.applyState(checkId, update.state);
      });
      onCleanup(() => updates.unsubscribe());
    });
    this.destroyRef.onDestroy(() => this.closePreview());
  }

  async connect() {
    await this.perform(async (checkId, revision) => {
      const state = await firstValueFrom(this.http.post<CaptureState & { token: string }>(this.endpoint(checkId), {}));
      const expiresAt = Date.parse(state?.expiresAt || "");
      if (!Array.isArray(state?.items) || !/^[A-Za-z0-9_-]{43}$/.test(state.token) || !Number.isFinite(expiresAt)) {
        throw new Error("Invalid capture link");
      }
      const url = new URL("/compliance/capture", location.origin);
      url.hash = state.token;
      const image = await QRCode.toDataURL(url.href, { width: 304, margin: 2 });
      if (!this.current(checkId, revision)) return;
      this.link.set({ url: url.href, image, expiresAt });
      this.expired.set(false);
      this.applyState(checkId, state);
    }, "Не удалось подключить телефон. Попробуйте ещё раз.");
  }

  async remove(item: CaptureItem) {
    await this.perform(async (checkId, revision) => {
      const state = await firstValueFrom(this.http.delete<CaptureState>(`${this.endpoint(checkId)}/${item.type}`, {
        params: { expectedId: item.id },
      }));
      if (this.current(checkId, revision)) this.applyState(checkId, state);
    }, "Не удалось убрать доказательство. Попробуйте ещё раз.");
  }

  async openFile(item: CaptureItem) {
    if (this.preview()?.id === item.id) { this.closePreview(); return; }
    await this.perform(async (checkId, revision) => {
      const blob = await firstValueFrom(this.http.get(`${this.endpoint(checkId)}/${item.type}/file`, {
        responseType: "blob", params: { expectedId: item.id },
      }));
      if (!this.current(checkId, revision)) return;
      const url = URL.createObjectURL(blob);
      if (item.type === "PHOTO") {
        this.closePreview();
        this.preview.set({ id: item.id, url });
      } else {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = item.filename || "evidence";
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    }, "Не удалось открыть вложение. Попробуйте ещё раз.");
  }

  private endpoint(checkId: string) { return `/api/compliance/checks/${checkId}/capture`; }

  private current(checkId: string, revision: number) {
    return !this.destroyRef.destroyed && this.checkId() === checkId && this.revision === revision;
  }

  private applyState(checkId: string, state: CaptureState) {
    if (!Array.isArray(state?.items)) throw new Error("Invalid capture state");
    this.syncUntil = (state.expiresAt && Date.parse(state.expiresAt)) || 0;
    this.setItems(checkId, state.items);
  }

  private setItems(checkId: string, items: CaptureItem[]) {
    const previous = this.items();
    if (items.length === previous.length && items.every((item, index) => previous[index].id === item.id)) return;
    if (!items.some(item => item.id === this.preview()?.id)) this.closePreview();
    this.items.set(items);
    this.itemsChanged.emit({ checkId, items });
  }

  private closePreview() {
    const current = this.preview();
    if (current) URL.revokeObjectURL(current.url);
    this.preview.set(null);
  }

  private async perform(action: (checkId: string, revision: number) => Promise<void>, failure: string) {
    if (this.working() || this.locked()) return;
    const checkId = this.checkId();
    const revision = ++this.revision;
    this.working.set(true);
    this.error.set("");
    try {
      await action(checkId, revision);
    } catch (error) {
      if (this.current(checkId, revision)) {
        if (error instanceof HttpErrorResponse && error.error?.error === "CHECK_NOT_ACCEPTING_SUBMISSIONS") {
          this.error.set("Эта проверка уже закрыта для отправки доказательств.");
        } else if (error instanceof HttpErrorResponse && error.status === 409) {
          this.syncError.set(true);
          this.error.set("Доказательство изменилось. Список обновится автоматически.");
        } else {
          this.error.set(failure);
        }
      }
    } finally {
      if (this.current(checkId, revision)) this.working.set(false);
    }
  }
}
