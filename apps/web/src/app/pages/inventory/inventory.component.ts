import { Component, computed, effect, inject, signal } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { HttpClient } from "@angular/common/http";
import { FormsModule } from "@angular/forms";
import { ActivatedRoute, Router } from "@angular/router";
import { LocationScopeService } from "../../core/location-scope.service";
import { buildInventoryPdf, type InventoryPdfItem } from "./inventory-pdf";
import { EditorDrawerComponent } from "../../shared/editor-drawer.component";
import { InventoryDialogComponent } from "./inventory-dialog.component";
import { ElectronicsInventoryComponent } from "./electronics-inventory.component";

type Game={id:string;name:string;location_id:string};
type InventoryItem = {
  id: string;
  location_id: string;
  location_name: string;
  name: string;
  category: string;
  unit: string;
  quantity: number | string;
  minimum_quantity: number | string;
  notes: string | null;
  low_stock: boolean;
  created_at: string;
  updated_at: string;
  game_id:string|null;
  storage: string;
  zone_id: string | null;
  zone_name: string | null;
};
type InventoryMovement = {
  id: string;
  delta: number | string;
  quantity_after: number | string;
  reason: string;
  operation_count: number;
  created_at: string;
  last_event_at: string;
  created_by_name: string;
};
type InventoryHistoryItem = {
  id: string;
  name: string;
  unit: string;
  created_at: string;
  initial_quantity: number | string;
};

@Component({
  selector: "app-inventory",
  standalone: true,
  imports: [FormsModule, ElectronicsInventoryComponent, InventoryDialogComponent, EditorDrawerComponent],
  templateUrl: "./inventory.component.html",
  styleUrls: ["./inventory-workspace.css", "./inventory.component.css"],
})
export class InventoryComponent {
  private http = inject(HttpClient);
  private route = inject(ActivatedRoute);
  private scope = inject(LocationScopeService);
  private queryParams = toSignal(this.route.queryParamMap, { initialValue: this.route.snapshot.queryParamMap });
  private stockGeneration = 0;
  private router = inject(Router);
  readonly tabs = [{key:"registry",name:"Электроника"},{key:"stock",name:"Остатки"},{key:"counts",name:"Инвентаризации"}] as const;
  section = computed<"registry"|"stock"|"counts">(() => {
    const tab = this.queryParams().get("tab");
    return tab==="stock" || tab==="counts" ? tab : "registry";
  });
  setSection(tab: "registry"|"stock"|"counts") {
    void this.router.navigate([], {relativeTo:this.route, queryParamsHandling:"merge",queryParams:{tab:tab==="registry"?null:tab}});
  }
  stockZones = signal<{id:string;name:string}[]>([]);
  stockZone = signal("");
  stockZoneOptions = computed(() => {
    const map = new Map(this.stockZones().map(z=>[z.id,z.name]));
    for (const i of this.items()) if (i.zone_id && i.zone_name) map.set(i.zone_id,i.zone_name);
    return Array.from(map, ([id,name])=>({id,name})).sort((a,b)=>a.name.localeCompare(b.name));
  });
  selectedStock = computed(() => this.items().find(i => i.id === this.historyItemId()));
  movement = signal<"in"|"out"|null>(null);
  stockSettings = signal(false);
  amount: number|null = 1;
  movementReason = "";
  zoneGeneration = 0;
  loadZones(location: string) {
    const generation = ++this.zoneGeneration;
    this.stockZones.set([]);
    if (location) this.http.get<{zones:{id:string;name:string}[]}>(`/api/locations/${location}/zones`).subscribe({
      next:r=>{if(generation===this.zoneGeneration)this.stockZones.set(r.zones)},
      error:()=>{if(generation===this.zoneGeneration)this.stockZones.set([])}
    });
  }
  showCreate() {
    this.draft.locationId=this.locationId(); this.draft.zoneId=this.stockZone(); this.loadZones(this.draft.locationId); this.formOpen.set(true);
  }
  startMovement(kind:"in"|"out") {
    this.movement.set(kind); this.amount=1; this.movementReason=""; this.error.set("");
  }
  changeAmount(item: InventoryItem) {
    if (!this.amount || this.amount<=0 || this.busyId() || this.movementReason.trim().length<2) return;
    this.adjust(item, this.movement()==="out"?-this.amount:this.amount, this.movementReason.trim());
  }
  locations = this.scope.locations;
  locationId = this.scope.locationId;
  requestedZoneId = computed(() => this.queryParams().get("zoneId") || "");
  items = signal<InventoryItem[]>([]);
  search = signal("");
  categoryFilter = signal("");
  formOpen = signal(false);
  loading = signal(false);
  exportingPdf = signal(false);
  saving = signal(false);
  busyId = signal("");
  historyItemId = signal("");
  historyLoading = signal(false);
  historyError = signal("");
  historyMovements = signal<InventoryMovement[]>([]);
  historyItem = signal<InventoryHistoryItem | null>(null);
  menuGameId = "";
  menuMinimum: number | string = 0;
  games=signal<Game[]>([]);
  error = signal("");
  categories = ["Магниты", "Батарейки", "Крепёж", "Электроника", "Одноразовые расходники", "Другое"];
  units = ["шт.", "уп.", "м", "л", "кг"];
  draft = { name: "", category: "Магниты", locationId: "", unit: "шт.", quantity: 0, minimumQuantity: 10, notes: "",gameId:"",zoneId:"",storage:"" };

