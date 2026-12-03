import { HttpClient, HttpErrorResponse } from "@angular/common/http";
import { Component, OnChanges, OnDestroy, OnInit, SimpleChanges, computed, inject, input, output, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { firstValueFrom } from "rxjs";
import { QrScannerComponent, decodeImageQr } from "../../shared/qr-scanner.component";
import { buildElectronicsLabelsPdf, downloadElectronicsPdf } from "./electronics-labels-pdf";

type Location = { id: string; name: string };
type Zone = { id: string; name: string };
type Category = { id: string; name: string };
type Verdict = "ACCEPTED" | "REWORK" | "NONCOMPLIANT";
type Asset = {
  id: string; item_name: string; expected_storage: string; qr_code?: string;
  zone_id: string | null; zone_name: string | null;
  category_id: string | null; category_name: string | null;
  label_scanned_at: string | null; check_id: string | null; verdict: Verdict | null; explanation: string | null;
};
type Count = {
  id: string; period: string; due_at: string; timezone: string; completed_at: string | null;
  assignee_name?: string; item_count?: number; checked_count?: number;
};
type EntryStatus = "UNACCOUNTED" | "FOUND" | "MOVED" | "MISSING";
type Entry = {
  asset_id: string; item_name: string; expected_storage: string; actual_storage: string | null;
  expected_zone_id: string | null; expected_zone_name: string | null;
  status: EntryStatus; method: "QR" | "MANUAL" | null; note: string | null; checked_by_name: string | null;
};
type Schedule = { assignee_id: string | null; start_day: number; due_day: number; reminder_hour: number; enabled: boolean };
type Inventory = {
  assets: Asset[]; categories: Category[]; counts: Count[]; schedule: Schedule | null;
  assignees: { id: string; display_name: string }[];
  canManageSchedule: boolean; canManageAssets: boolean;
};
type Check = { id: string; submitted_at: string; verdict: Verdict | null; explanation: string | null };
type CountDetail = { count: Count; entries: Entry[] };
type CountScanSession = { countId: string; queue: Set<string>; saved: Set<string> };
type CountScanFeedback = { code: string; message: string; failed: boolean };

const api = "/api/inventory/electronics";
const dayLimit = 31;
const maxPhotoSize = 5 * 1024 * 1024;
const allowedPhotos = ["image/jpeg", "image/png", "image/webp"];
const noZone = "unassigned";
const noCategory = "uncategorized";
const equipmentCode = /^qc-inventory:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function groupByZoneAndStorage<T extends { expected_storage: string }>(items: T[], zoneFor: (item: T) => Zone | null) {
  const zones = new Map<string, { name: string; places: Map<string, T[]> }>();
  for (const item of items) {
    const zone = zoneFor(item);
    const key = zone?.id || noZone;
    let group = zones.get(key);
    if (!group) {
      group = { name: zone?.name || "Без зоны", places: new Map() };
      zones.set(key, group);
    }
    const list = group.places.get(item.expected_storage) || [];
    list.push(item);
    group.places.set(item.expected_storage, list);
  }
  return Array.from(zones, ([id, zone]) => ({
    id, name: zone.name, places: Array.from(zone.places, ([name, items]) => ({ name, items })),
  }));
}

function toBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function normalizePhoto(file: File): Promise<Blob> {
  if (allowedPhotos.includes(file.type) && file.size <= maxPhotoSize) return file;
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1900 / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Image canvas unavailable");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const output = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!output || output.size > maxPhotoSize) throw new Error("Image upload too large");
    return output;
  } finally {
    image.close();
  }
}

