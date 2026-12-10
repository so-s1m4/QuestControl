import { HttpClient, HttpErrorResponse } from "@angular/common/http";
import { Component, OnChanges, OnDestroy, OnInit, SimpleChanges, computed, inject, input, output, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { firstValueFrom } from "rxjs";
import { buildElectronicsLabelsPdf, downloadElectronicsPdf } from "./electronics-labels-pdf";
import { InventoryCountWorkspaceComponent } from "./inventory-count-workspace.component";
import { EditorDrawerComponent } from "../../shared/editor-drawer.component";
import { InventoryDialogComponent } from "./inventory-dialog.component";
import { RouterLink } from "@angular/router";
import QRCode from "qrcode";
import { inventoryIdentity } from "./inventory-display";
import { CountPhoneLink, CountScanEntry, CountScanResult } from "./inventory-count-scanner.component";

type Location = { id: string; name: string };
type Zone = { id: string; name: string };
type Category = { id: string; name: string };
type Verdict = "ACCEPTED" | "REWORK" | "NONCOMPLIANT";
type Asset = {
  id: string; item_name: string; expected_storage: string; qr_code?: string;
  zone_id: string | null; zone_name: string | null;
  category_id: string | null; category_name: string | null;
  count_photo_required?: boolean; registration_photo_required?: boolean; label_scanned_at: string | null; check_id: string | null; verdict: Verdict | null; explanation: string | null;
};
type Count = {
  id: string; period: string; due_at: string; timezone: string; completed_at: string | null;
  assignee_name?: string; item_count?: number; checked_count?: number;
};
type EntryStatus = CountScanEntry["status"];
type Entry = CountScanEntry & {
  count_photo_required?: boolean; has_photo?: boolean;
  actual_storage: string | null; method: "QR" | "MANUAL" | null; note: string | null; checked_by_name: string | null;
};
type Schedule = { assignee_id: string | null; start_day: number; due_day: number; reminder_hour: number; enabled: boolean };
type Inventory = {
  assets: Asset[]; categories: Category[]; counts: Count[]; schedule: Schedule | null;
  assignees: { id: string; display_name: string }[];
  canManageSchedule: boolean; canManageAssets: boolean;
};
type Check = { id: string; submitted_at: string; verdict: Verdict | null; explanation: string | null };
type CountDetail = { count: Count; entries: Entry[]; phoneLink: CountPhoneLink | null; canSignReport: boolean };

const api = "/api/inventory/electronics";
const noZone = "unassigned";
const noCategory = "uncategorized";

@Component({
  selector: "app-electronics-inventory",
  standalone: true,
  imports: [FormsModule, RouterLink, InventoryDialogComponent, EditorDrawerComponent, InventoryCountWorkspaceComponent],
  templateUrl: "./electronics-inventory.component.html",
  styleUrls: ["./inventory-workspace.css", "./electronics-inventory.component.css"],
})
export class ElectronicsInventoryComponent implements OnChanges, OnInit, OnDestroy {
  readonly view = input<"registry" | "counts">("registry");
  readonly dialog = signal<"" | "add" | "edit" | "retire" | "categories">("");
  readonly labelsOpen = signal(false);
  readonly selectedLabels = signal<Set<string>>(new Set());
  readonly labelImages = signal<Record<string,string>>({});
  readonly search = signal("");
  private readonly codeOrder = new Intl.Collator("en", {numeric:true,sensitivity:"base"});
  readonly visibleAssets = computed(() => {
    const query = this.search().trim().toLocaleLowerCase();
    return (this.inventory()?.assets || []).filter(a => this.inSelectedZone(a.zone_id) && this.inSelectedCategory(a.category_id)
      && (!query || a.item_name.toLocaleLowerCase().includes(query) || a.id.toLowerCase().startsWith(query))).sort((a,b) => this.codeOrder.compare(inventoryIdentity(a.id,a.item_name).code, inventoryIdentity(b.id,b.item_name).code));
  });
  readonly selectedAssetChecks = computed(() => this.selectedChecks() || []);
  readonly identity = inventoryIdentity;
  assetCode = "";
  countPhotoRequired = false;
  editedCode = "";
  editedCountPhotoRequired = false;
  retireReason = "";
  private labelVersion = 0;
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
  readonly assetId = signal("");
  readonly asset = computed(() => this.inventory()?.assets.find(entry => entry.id === this.assetId()));
  readonly detail = signal<CountDetail | null>(null);
  readonly countScanBusy = signal(false);
  readonly progress = computed(() => this.detail()?.entries.filter(entry => entry.status !== "UNACCOUNTED").length || 0);
  readonly counts = computed(() => this.inventory()?.counts.filter(count => !count.completed_at) || []);
  readonly history = computed(() => this.inventory()?.counts.filter(count => count.completed_at) || []);
  readonly selectedChecks = signal<Check[] | null>(null);
  readonly evidenceUrl = signal("");
  readonly pending = signal(false);
  readonly loading = signal(false);
  readonly notice = signal("");
  readonly error = signal("");
  readonly noZone = noZone;
  readonly noCategory = noCategory;
  categoryName = "";
  assetName = "";
  expectedStorage = "";
  assetZoneId = "";
  assetCategoryId = "";
  registrationPhotoRequired = false;
  editedName = "";
  editedStorage = "";
  editedZoneId = "";
  editedCategoryId = "";
  editedRegistrationPhotoRequired = true;
  assigneeId = "";
  startDay = 1;
  dueDay = 7;
  reminderHour = 9;
  enabled = true;
  private timer: ReturnType<typeof setInterval> | null = null;
  private countTimer: ReturnType<typeof setInterval> | null = null;
  private countDetailVersion = 0;
  private pollingCount = false;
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
    this.countTimer = setInterval(() => void this.pollCount(), 2500);
  }

  ngOnDestroy() {
    this.active = false;
    if (this.timer !== null) clearInterval(this.timer);
    if (this.countTimer !== null) clearInterval(this.countTimer);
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
        INVENTORY_ID_ALREADY_EXISTS: "Этот инвентарный ID уже используется в выбранной локации.",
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
        COUNT_ENTRY_ALREADY_FOUND: "Этот предмет уже отмечен как найденный.",
        INVENTORY_REPORT_ALREADY_SIGNED: "Отчёт уже подписал другой администратор.",
        INVENTORY_REPORT_SIGNATURE_REQUIRED: "Добавьте свою подпись в разделе «Документы → Моя подпись».",
      };
      const code = error instanceof HttpErrorResponse ? error.error?.error : undefined;
      this.error.set(errors[code] || fallback);
    } finally {
      this.pending.set(false);
    }
  }

  async changeLocation(id: string, zoneId = "") {
    if (id !== this.locationId()) this.categoryFilter.set("");
    this.dialog.set("");
    this.labelsOpen.set(false);
    this.labelVersion++;
    this.search.set("");
    this.countScanBusy.set(false);
    this.locationId.set(id);
    this.zones.set([]);
    this.zonesError.set("");
    this.changeZone(zoneId);
    this.inventory.set(null);
    this.categoryName = "";
    this.assetName = "";
    this.assetCode = "";
    this.countPhotoRequired = false;
    this.expectedStorage = "";
    this.assetCategoryId = "";
    this.registrationPhotoRequired = false;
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
      this.dialog.set("");
      this.notice.set("Категория добавлена.");
    }, "Не удалось добавить категорию.");
  }

  createAsset() {
    const location = this.locationId();
    const name = this.combinedName(this.assetCode, this.assetName);
    const expectedStorage = this.expectedStorage.trim();
    if (!location || !name || !expectedStorage) return;
    const zoneId = this.zonesError() ? null : this.assetZoneId || null;
    const categoryId = this.assetCategoryId || null;
    void this.request(async () => {
      const asset = await firstValueFrom(this.http.post<{ id: string }>(`${api}/assets`, {
        locationId: location, name, expectedStorage, zoneId, countPhotoRequired: this.countPhotoRequired, registrationPhotoRequired: this.registrationPhotoRequired, ...(categoryId ? { categoryId } : {}),
      }));
      await Promise.all([this.load(location), this.refreshOpenCount(location)]);
      if (!this.active || this.locationId() !== location) return;
      this.revealAssetInFilters(zoneId, categoryId);
      this.assetName = "";
      this.expectedStorage = "";
      this.registrationPhotoRequired = false;
      this.countPhotoRequired = false;
      this.assetCode = "";
      this.dialog.set("");
      this.selectAsset(asset.id);
      if (this.asset()) await this.openLabels(asset.id);
      this.notice.set(this.asset() ? "Этикетка готова к печати." : "Предмет сохранён. Обновите список оборудования, чтобы открыть этикетку.");
    }, "Не удалось зарегистрировать предмет.");
  }

  selectAsset(id: string) {
    this.assetId.set(id);
    this.selectedChecks.set(null);
    this.revokeEvidence();
  }

  startEdit(asset: Asset) {
    const parts = inventoryIdentity(asset.id, asset.item_name);
    this.editedCode = parts.name === asset.item_name ? "" : parts.code;
    this.editedName = parts.name;
    this.editedZoneId = asset.zone_id || "";
    this.editedCategoryId = asset.category_id || "";
    this.editedStorage = asset.expected_storage;
    this.editedRegistrationPhotoRequired = asset.registration_photo_required ?? true;
    this.editedCountPhotoRequired = !!asset.count_photo_required;
    this.error.set("");
    this.dialog.set("edit");
  }

  saveAssetDetails(asset: Asset) {
    const location = this.locationId();
    const name = this.combinedName(this.editedCode, this.editedName);
    const expectedStorage = this.editedStorage.trim();
    if (!name || !expectedStorage) return;
    void this.request(async () => {
      const zoneId = this.editedZoneId || null;
      const categoryId = this.editedCategoryId || null;
      await firstValueFrom(this.http.patch(`${api}/assets/${asset.id}`, {
        name, expectedStorage, zoneId, countPhotoRequired: this.editedCountPhotoRequired,
        ...(this.editedRegistrationPhotoRequired !== (asset.registration_photo_required ?? true) ? { registrationPhotoRequired: this.editedRegistrationPhotoRequired } : {}),
        ...(categoryId !== (asset.category_id ?? null) ? { categoryId } : {}),
      }));
      await this.load(location);
      if (!this.active || this.locationId() !== location) return;
      this.revealAssetInFilters(zoneId, categoryId);
      this.dialog.set("");
      this.notice.set("Данные техники обновлены.");
    }, "Не удалось сохранить данные техники.");
  }

  categorySize(id: string) { return this.inventory()?.assets.filter(a => a.category_id === id).length || 0; }
  dateLabel(value: string) { return new Date(value).toLocaleDateString("ru-RU"); }

  combinedName(code: string, name: string) {
    return code.trim() ? code.trim().toUpperCase() + " · " + name.trim() : name.trim();
  }

  openAsset(asset: Asset) {
    this.selectAsset(asset.id);
    void this.request(async () => {
      const checks = await firstValueFrom(this.http.get<Check[]>(`${api}/assets/${asset.id}/checks`));
      if (!this.active || this.assetId() !== asset.id) return;
      this.selectedChecks.set(checks);
      if (checks.length) {
        const blob = await firstValueFrom(this.http.get(`${api}/assets/${asset.id}/checks/${checks[0].id}/photo`, { responseType: "blob" }));
        if (this.active && this.assetId() === asset.id) {
          this.revokeEvidence();
          this.evidenceUrl.set(URL.createObjectURL(blob));
        }
      }
    }, "Не удалось загрузить фотографии предмета.");
  }

  async openLabels(onlyId?: string) {
    const assets = (this.inventory()?.assets || []).filter(a => a.qr_code);
    this.selectedLabels.set(new Set(assets.filter(a => !onlyId || a.id === onlyId).map(a => a.id)));
    this.labelsOpen.set(true);
    this.labelImages.set({});
    const version = ++this.labelVersion;
    try {
      const images = await Promise.all(assets.map(async asset => [asset.id, await QRCode.toDataURL(asset.qr_code!, {width:120,margin:4})]));
      if (this.active && this.labelVersion === version) this.labelImages.set(Object.fromEntries(images));
    } catch { if (this.active && this.labelVersion === version) this.error.set("Не удалось загрузить предпросмотр наклеек."); }
  }

  toggleLabel(id: string) {
    this.selectedLabels.update(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  downloadLabels() {
    const location = this.locations().find(item => item.id === this.locationId());
    if (!location || !this.inventory()?.canManageAssets) return;
    const labels = (this.inventory()?.assets || []).flatMap(a => a.qr_code && this.selectedLabels().has(a.id)
      ? [{ id: a.id, item_name: a.item_name, qr_code: a.qr_code }] : []);
    if (!labels.length) return;
    const filename = location.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
    return this.request(() => downloadElectronicsPdf(buildElectronicsLabelsPdf(labels, location.name), `questcontrol-qr-${filename}.pdf`), "Не удалось скачать QR-этикетки.");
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
    if (this.dialog() !== "retire") return;
    const location = this.locationId();
    void this.request(async () => {
      await firstValueFrom(this.http.delete(`${api}/assets/${asset.id}`, { body: { reason: this.retireReason.trim() } }));
      if (!this.active || this.locationId() !== location) return;
      this.selectAsset("");
      await Promise.all([this.load(location), this.refreshOpenCount(location)]);
      this.dialog.set("");
      this.retireReason = "";
      this.notice.set("Предмет снят с учёта.");
    }, "Не удалось снять предмет с учёта.");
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
    return this.request(async () => {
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
    return this.request(() => this.fetchCount(count.id), "Не удалось загрузить инвентаризацию.");
  }

  private async fetchCount(countId: string, onlyIfSelected = false) {
    const location = this.locationId();
    const version = ++this.countDetailVersion;
    const result = await firstValueFrom(this.http.get<CountDetail>(`${api}/counts/${countId}`));
    if (this.active && this.countDetailVersion === version && this.locationId() === location && (!onlyIfSelected || this.detail()?.count.id === countId)) {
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

  private async pollCount() {
    const count = this.detail()?.count;
    if (!count || count.completed_at || this.pending() || this.countScanBusy() || this.pollingCount || document.hidden) return;
    this.pollingCount = true;
    try { await this.fetchCount(count.id, true); }
    catch { /* The next poll retries while the count is open. */ }
    finally { this.pollingCount = false; }
  }

  countScanEndpoint(count: Count) {
    return `${api}/counts/${count.id}/scan`;
  }

  updateCountPhoneLink(countId: string, phoneLink: CountPhoneLink | null) {
    this.countDetailVersion++;
    this.detail.update(current => current?.count.id === countId ? { ...current, phoneLink } : current);
  }

  markCountScanned(result: CountScanResult) {
    this.countDetailVersion++;
    this.detail.update(current => current && ({
      ...current, entries: current.entries.map(entry => entry.asset_id === result.assetId
        ? { ...entry, status: result.status, method: result.status === "FOUND" ? "QR" : entry.method }
        : entry),
    }));
  }

  syncScanResults() {
    void this.refreshOpenCount(this.locationId());
  }

  closeCount(count: Count) {
    return this.request(async () => {
      await firstValueFrom(this.http.post(`${api}/counts/${count.id}/close`, {}));
      await this.fetchCount(count.id);
      await this.load(this.locationId());
      this.notice.set("Инвентаризация завершена. Итоговый PDF доступен в проверке.");
    }, "Не удалось завершить инвентаризацию.");
  }

  downloadCountReport(count: Count, sign = false) {
    void this.request(async () => {
      const reportApi = `${api}/counts/${count.id}`;
      if (sign) {
        await firstValueFrom(this.http.post(reportApi + "/report-signature", {}));
        await this.fetchCount(count.id, true);
      }
      const blob = await firstValueFrom(this.http.get(reportApi + "/report", { responseType: "blob" }));
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `Escapers_Pruefprotokoll_Inventur_${count.period.slice(0, 7)}_${count.id.slice(0, 8)}.pdf`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, "Не удалось сформировать PDF. Попробуйте ещё раз.");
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

  registrationStatus(asset: Asset) {
    if (!asset.label_scanned_at) return "Ожидает QR";
    if (asset.registration_photo_required === false) return "На учёте";
    return asset.check_id ? this.verdictLabel(asset.verdict) : "Ожидает фото";
  }

  verdictLabel(value: Verdict | null) {
    return value === "ACCEPTED" ? "Принято" : value === "REWORK" ? "На доработку" : value === "NONCOMPLIANT" ? "Не соответствует" : "Ожидает проверки";
  }

  entryLabel(value: EntryStatus) {
    return { UNACCOUNTED: "Не проверен", FOUND: "Найден", MOVED: "Перемещён", MISSING: "Отсутствует" }[value];
  }
}