  categoryOptions = computed(() => [...new Set(this.items().map(item => item.category).filter(Boolean))].sort((a, b) => this.compareCategories(a, b)));
  filteredItems = computed(() => {
    const query = this.search().trim().toLocaleLowerCase("ru-RU");
    const category = this.categoryFilter();
    return this.items()
      .filter(item => (!this.stockZone() || item.zone_id === this.stockZone()) && (!category || item.category === category) && (!query || item.name.toLocaleLowerCase("ru-RU").includes(query)))
      .sort((a, b) => this.compareCategories(a.category, b.category) || a.name.localeCompare(b.name, "ru-RU", { numeric: true }) || a.location_name.localeCompare(b.location_name, "ru-RU"));
  });
  constructor() {

    effect(() => {
      if (!this.scope.ready()) return;
      this.draft.locationId = this.locationId();
      this.items.set([]);
      this.formOpen.set(false); this.movement.set(null); this.stockSettings.set(false); this.stockZone.set("");
      this.historyItemId.set("");
      if (this.section() !== "stock") {
        this.stockGeneration++;
        this.loading.set(false);
      } else {
        this.loadZones(this.locationId());
        this.load();
      }
    });
    this.http.get<Game[]>("/api/games").subscribe({next:games=>this.games.set(games)});
  }