@Component({
  selector: "app-electronics-inventory",
  standalone: true,
  imports: [FormsModule, QrScannerComponent],
  templateUrl: "./electronics-inventory.component.html",
  styleUrl: "./electronics-inventory.component.css",
})
export class ElectronicsInventoryComponent implements OnChanges, OnInit, OnDestroy {
  readonly locations = input.required<Location[]>();
  readonly requestedLocationId = input("");
  readonly requestedZoneId = input("");
  readonly locationSelected = output<string>();
  private readonly http = inject(HttpClient);
  readonly locationId = signal("");
  readonly zoneId = signal("");
  readonly zones = signal<Zone[]>([]);
  readonly zonesError = signal("");
  readonly inventory = signal<Inventory | null>(null);
  readonly categories = computed(() => this.inventory()?.categories ?? []);
  readonly categoryFilter = signal("");
  readonly categoryEditorOpen = signal(false);
  readonly assetId = signal("");
  readonly asset = computed(() => this.inventory()?.assets.find(entry => entry.id === this.assetId()));
  readonly registrationOpen = signal(false);
  readonly registrationCamera = signal(false);
  readonly lastRegistrationCode = signal("");
  private readonly registrationAssetId = signal("");
  readonly registrationAsset = computed(() => this.inventory()?.assets.find(asset => asset.id === this.registrationAssetId()));
  readonly detail = signal<CountDetail | null>(null);
  private readonly countScanSession = signal<CountScanSession | null>(null);
  readonly countScanOpen = computed(() => this.countScanSession() !== null);
  readonly countScanWaiting = signal(0);
  readonly countScanFeedback = signal<CountScanFeedback[]>([]);
  readonly groups = computed(() => groupByZoneAndStorage(
    (this.detail()?.entries || []).filter(entry => this.inSelectedZone(entry.expected_zone_id)),
    entry => entry.expected_zone_id ? { id: entry.expected_zone_id, name: entry.expected_zone_name || "Зона" } : null,
  ));
  readonly assetGroups = computed(() => groupByZoneAndStorage(
    (this.inventory()?.assets || []).filter(asset => this.inSelectedZone(asset.zone_id) && this.inSelectedCategory(asset.category_id)),
    asset => asset.zone_id ? { id: asset.zone_id, name: asset.zone_name || "Зона" } : null,
  ));
  readonly progress = computed(() => this.detail()?.entries.filter(entry => entry.status !== "UNACCOUNTED").length || 0);
  readonly counts = computed(() => this.inventory()?.counts.filter(count => !count.completed_at) || []);
  readonly history = computed(() => this.inventory()?.counts.filter(count => count.completed_at) || []);
  readonly selectedChecks = signal<Check[] | null>(null);
  readonly evidenceUrl = signal("");
  readonly pending = signal(false);
  readonly loading = signal(false);
  readonly notice = signal("");
  readonly error = signal("");
  readonly dayLimit = dayLimit;
  readonly noZone = noZone;
  readonly noCategory = noCategory;
  categoryName = "";
  assetName = "";
  expectedStorage = "";
  assetZoneId = "";
  assetCategoryId = "";
  editedName = "";
  editedStorage = "";
  editedZoneId = "";
  editedCategoryId = "";
  assigneeId = "";
  startDay = 1;
  dueDay = 7;
  reminderHour = 9;
  enabled = true;
  editEntry: Entry | null = null;
  editStatus: Exclude<EntryStatus, "UNACCOUNTED"> = "FOUND";
  actualStorage = "";
  reason = "";
  private timer: ReturnType<typeof setInterval> | null = null;
  private active = true;

  ngOnChanges(changes: SimpleChanges) {
    const available = this.locations();
    if (!available.length) return;
    const requestedLocation = this.requestedLocationId();
    const scopeChanged = changes["requestedLocationId"] || changes["requestedZoneId"];
    if (!scopeChanged && this.locationId()) return;
    const location = requestedLocation;
    if (location && !available.some(item => item.id === location)) {
      void this.changeLocation("");
      this.error.set("Эта локация вам недоступна.");
      return;
    }
    if (location !== this.locationId() || scopeChanged) {
      void this.changeLocation(location, this.requestedZoneId());
    }
  }

  ngOnInit() {
    this.timer = setInterval(() => {
      if (this.locationId() && (this.inventory()?.assets.some(asset => asset.check_id && !asset.verdict) || this.counts().length === 0)) {
        void this.load(this.locationId());
      }
    }, 15_000);
  }

  ngOnDestroy() {
    this.active = false;
    if (this.timer !== null) clearInterval(this.timer);
    this.revokeEvidence();
  }

