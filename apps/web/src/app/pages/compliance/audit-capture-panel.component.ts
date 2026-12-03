import { HttpClient, HttpErrorResponse } from "@angular/common/http";
import { Component, DestroyRef, effect, inject, input, output, signal, untracked } from "@angular/core";
import { catchError, exhaustMap, firstValueFrom, map, of, timeout, timer } from "rxjs";
import { AuditPhotoError, auditFileBase64, maxAuditPhotos, prepareAuditPhoto } from "./audit-photo-upload";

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
    @if (minPhotos() || items().length || error() || syncError()) {
    <section class="handoff" aria-label="Вложения к проверке">
      @if (error()) { <p role="alert" class="handoff-error">{{ error() }}</p> }
      @if (syncError()) { <p role="status">Связь прервалась. Повторяем проверку новых вложений.</p> }
      @if (minPhotos(); as minimum) {
        <label>Добавить фотографии
          <input type="file" accept="image/*" multiple [disabled]="working() || locked() || photoCount() >= maxPhotos" (change)="addPhotos($event)">
        </label>
        <p aria-live="polite">Фотографии: {{ photoCount() }} · минимум {{ minimum }} · максимум {{ maxPhotos }}</p>
        @if (uploading()) { <p role="status">Загружаем фотографии…</p> }
      }
      @if (items().length) {
        <p class="received" aria-live="polite">Приложено: {{ items().length }}</p>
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
    }
  `,
  styles: `
    .handoff{display:grid;gap:12px;margin:16px 0;padding:16px;background:var(--surface,#fff);border:1px solid var(--line,#dce2eb);border-radius:14px;color:var(--ink,#111827)}
    .handoff p{margin:0}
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
  readonly phoneLinked = input(false);
  readonly locked = input(false);
  readonly minPhotos = input(0);
  readonly itemsChanged = output<{ checkId: string; items: CaptureItem[] }>();
  readonly items = signal<CaptureItem[]>([]);
  readonly preview = signal<{ id: string; url: string } | null>(null);
  readonly working = signal(false);
  readonly uploading = signal(false);
  readonly error = signal("");
  readonly syncError = signal(false);
  readonly labels = labels;
  readonly maxPhotos = maxAuditPhotos;
  private revision = 0;
  private syncUntil = 0;

  constructor() {
    effect(onCleanup => {
      const checkId = this.checkId();
      untracked(() => {
        ++this.revision;
        this.syncUntil = 0;
        this.working.set(false);
        this.uploading.set(false);
        this.error.set("");
        this.syncError.set(false);
        this.setItems(checkId, []);
      });
      let firstPoll = true;
      const updates = timer(0, 2500).pipe(exhaustMap(() => {
        if (this.working()) return of(null);
        const receiving = this.phoneLinked() || this.syncUntil > Date.now();
        if (!firstPoll && (document.hidden || (!receiving && !this.syncError()))) return of(null);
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

  photoCount() { return this.items().filter(item => item.type === "PHOTO").length; }

  async addPhotos(event: Event) {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (!files.length || !this.minPhotos() || this.working() || this.locked()) return;
    if (this.photoCount() + files.length > this.maxPhotos) {
      this.error.set(`В один пункт можно добавить до ${this.maxPhotos} фотографий.`);
      return;
    }
    await this.perform(async (checkId, revision) => {
      this.uploading.set(true);
      try {
        for (const source of files) {
          const file = await prepareAuditPhoto(source);
          const contentBase64 = await auditFileBase64(file);
          if (!this.current(checkId, revision)) return;
          const state = await firstValueFrom(this.http.put<CaptureState>(`${this.endpoint(checkId)}/photo`, {
            type: "PHOTO", uploadId: crypto.randomUUID(), filename: file.name, mimeType: file.type, contentBase64,
          }).pipe(timeout(45_000)));
          if (!this.current(checkId, revision)) return;
          this.applyState(checkId, state);
        }
      } finally {
        if (this.current(checkId, revision)) this.uploading.set(false);
      }
    }, "Не удалось загрузить все фотографии. Уже загруженные снимки сохранены.");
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
        if (error instanceof AuditPhotoError) {
          this.error.set(error.message);
        } else if (error instanceof HttpErrorResponse && error.error?.error === "TOO_MANY_PHOTOS") {
          this.error.set(`В один пункт можно добавить до ${this.maxPhotos} фотографий.`);
        } else if (error instanceof HttpErrorResponse && error.error?.error === "CHECK_NOT_ACCEPTING_SUBMISSIONS") {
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