  number(value: number | string) { return Number(value) || 0; }
  gamesForLocation(locationId:string){return this.games().filter(game=>game.location_id===locationId).sort((a,b)=>a.name.localeCompare(b.name,"ru"))}
  displayNumber(value: number | string) { return new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(this.number(value)); }
  formatDate(value: string) { return new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(value)); }
  formatDateTime(value: string) { return new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(value)); }
  compareCategories(a: string, b: string) {
    const aIndex = this.categories.indexOf(a);
    const bIndex = this.categories.indexOf(b);
    return (aIndex < 0 ? Number.MAX_SAFE_INTEGER : aIndex) - (bIndex < 0 ? Number.MAX_SAFE_INTEGER : bIndex)
      || a.localeCompare(b, "ru-RU", { numeric: true });
  }

  changeLocation(value: string) {
    this.scope.select(value);
  }

  load() {
    const generation = ++this.stockGeneration;
    this.loading.set(true);
    this.error.set("");
    const query = this.locationId() ? `?locationId=${encodeURIComponent(this.locationId())}` : "";
    this.http.get<InventoryItem[]>(`/api/inventory${query}`).subscribe({
      next: (items) => { if (generation === this.stockGeneration) { this.items.set(items); this.loading.set(false); } },
      error: () => { if (generation === this.stockGeneration) { this.loading.set(false); this.error.set("Не удалось загрузить инвентарь."); } },
    });
  }

  exportPdf() {
    if (this.exportingPdf() || !this.filteredItems().length) return;
    this.exportingPdf.set(true);
    this.error.set("");
    const params = new URLSearchParams();
    if (this.locationId()) params.set("locationId", this.locationId());
    if (this.stockZone()) params.set("zoneId",this.stockZone());
    if (this.categoryFilter()) params.set("category", this.categoryFilter());
    if (this.search().trim()) params.set("search", this.search().trim());
    const query = params.size ? `?${params.toString()}` : "";
    this.http.get<{ generatedAt: string; items: InventoryPdfItem[] }>(`/api/inventory-export${query}`).subscribe({
      next: async (response) => {
        try {
          const [pdfModule, fontModule] = await Promise.all([
            import("pdfmake/build/pdfmake"),
            import("pdfmake/build/vfs_fonts"),
          ]);
          const pdfMake = ((pdfModule as unknown as { default?: typeof pdfModule }).default || pdfModule);
          const fonts = ((fontModule as unknown as { default?: Record<string, string> }).default || fontModule) as Record<string, string>;
          const scopeParts = [this.locationId()
            ? this.locations().find(location => location.id === this.locationId())?.name || "Выбранный клуб"
            : "Все доступные клубы"];
          if (this.categoryFilter()) scopeParts.push(`Категория: ${this.categoryFilter()}`);
          if (this.search().trim()) scopeParts.push(`Поиск: «${this.search().trim()}»`);
          const definition = buildInventoryPdf({ ...response, scope: scopeParts.join(" · ") });
          pdfMake.createPdf(definition, undefined, undefined, fonts).download(
            `questcontrol-inventory-${response.generatedAt.slice(0, 10)}.pdf`,
            () => this.exportingPdf.set(false),
          );
        } catch {
          this.exportingPdf.set(false);
          this.error.set("Не удалось сформировать PDF.");
        }
      },
      error: () => {
        this.exportingPdf.set(false);
        this.error.set("Не удалось загрузить данные для PDF.");
      },
    });
  }

  create() {
    if (this.saving()) return;
    if (!this.draft.name.trim() || !this.draft.locationId) { this.error.set("Укажите название и клуб."); return; }
    this.saving.set(true);
    this.error.set("");
    const payload={...this.draft,zoneId:this.draft.zoneId || null,gameId:this.draft.category==="Магниты"&&this.draft.gameId?this.draft.gameId:null};
    this.http.post("/api/inventory", payload).subscribe({
      next: () => {
        const locationId = this.draft.locationId;
        this.draft = { name: "", category: "Магниты", locationId, unit: "шт.", quantity: 0, minimumQuantity: 10, notes: "",gameId:"",zoneId:"",storage:"" };
        this.saving.set(false);
        this.formOpen.set(false);
        this.load();
      },
      error: () => { this.saving.set(false); this.error.set("Не удалось добавить позицию."); },
    });
  }

  adjust(item: InventoryItem, delta: number, reason: string) {
    this.busyId.set(item.id);
    this.error.set("");
    this.http.post(`/api/inventory/${item.id}/adjust`, { delta, reason }).subscribe({
      next: () => { this.busyId.set(""); this.movement.set(null); this.load(); if (this.historyItemId() === item.id) this.loadHistory(item); },
      error: ({ error }) => {
        this.busyId.set("");
        this.error.set(error?.error === "INSUFFICIENT_STOCK" ? "Нельзя списать больше, чем есть в наличии." : "Не удалось изменить остаток.");
      },
    });
  }

  openItemMenu(item:InventoryItem){this.menuGameId=item.game_id||"";this.menuMinimum=this.number(item.minimum_quantity);this.historyItemId.set(item.id);this.loadHistory(item)}
  closeItemMenu(){if(this.busyId())return;this.historyItemId.set("")}
  saveItemSettings(item:InventoryItem){
    const minimumQuantity=Number(String(this.menuMinimum).replace(",","."));
    if(!Number.isFinite(minimumQuantity)||minimumQuantity<0){this.historyError.set("Минимальный остаток должен быть не меньше нуля.");return}
    const payload:{minimumQuantity:number;gameId?:string|null}={minimumQuantity};
    if(item.category==="Магниты")payload.gameId=this.menuGameId||null;
    this.busyId.set(item.id);this.historyError.set("");
    this.http.patch(`/api/inventory/${item.id}`,payload).subscribe({next:()=>{this.busyId.set("");this.stockSettings.set(false);this.load()},error:()=>{this.busyId.set("");this.historyError.set("Не удалось сохранить изменения.")}})
  }

  removeItem(item: InventoryItem) {
    if (!confirm(`Удалить позицию «${item.name}»? Она исчезнет из инвентаря, но история операций сохранится.`)) return;
    this.busyId.set(item.id);
    this.error.set("");
    this.http.delete(`/api/inventory/${item.id}`).subscribe({
      next: () => {
        this.busyId.set("");
        if (this.historyItemId() === item.id) this.historyItemId.set("");
        this.load();
      },
      error: () => { this.busyId.set(""); this.error.set("Не удалось удалить позицию."); },
    });
  }

  loadHistory(item: InventoryItem) {
    this.historyItem.set(null); this.historyMovements.set([]); this.historyLoading.set(true);
    this.historyError.set("");
    this.http.get<{ item: InventoryHistoryItem; movements: InventoryMovement[] }>(`/api/inventory/${item.id}/movements`).subscribe({
      next: (response) => {
        if(this.historyItemId()!==item.id)return;
        this.historyItem.set(response.item);
        this.historyMovements.set(response.movements);
        this.historyLoading.set(false);
      },
      error: () => {
        if(this.historyItemId()!==item.id)return;
        this.historyLoading.set(false);
        this.historyError.set("Не удалось загрузить историю операций.");
      },
    });
  }
}