  private async request(action: () => Promise<void>, fallback: string) {
    if (this.pending()) return;
    this.pending.set(true);
    this.error.set("");
    this.notice.set("");
    try {
      await action();
    } catch (error) {
      const errors: Record<string, string> = {
        FORBIDDEN: "Для этого действия нужны права техника или администратора.",
        LOCATION_FORBIDDEN: "Эта локация вам недоступна.",
        LOCATION_NOT_FOUND: "Локация больше недоступна. Выберите другую.",
        ZONE_NOT_IN_LOCATION: "Эта зона больше не относится к выбранной локации.",
        CATEGORY_ALREADY_EXISTS: "Такая категория уже есть в этой локации.",
        CATEGORY_NOT_IN_LOCATION: "Эта категория недоступна в выбранной локации.",
        LABEL_MISMATCH: "Этот QR принадлежит другой этикетке. Отсканируйте код выбранного предмета.",
        LABEL_CHANGED: "Этикетка изменилась. Откройте предмет заново.",
        LABEL_SCAN_REQUIRED: "Сначала отсканируйте приклеенную этикетку.",
        PHOTO_LABEL_MISMATCH: "На фото читается QR другого предмета.",
        INVALID_PHOTO: "Загрузите корректное фото в формате JPEG, PNG или WebP до 5 МБ.",
        PHOTO_ALREADY_PENDING: "Фото уже проверяется. Дождитесь результата.",
        INVALID_ASSIGNEE: "У выбранного сотрудника нет доступа к этой локации.",
        INVALID_INVENTORY_QR: "Это не QR оборудования QuestControl.",
        QR_NOT_IN_COUNT: "Такого предмета нет в этой инвентаризации. Проверьте этикетку.",
        UNACCOUNTED_ITEMS: "Разберите все оставшиеся позиции перед завершением.",
        MANUAL_REASON_REQUIRED: "Укажите причину ручной отметки.",
        ACTUAL_STORAGE_REQUIRED: "Укажите фактическое место хранения.",
        COUNT_ALREADY_CLOSED: "Инвентаризация уже завершена.",
      };
      const code = error instanceof HttpErrorResponse ? error.error?.error : undefined;
      this.error.set(errors[code] || fallback);
    } finally {
      this.pending.set(false);
    }
  }

  async changeLocation(id: string, zoneId = "") {
    if (id !== this.locationId()) this.categoryFilter.set("");
    this.registrationOpen.set(false);
    this.registrationAssetId.set("");
    this.countScanSession.set(null);
    this.countScanWaiting.set(0);
    this.locationId.set(id);
    this.zones.set([]);
    this.zonesError.set("");
    this.changeZone(zoneId);
    this.inventory.set(null);
    this.categoryEditorOpen.set(false);
    this.categoryName = "";
    this.assetName = "";
    this.expectedStorage = "";
    this.assetCategoryId = "";
    this.assigneeId = "";
    this.startDay = 1;
    this.dueDay = 7;
    this.reminderHour = 9;
    this.enabled = true;
    this.selectAsset("");
    this.detail.set(null);
    this.error.set("");
    this.notice.set("");
    if (id) await this.load(id, true);
  }

  changeZone(id: string) {
    this.zoneId.set(id);
    this.assetZoneId = id === noZone ? "" : id;
    this.editEntry = null;
    const selected = this.asset();
    if (selected && !this.inSelectedZone(selected.zone_id)) this.selectAsset("");
  }

  private inSelectedZone(zoneId: string | null) {
    const filter = this.zoneId();
    return !filter || filter === (zoneId || noZone);
  }

  changeCategoryFilter(id: string) {
    this.categoryFilter.set(id);
    const selected = this.asset();
    if (selected && !this.inSelectedCategory(selected.category_id)) this.selectAsset("");
  }

  private inSelectedCategory(categoryId: string | null) {
    const filter = this.categoryFilter();
    return !filter || filter === (categoryId ?? noCategory);
  }

  private revealAssetInFilters(zoneId: string | null, categoryId: string | null) {
    if (!this.inSelectedZone(zoneId)) this.changeZone(zoneId || noZone);
    if (!this.inSelectedCategory(categoryId)) this.changeCategoryFilter(categoryId ?? noCategory);
  }

  private async load(location: string, withSettings = false) {
    if (withSettings) this.loading.set(true);
    try {
      const [result, zoneList] = await Promise.all([
        firstValueFrom(this.http.get<Inventory>(api, { params: { locationId: location } })),
        withSettings ? firstValueFrom(this.http.get<{ zones: Zone[] }>(`/api/locations/${encodeURIComponent(location)}/zones`))
          .then(response => response.zones).catch(() => null) : this.zones(),
      ]);
      if (location !== this.locationId() || !this.active) return;
      this.inventory.set(result);
      if (withSettings) {
        this.loadSchedule(result.schedule);
        this.zones.set(zoneList || []);
        this.zonesError.set(zoneList ? "" : "Не удалось загрузить список зон.");
        const filter = this.zoneId();
        if (zoneList && filter && filter !== noZone && !zoneList.some(zone => zone.id === filter)) {
          this.changeZone("");
          this.notice.set("Выбранная зона недоступна. Показана вся локация.");
        }
      }
    } catch {
      if (location === this.locationId() && withSettings) this.error.set("Не удалось загрузить оборудование.");
    } finally {
      if (location === this.locationId() && withSettings) this.loading.set(false);
    }
  }

  refresh() {
    const location = this.locationId();
    if (location) void Promise.all([this.load(location, true), this.refreshOpenCount(location)]);
  }

  private loadSchedule(schedule: Schedule | null) {
    if (!schedule) return;
    this.assigneeId = schedule.assignee_id || "";
    this.startDay = schedule.start_day;
    this.dueDay = schedule.due_day;
    this.reminderHour = schedule.reminder_hour;
    this.enabled = schedule.enabled;
  }

  createCategory() {
    const location = this.locationId();
    const name = this.categoryName.trim();
    if (!location || !name) return;
    void this.request(async () => {
      const category = await firstValueFrom(this.http.post<Category>(`${api}/categories`, { locationId: location, name }));
      if (!this.active || this.locationId() !== location) return;
      this.inventory.update(data => data && {
        ...data,
        categories: [...(data.categories ?? []).filter(item => item.id !== category.id), category]
          .sort((a, b) => a.name.localeCompare(b.name, "ru")),
      });
      this.assetCategoryId = category.id;
      this.categoryName = "";
      this.categoryEditorOpen.set(false);
      this.notice.set("Категория добавлена.");
    }, "Не удалось добавить категорию.");
  }

  createAsset() {
    const location = this.locationId();
    const name = this.assetName.trim();
    const expectedStorage = this.expectedStorage.trim();
    if (!location || !name || !expectedStorage) return;
    const zoneId = this.zonesError() ? null : this.assetZoneId || null;
    const categoryId = this.assetCategoryId || null;
    void this.request(async () => {
      const asset = await firstValueFrom(this.http.post<{ id: string }>(`${api}/assets`, {
        locationId: location, name, expectedStorage, zoneId, ...(categoryId ? { categoryId } : {}),
      }));
      await Promise.all([this.load(location), this.refreshOpenCount(location)]);
      if (!this.active || this.locationId() !== location) return;
      this.revealAssetInFilters(zoneId, categoryId);
      this.assetName = "";
      this.expectedStorage = "";
      this.selectAsset(asset.id);
      this.notice.set(this.asset() ? "Этикетка готова к печати." : "Предмет сохранён. Обновите список оборудования, чтобы открыть этикетку.");
    }, "Не удалось зарегистрировать предмет.");
  }

  selectAsset(id: string) {
    this.assetId.set(id);
    this.editedName = this.asset()?.item_name || "";
    this.editedStorage = this.asset()?.expected_storage || "";
    this.editedZoneId = this.asset()?.zone_id || "";
    this.editedCategoryId = this.asset()?.category_id || "";
    this.selectedChecks.set(null);
    this.revokeEvidence();
  }

  saveAssetDetails(asset: Asset) {
    const location = this.locationId();
    const name = this.editedName.trim();
    const expectedStorage = this.editedStorage.trim();
    if (!name || !expectedStorage) return;
    void this.request(async () => {
      const zoneId = this.editedZoneId || null;
      const categoryId = this.editedCategoryId || null;
      await firstValueFrom(this.http.patch(`${api}/assets/${asset.id}`, {
        name, expectedStorage, zoneId, ...(categoryId !== (asset.category_id ?? null) ? { categoryId } : {}),
      }));
      await this.load(location);
      if (!this.active || this.locationId() !== location) return;
      this.revealAssetInFilters(zoneId, categoryId);
      this.notice.set("Данные техники обновлены.");
    }, "Не удалось сохранить данные техники.");
  }

  printLabel(asset: Asset) {
    if (!asset.qr_code) return;
    const code = asset.qr_code;
    void this.request(async () => {
      await downloadElectronicsPdf({
        pageSize: { width: 200, height: 136 },
        pageMargins: [10, 10, 10, 10],
        content: [
          { qr: code, fit: 78, alignment: "center" },
          { text: asset.item_name.slice(0, 55), alignment: "center", fontSize: 10, bold: true, margin: [0, 4, 0, 0] },
          { text: "QuestControl · " + asset.id.slice(0, 8), alignment: "center", fontSize: 8 },
        ],
      }, `questcontrol-label-${asset.id.slice(0, 8)}.pdf`);
    }, "Не удалось создать этикетку.");
  }

  printAllLabels() {
    const location = this.locations().find(item => item.id === this.locationId());
    if (!location || !this.inventory()?.canManageAssets) return;
    void this.request(async () => {
      const inventory = await firstValueFrom(this.http.get<Inventory>(api, { params: { locationId: location.id } }));
      if (!this.active || this.locationId() !== location.id) return;
      const labels = inventory.assets.flatMap(asset => asset.qr_code ? [{
        id: asset.id, item_name: asset.item_name, qr_code: asset.qr_code,
      }] : []);
      if (!labels.length) {
        this.error.set("В этой локации нет активных QR-этикеток.");
        return;
      }
      const filename = location.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
      await downloadElectronicsPdf(buildElectronicsLabelsPdf(labels, location.name), `questcontrol-qr-${filename || location.id.slice(0, 8)}.pdf`);
    }, "Не удалось скачать QR-этикетки.");
  }

  reissue(asset: Asset) {
    if (!confirm("Выпустить новый QR-код? Старая этикетка перестанет работать.")) return;
    void this.request(async () => {
      await firstValueFrom(this.http.post(`${api}/assets/${asset.id}/reissue`, {}));
      await this.load(this.locationId());
      this.notice.set("Новая этикетка готова. Распечатайте и отсканируйте её.");
    }, "Не удалось выпустить новую этикетку.");
  }

  retire(asset: Asset) {
    if (!confirm("Снять предмет с учёта? Уже записанные результаты останутся в истории.")) return;
    const location = this.locationId();
    void this.request(async () => {
      await firstValueFrom(this.http.delete(`${api}/assets/${asset.id}`));
      if (!this.active || this.locationId() !== location) return;
      this.selectAsset("");
      await Promise.all([this.load(location), this.refreshOpenCount(location)]);
      this.notice.set("Предмет снят с учёта.");
    }, "Не удалось снять предмет с учёта.");
  }

  scanLabel(asset: Asset, code: string) {
    void this.request(async () => {
      await firstValueFrom(this.http.post(`${api}/assets/${asset.id}/scan`, { code }));
      await this.load(this.locationId());
      this.notice.set("Этикетка подтверждена. Сфотографируйте предмет с этикеткой.");
    }, "Не удалось подтвердить этикетку.");
  }

  toggleRegistration() {
    this.registrationOpen.update(open => !open);
    this.registrationAssetId.set("");
    this.registrationCamera.set(this.registrationOpen());
    this.lastRegistrationCode.set("");
    this.error.set("");
    this.notice.set("");
  }

  scanForRegistration(value: string, cameraActive: boolean) {
    const location = this.locationId();
    if (!location || !this.registrationOpen() || this.registrationAssetId() || this.pending()) return;
    const code = value.trim().toLowerCase();
    void this.request(async () => {
      if (!equipmentCode.test(code)) {
        this.error.set("Это не QR оборудования QuestControl.");
        return;
      }

      let asset = this.inventory()?.assets.find(item => item.qr_code === code);
      if (!asset) {
        await this.load(location);
        if (!this.active || !this.registrationOpen() || this.locationId() !== location) return;
        asset = this.inventory()?.assets.find(item => item.qr_code === code);
      }
      if (!asset) {
        this.error.set("Этикетка не найдена в выбранной локации.");
        return;
      }

      await firstValueFrom(this.http.post(`${api}/assets/${asset.id}/scan`, { code }));
      if (!this.active || !this.registrationOpen() || this.locationId() !== location) return;
      this.lastRegistrationCode.set(code);
      this.registrationCamera.set(cameraActive);
      this.registrationAssetId.set(asset.id);
    }, "Не удалось подтвердить этикетку.");
  }

  nextRegistrationAsset() {
    this.registrationAssetId.set("");
    this.error.set("");
  }

  uploadPhoto(asset: Asset, event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    const location = this.locationId();
    const registering = this.registrationAssetId() === asset.id;
    void this.request(async () => {
      const photo = await normalizePhoto(file);
      const photoCode = await decodeImageQr(photo).catch(() => null);
      await firstValueFrom(this.http.post(`${api}/assets/${asset.id}/photo`, {
        mimeType: photo.type, base64: await toBase64(photo), ...(photoCode ? { photoCode } : {}),
      }));
      await this.load(location);
      if (!this.active || this.locationId() !== location) return;
      if (registering && this.registrationAssetId() === asset.id) {
        this.nextRegistrationAsset();
        this.notice.set(`${asset.item_name} · Фото отправлено на проверку.`);
      } else if (!registering) {
        this.notice.set("Фото отправлено на проверку. Статус обновится автоматически.");
      }
    }, "Не удалось отправить фото. Попробуйте выбрать JPEG, PNG или WebP.");
  }

  loadChecks(asset: Asset) {
    if (this.selectedChecks()) {
      this.selectedChecks.set(null);
      this.revokeEvidence();
      return;
    }
    void this.request(async () => {
      const checks = await firstValueFrom(this.http.get<Check[]>(`${api}/assets/${asset.id}/checks`));
      if (this.assetId() === asset.id) this.selectedChecks.set(checks);
    }, "Не удалось загрузить историю фото.");
  }

  viewEvidence(asset: Asset, check: Check) {
    void this.request(async () => {
      const blob = await firstValueFrom(this.http.get(`${api}/assets/${asset.id}/checks/${check.id}/photo`, { responseType: "blob" }));
      if (this.assetId() !== asset.id || !this.active) return;
      this.revokeEvidence();
      this.evidenceUrl.set(URL.createObjectURL(blob));
    }, "Не удалось открыть фото.");
  }

  private revokeEvidence() {
    const image = this.evidenceUrl();
    if (image) URL.revokeObjectURL(image);
    this.evidenceUrl.set("");
  }

  saveSchedule() {
    const location = this.locationId();
    if (!location || !this.assigneeId || this.dueDay < this.startDay) return;
    void this.request(async () => {
      await firstValueFrom(this.http.put(`${api}/schedule/${location}`, {
        assigneeId: this.assigneeId, startDay: this.startDay, dueDay: this.dueDay,
        reminderHour: this.reminderHour, enabled: this.enabled,
      }));
      await this.load(location, true);
      this.notice.set("Расписание сохранено.");
    }, "Не удалось сохранить расписание.");
  }

  showCount(count: Count) {
    this.selectAsset("");
    this.editEntry = null;
    void this.request(() => this.fetchCount(count.id), "Не удалось загрузить инвентаризацию.");
  }

  private async fetchCount(countId: string, onlyIfSelected = false) {
    const location = this.locationId();
    const result = await firstValueFrom(this.http.get<CountDetail>(`${api}/counts/${countId}`));
    if (this.active && this.locationId() === location && (!onlyIfSelected || this.detail()?.count.id === countId)) {
      this.detail.set(result);
    }
  }

  private async refreshOpenCount(location: string) {
    const count = this.detail()?.count;
    if (!count || count.completed_at || this.locationId() !== location) return;
    try {
      await this.fetchCount(count.id, true);
    } catch {
      if (this.active && this.locationId() === location && this.detail()?.count.id === count.id) {
        this.error.set("Не удалось обновить открытую инвентаризацию. Попробуйте обновить страницу.");
      }
    }
  }

  openCountScanner(count: Count) {
    this.countScanFeedback.set([]);
    this.countScanSession.set({ countId: count.id, queue: new Set(), saved: new Set() });
    this.error.set("");
    this.notice.set("");
  }

  closeCountScanner() {
    this.countScanSession.set(null);
    this.error.set("");
    void this.load(this.locationId());
  }

  scanCount(value: string) {
    const session = this.countScanSession();
    const count = this.detail()?.count;
    if (!session || count?.id !== session.countId || count.completed_at) return;
    const code = value.trim().toLowerCase();
    if (!equipmentCode.test(code)) {
      this.recordCountScan(code, "Это не QR оборудования QuestControl.", true);
      return;
    }
    if (session.saved.has(code) || session.queue.has(code)) return;
    session.queue.add(code);
    this.countScanWaiting.set(session.queue.size);
    const location = this.locationId();
    void this.request(() => this.saveCountScans(session, location), "Не удалось сохранить сканирования.");
  }

  private async saveCountScans(session: CountScanSession, location: string) {
    const scanUrl = `${api}/counts/${session.countId}/scan`;
    while (this.active && this.countScanSession() === session) {
      const code = session.queue.values().next().value;
      if (code === undefined) break;
      try {
        const result = await firstValueFrom(this.http.post<{ assetId: string; itemName: string; alreadyCounted: boolean }>(scanUrl, { code }));
        if (!this.active || this.countScanSession() !== session) return;
        session.saved.add(code);
        const entry = this.detail()?.entries.find(item => item.asset_id === result.assetId);
        const expected = entry && !this.inSelectedZone(entry.expected_zone_id) ? ` · По плану: ${entry.expected_zone_name || "Без зоны"}` : "";
        this.recordCountScan(code, `${result.itemName} · ${result.alreadyCounted ? "Уже учтён" : "Найден"}${expected}`);
      } catch (error) {
        if (!this.active || this.countScanSession() !== session) return;
        const reason = error instanceof HttpErrorResponse ? error.error?.error : "";
        const scanErrors: Record<string, string> = {
          QR_NOT_IN_COUNT: "Этого предмета нет в текущей инвентаризации.",
          COUNT_ALREADY_CLOSED: "Инвентаризация уже завершена.",
          COUNT_ASSIGNMENT_REQUIRED: "Инвентаризация назначена другому сотруднику.",
          LOCATION_FORBIDDEN: "Эта локация вам недоступна.",
        };
        this.recordCountScan(code, scanErrors[reason] || "Не удалось учесть предмет. Отсканируйте его ещё раз.", true);
      }
      session.queue.delete(code);
      this.countScanWaiting.set(session.queue.size);
      if (!session.queue.size) await this.refreshOpenCount(location);
    }
  }

  private recordCountScan(code: string, message: string, failed = false) {
    this.countScanFeedback.update(items => [{ code, message, failed }, ...items.filter(item => item.code !== code)].slice(0, 6));
  }

  openEntry(entry: Entry) {
    this.editEntry = entry;
    this.editStatus = entry.status === "UNACCOUNTED" ? "MISSING" : entry.status;
    this.actualStorage = entry.actual_storage === entry.expected_storage ? "" : entry.actual_storage || "";
    this.reason = entry.note || "";
  }

  saveEntry(count: Count) {
    const entry = this.editEntry;
    if (!entry) return;
    void this.request(async () => {
      await firstValueFrom(this.http.patch(`${api}/counts/${count.id}/entries/${entry.asset_id}`, {
        status: this.editStatus,
        ...(this.actualStorage.trim() ? { actualStorage: this.actualStorage.trim() } : {}),
        ...(this.reason.trim() ? { note: this.reason.trim() } : {}),
      }));
      this.editEntry = null;
      await this.fetchCount(count.id);
      await this.load(this.locationId());
    }, "Не удалось сохранить результат.");
  }

  closeCount(count: Count) {
    void this.request(async () => {
      await firstValueFrom(this.http.post(`${api}/counts/${count.id}/close`, {}));
      await this.fetchCount(count.id);
      await this.load(this.locationId());
      this.notice.set("Инвентаризация завершена. Итог доступен в истории.");
    }, "Не удалось завершить инвентаризацию.");
  }

  periodLabel(value: string) {
    const date = new Date(value?.slice(0, 10) + "T00:00:00Z");
    return Number.isNaN(date.getTime()) ? "Период не указан"
      : new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric", timeZone: "UTC" }).format(date);
  }

  dueLabel(count: Count) {
    return new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", timeZone: count.timezone }).format(new Date(Date.parse(count.due_at) - 1));
  }

  isOverdue(count: Count) {
    return !count.completed_at && Date.parse(count.due_at) <= Date.now();
  }

  verdictLabel(value: Verdict | null) {
    return value === "ACCEPTED" ? "Принято" : value === "REWORK" ? "На доработку" : value === "NONCOMPLIANT" ? "Не соответствует" : "Ожидает проверки";
  }

  entryLabel(value: EntryStatus) {
    return { UNACCOUNTED: "Не проверен", FOUND: "Найден", MOVED: "Перемещён", MISSING: "Отсутствует" }[value];
  }
}
