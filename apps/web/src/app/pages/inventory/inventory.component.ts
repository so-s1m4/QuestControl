import { Component, computed, effect, inject, signal } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { HttpClient } from "@angular/common/http";
import { FormsModule } from "@angular/forms";
import { ActivatedRoute, RouterLink } from "@angular/router";
import { LocationScopeService } from "../../core/location-scope.service";
import { buildInventoryPdf, type InventoryPdfItem } from "./inventory-pdf";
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
  imports: [FormsModule, RouterLink, ElectronicsInventoryComponent],
  template: `
    <main>
      <aside>
        <h1>Q <span>QUESTCONTROL</span></h1>
        <nav>
          <a routerLink="/">Обзор</a><a routerLink="/bookings">Бронирования</a>
          <a class="sessions-nav" routerLink="/sessions">Сессии</a><a routerLink="/locations">Локации</a>
          <a routerLink="/rooms">Комнаты</a><a routerLink="/cameras">Камеры</a>
          <a class="active" routerLink="/inventory">Инвентарь</a><a routerLink="/users">Пользователи</a>
        </nav>
      </aside>

      <section>
        <header>
          <div><h2>Инвентарь</h2><p>{{ electronicsOpen() ? 'Учёт оборудования по QR-кодам' : 'Магниты, расходники и минимальные остатки' }}</p></div>
          @if (!electronicsOpen()) { <button type="button" (click)="formOpen.set(!formOpen())">{{ formOpen() ? "Закрыть" : "+ Добавить позицию" }}</button> }
        </header>

        <div class="inventory-view" aria-label="Разделы инвентаря">
          <button type="button" [class.secondary]="electronicsOpen()" [attr.aria-pressed]="!electronicsOpen()" (click)="electronicsOpen.set(false)">Остатки</button>
          <button type="button" [class.secondary]="!electronicsOpen()" [attr.aria-pressed]="electronicsOpen()" (click)="electronicsOpen.set(true)">Электроника</button>
        </div>
        @if (electronicsOpen()) {
          <app-electronics-inventory [locations]="locations()" [requestedLocationId]="locationId()" [requestedZoneId]="requestedZoneId()" (locationSelected)="changeLocation($event)" />
        } @else {

        <div class="toolbar">
          <label class="club-filter">Клуб
            <select [ngModel]="locationId()" (ngModelChange)="changeLocation($event)">
              <option value="">Все</option>
              @for (location of locations(); track location.id) { <option [value]="location.id">{{ location.name }}</option> }
            </select>
          </label>
          <label class="search-filter">Поиск по названию
            <input type="search" [ngModel]="search()" (ngModelChange)="search.set($event)" placeholder="Например, магнит 50 × 50" />
          </label>
          <label class="category-filter">Категория
            <select [ngModel]="categoryFilter()" (ngModelChange)="categoryFilter.set($event)">
              <option value="">Все</option>
              @for (category of categoryOptions(); track category) { <option [value]="category">{{ category }}</option> }
            </select>
          </label>
          @if (filtersActive()) {
            <button type="button" class="clear-filters" (click)="clearFilters()">Сбросить</button>
          }
          <button type="button" class="secondary" (click)="load()" [disabled]="loading()">{{ loading() ? "Обновляем…" : "↻ Обновить" }}</button>
          <button type="button" class="export" (click)="exportPdf()" [disabled]="exportingPdf() || loading() || !filteredItems().length">{{ exportingPdf() ? "Готовим PDF…" : "↓ Экспорт PDF" }}</button>
        </div>

        @if (formOpen()) {
          <form class="new-item" (ngSubmit)="create()">
            <div class="form-heading"><b>Новая позиция</b><span>Начальный остаток сразу появится у выбранного клуба.</span></div>
            <label>Название *<input name="name" [(ngModel)]="draft.name" placeholder="Например, магнит 50 × 50 мм" required /></label>
            <label>Категория *
              <select name="category" [(ngModel)]="draft.category" required>
                @for (category of categories; track category) { <option [value]="category">{{ category }}</option> }
              </select>
            </label>
            <label>Клуб *
              <select name="locationId" [(ngModel)]="draft.locationId" required>
                <option value="" disabled>Выберите клуб</option>
                @for (location of locations(); track location.id) { <option [value]="location.id">{{ location.name }}</option> }
              </select>
            </label>
            <label>Единица
              <select name="unit" [(ngModel)]="draft.unit">
                @for (unit of units; track unit) { <option [value]="unit">{{ unit }}</option> }
              </select>
            </label>
            <label>Текущий остаток *<input name="quantity" [(ngModel)]="draft.quantity" type="number" min="0" step="0.01" required /></label>
            <label>Минимальный остаток *<input name="minimumQuantity" [(ngModel)]="draft.minimumQuantity" type="number" min="0" step="0.01" required /></label>
            @if(draft.category==='Магниты'){<label>Для игры<select name="gameId" [(ngModel)]="draft.gameId"><option value="">Универсальный магнит</option>@for(game of gamesForLocation(draft.locationId);track game.id){<option [value]="game.id">{{game.name}}</option>}</select></label>}
            <label class="notes">Комментарий<input name="notes" [(ngModel)]="draft.notes" placeholder="Размер, поставщик или место хранения" /></label>
            <button class="save" [disabled]="saving()">{{ saving() ? "Сохраняем…" : "Добавить" }}</button>
          </form>
        }

        @if (error()) { <p class="error">{{ error() }}</p> }

        <div class="summary">
          <article><i>▦</i><div><span>{{ filtersActive() ? "Найдено позиций" : "Всего позиций" }}</span><b>{{ filteredItems().length }}</b></div></article>
          <article [class.warning]="lowStockCount() > 0"><i>!</i><div><span>Требуют внимания</span><b>{{ lowStockCount() }}</b></div></article>
          <article><i>◆</i><div><span>Магнитов в запасе</span><b>{{ magnetQuantity() }}</b></div></article>
        </div>

        <div class="category-groups">
          @for (group of categoryGroups(); track group.category) {
            <section class="category-group">
              <div class="category-heading"><h3>{{ group.category }}</h3><span>{{ group.items.length }} поз.</span></div>
              <div class="inventory-list">
          @for (item of group.items; track item.id) {
            <article [class.low]="item.low_stock">
              <div class="item-main">
                <div class="item-title">
                  <h3>{{ item.name }}</h3>
                  <p><span class="location-pill">{{ item.location_name }}</span>@if (item.notes) { <span>{{ item.notes }}</span> }</p>
                </div>
                <div class="item-head-actions"><span class="status" [class.ok]="!item.low_stock">{{ item.low_stock ? "Нужно пополнить" : "В наличии" }}</span><button type="button" class="item-menu" aria-label="Управление позицией" (click)="openItemMenu(item)">•••</button></div>
              </div>

              <div class="stock">
                <div class="current-stock"><small>Остаток</small><strong>{{ displayNumber(item.quantity) }} <em>{{ item.unit }}</em></strong></div>
                <div class="minimum-stock"><small>Минимум</small><b>{{ displayNumber(item.minimum_quantity) }} {{ item.unit }}</b></div>
                <div class="stock-track"><i [class.low]="item.low_stock" [style.width.%]="stockPercent(item)"></i></div>
              </div>

              <div class="item-actions">
                <div class="quick-adjust"><button type="button" class="quick minus" title="Списать одну единицу" (click)="adjust(item, -1, 'Быстрое списание')" [disabled]="busyId() === item.id || number(item.quantity) < 1">−</button><span>по 1</span><button type="button" class="quick plus" title="Добавить одну единицу" (click)="adjust(item, 1, 'Быстрый приход')" [disabled]="busyId() === item.id">+</button></div>
                <button type="button" class="secondary" (click)="customAdjust(item, -1)" [disabled]="busyId() === item.id">Списать…</button>
                <button type="button" (click)="customAdjust(item, 1)" [disabled]="busyId() === item.id">Пополнить…</button>
              </div>
            </article>
          }
              </div>
            </section>
          } @empty {
            @if (!loading()) {
              <div class="empty">
                <b>{{ filtersActive() ? "Ничего не найдено" : "Инвентарь пока пуст" }}</b>
                <span>{{ filtersActive() ? "Попробуйте изменить категорию или поисковый запрос." : "Добавьте магниты или расходники для нужного клуба." }}</span>
              </div>
            }
          }
        </div>
        @if (menuItem(); as item) {
          <div class="item-modal-backdrop" (click)="closeItemMenu()">
            <section class="item-modal" (click)="$event.stopPropagation()">
              <header><div><small>{{item.category}}</small><h3>{{item.name}}</h3><p>{{item.location_name}}</p></div><button type="button" class="modal-close" (click)="closeItemMenu()">×</button></header>
              <div class="item-settings">
                @if(item.category==='Магниты'){<label>Игра<select [(ngModel)]="menuGameId"><option value="">Универсальный магнит</option>@for(game of gamesForLocation(item.location_id);track game.id){<option [value]="game.id">{{game.name}}</option>}</select></label>}
                <label>Минимальный остаток<input type="number" min="0" step="0.01" [(ngModel)]="menuMinimum"></label>
                <button type="button" (click)="saveItemSettings(item)" [disabled]="busyId()===item.id">{{busyId()===item.id?'Сохраняем…':'Сохранить изменения'}}</button>
              </div>
              <div class="modal-history"><h4>История прихода и списаний</h4>
                @if (historyLoading()) {<p class="history-state">Загружаем историю…</p>}
                @else if (historyError()) {<p class="history-state error">{{historyError()}}</p>}
                @else {<div class="movement-list">
                  @for (movement of historyMovements(); track movement.id) {<div class="movement" [class.incoming]="number(movement.delta)>0" [class.outgoing]="number(movement.delta)<0"><i>{{number(movement.delta)>0?'+':'−'}}</i><div><strong>{{number(movement.delta)>0?'Приход':'Списание'}} · {{movement.reason}}</strong><span>{{formatDateTime(movement.last_event_at)}} · {{movement.created_by_name}}</span>@if(movement.operation_count>1){<small>{{movement.operation_count}} действия объединены</small>}</div><div class="movement-amount"><b>{{number(movement.delta)>0?'+':'−'}}{{displayNumber(abs(movement.delta))}} {{item.unit}}</b><span>остаток {{displayNumber(movement.quantity_after)}}</span></div></div>}
                  @if(historyItem(); as createdItem){<div class="movement created"><i>●</i><div><strong>Позиция добавлена</strong><span>{{formatDateTime(createdItem.created_at)}}</span></div><div class="movement-amount"><b>+{{displayNumber(createdItem.initial_quantity)}} {{createdItem.unit}}</b><span>начальный остаток</span></div></div>}
                </div>}
              </div>
              <footer><button type="button" class="remove-item" (click)="removeItem(item)" [disabled]="busyId()===item.id">Удалить позицию</button></footer>
            </section>
          </div>
        }
        }
      </section>
    </main>
  `,
  styles: [`
    .inventory-view{display:flex;gap:8px;margin-top:14px;flex-wrap:wrap}
    .toolbar{display:flex;align-items:end;gap:9px;margin:18px 0 0;padding:14px;border:1px solid #e4e7ec;border-radius:16px;background:#fff;box-shadow:0 5px 20px #18213a07;flex-wrap:wrap}.toolbar label{width:min(260px,100%);color:#667085;font-size:10px;font-weight:800}.toolbar .search-filter{flex:1 1 260px}.toolbar .club-filter,.toolbar .category-filter{flex:0 1 190px}.toolbar input,.toolbar select{margin-top:5px;background:#f9fafb}.secondary{border:1px solid #d7dce5;background:#fff;box-shadow:none;color:#344054}.clear-filters{border:0;background:transparent;box-shadow:none;color:#667085;padding-inline:8px}.clear-filters:hover{box-shadow:none;color:#344054}.export{background:#101828}
    .new-item{grid-template-columns:repeat(3,minmax(0,1fr))!important}.form-heading{grid-column:1/-1;display:grid;gap:4px}.form-heading b{font-size:18px}.form-heading span{color:var(--muted);font-size:12px}.notes{grid-column:span 2}.save{min-height:42px;align-self:end}
    .summary{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:11px;margin:16px 0 24px}.summary article{display:flex;align-items:center;gap:12px;padding:15px 17px;border:1px solid var(--line);border-radius:14px;background:#fff}.summary article>i{display:grid;width:36px;height:36px;flex:none;place-items:center;border-radius:10px;background:#eef0ff;color:#565ed9;font-style:normal;font-weight:900}.summary span{display:block;color:var(--muted);font-size:10px}.summary b{display:block;margin-top:3px;font-size:23px}.summary .warning{border-color:#f4c7a4;background:#fffaf5}.summary .warning>i{background:#fff0e3;color:#c04f18}.summary .warning b{color:#c04f18}
    .category-groups{display:grid;gap:28px}.category-group{min-width:0}.category-heading{display:flex;align-items:center;justify-content:space-between;margin:0 2px 11px;padding-bottom:8px;border-bottom:1px solid #e8ebf0}.category-heading h3{margin:0;font-size:16px}.category-heading span{color:#8b94a5;font-size:9px;font-weight:800}.inventory-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.inventory-list>article{padding:17px;border:1px solid var(--line);border-radius:15px;background:#fff;box-shadow:0 6px 20px #19213a07;transition:border-color .18s,box-shadow .18s}.inventory-list>article:hover{border-color:#cfd5df;box-shadow:0 10px 25px #19213a0c}.inventory-list>article.low{border-color:#efbf99;background:linear-gradient(145deg,#fffaf6,#fff);box-shadow:0 8px 24px #d3601710}
    .item-main{display:flex;align-items:start;justify-content:space-between;gap:14px}.item-title{min-width:0}.item-title h3{margin:1px 0 7px;font-size:16px}.item-title p{display:flex;align-items:center;gap:7px;margin:0;color:var(--muted);font-size:10px;overflow-wrap:anywhere}.location-pill{flex:none;padding:4px 7px;border-radius:6px;background:#f0f2f6;color:#596579;font-weight:800}.item-head-actions{display:flex;align-items:center;gap:7px}.status{flex:0 0 auto;padding:6px 8px;border-radius:999px;background:#fff0e5;color:#b54708;font-size:8px;font-weight:900}.status.ok{background:#eaf8f1;color:#087443}.item-menu{width:32px;height:29px;padding:0;border:1px solid #dfe3ea;background:#fff;box-shadow:none;color:#667085;font-size:12px;letter-spacing:1px}.item-menu:hover{transform:none;background:#f5f7fa;box-shadow:none}
    .stock{display:grid;grid-template-columns:1fr auto;gap:5px 18px;align-items:end;margin:16px 0;padding:14px;border-radius:12px;background:#f6f7f9}.stock small{display:block;color:var(--muted);font-size:9px}.stock strong{display:block;margin-top:2px;font-size:27px;line-height:1}.stock em{font-size:10px;font-style:normal;font-weight:700}.minimum-stock{text-align:right}.minimum-stock b{display:block;margin-top:3px;color:#667085;font-size:12px}.stock-track{grid-column:1/-1;height:5px;margin-top:7px;overflow:hidden;border-radius:999px;background:#e1e5eb}.stock-track i{display:block;height:100%;border-radius:inherit;background:#3bc486;transition:width .25s}.stock-track i.low{background:#ed873d}
    .item-actions{display:grid;grid-template-columns:auto 1fr 1fr;gap:7px}.item-actions>button{min-width:0;padding:9px 7px;font-size:10px}.quick-adjust{display:grid;grid-template-columns:31px auto 31px;align-items:center;overflow:hidden;border:1px solid #d7dce5;border-radius:9px;background:#fff}.quick-adjust span{padding:0 5px;color:#98a2b3;font-size:8px;font-weight:800;white-space:nowrap}.quick{height:100%;padding:0;border:0;border-radius:0;background:#fff;box-shadow:none;color:#344054;font-size:17px}.quick:hover:not(:disabled){background:#f1f3f6;box-shadow:none;transform:none}.quick.minus{color:#b42336}.quick.plus{color:#087443}
    .item-modal-backdrop{position:fixed;z-index:2500;inset:0;display:grid;place-items:center;padding:20px;background:#101828a6;backdrop-filter:blur(4px)}.item-modal{width:min(650px,100%);max-height:calc(100vh - 40px);overflow:auto;padding:0;border-radius:20px;background:#fff;box-shadow:0 30px 90px #10182855}.item-modal>header{display:flex;align-items:start;justify-content:space-between;padding:22px 24px;border-bottom:1px solid #eaecf0}.item-modal header small{color:var(--primary);font-size:10px;font-weight:800;text-transform:uppercase}.item-modal header h3{margin:5px 0 3px;font-size:22px}.item-modal header p{margin:0;color:var(--muted);font-size:11px}.modal-close{width:36px;height:36px;padding:0;background:#f2f4f7;box-shadow:none;color:#475467;font-size:22px}.item-settings{display:grid;grid-template-columns:1fr 1fr;gap:12px;padding:20px 24px;border-bottom:1px solid #eaecf0}.item-settings label{display:grid;gap:6px;color:#475467;font-size:11px;font-weight:700}.item-settings button{grid-column:1/-1;justify-self:end}.modal-history{padding:20px 24px}.modal-history h4{margin:0 0 8px}.history-state{margin:0;padding:18px 4px;color:var(--muted);text-align:center}.movement-list{display:grid}.movement{display:grid;grid-template-columns:30px minmax(0,1fr) auto;gap:10px;align-items:start;padding:13px 0;border-bottom:1px solid #e8ebf0}.movement:last-child{border-bottom:0}.movement>i{display:grid;place-items:center;width:27px;height:27px;border-radius:50%;background:#eef1f6;color:#667085;font-style:normal;font-weight:900}.movement.incoming>i{background:#dcfae6;color:#087443}.movement.outgoing>i{background:#fff0e5;color:#b54708}.movement strong,.movement span,.movement small{display:block}.movement strong{font-size:11px}.movement span{margin-top:4px;color:#7a8495;font-size:9px}.movement small{margin-top:5px;color:#9a6700;font-size:8px}.movement-amount{text-align:right}.movement-amount b{font-size:12px;white-space:nowrap}.incoming .movement-amount b{color:#087443}.outgoing .movement-amount b{color:#b54708}.movement.created>i{background:#eef0ff;color:#4f46e5;font-size:9px}.item-modal>footer{display:flex;justify-content:flex-end;padding:15px 24px;border-top:1px solid #eaecf0}.item-modal .remove-item{border:0;background:transparent;box-shadow:none;color:#b42336}
    @media(max-width:1100px){.inventory-list{grid-template-columns:1fr}.new-item{grid-template-columns:repeat(2,minmax(0,1fr))!important}.notes{grid-column:1/-1}}
    @media(max-width:760px){section{padding-bottom:105px!important}.toolbar{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:14px;padding:11px}.toolbar label,.toolbar .club-filter,.toolbar .category-filter,.toolbar .search-filter{width:100%;min-width:0}.toolbar .club-filter{grid-column:1;grid-row:1}.toolbar .category-filter{grid-column:2;grid-row:1}.toolbar .search-filter{grid-column:1/-1;grid-row:2}.toolbar .secondary{grid-column:1;grid-row:3}.toolbar .export{grid-column:2;grid-row:3}.toolbar .clear-filters{grid-column:1/-1;grid-row:3}.toolbar .clear-filters~.secondary,.toolbar .clear-filters~.export{grid-row:4}.toolbar label{gap:4px;font-size:10px}.toolbar input,.toolbar select{min-height:40px!important}.toolbar button{width:100%;min-height:40px}.toolbar .clear-filters{padding-inline:4px}.new-item{grid-template-columns:1fr!important;padding:16px!important}.new-item>*{grid-column:1!important}.summary{grid-template-columns:repeat(3,minmax(0,1fr));gap:7px}.summary article{padding:11px 9px}.summary article>i{display:none}.summary b{font-size:20px}.inventory-list>article{padding:15px}.item-main{display:flex}.item-head-actions{align-items:flex-end;flex-direction:column-reverse}.item-title p{align-items:flex-start;flex-direction:column}.item-actions{grid-template-columns:1fr 1fr}.quick-adjust{grid-column:1/-1;height:38px}.item-modal-backdrop{padding:10px}.item-settings{grid-template-columns:1fr}.item-settings>*{grid-column:1!important}.item-settings button{width:100%}.movement{grid-template-columns:28px minmax(0,1fr)}.movement-amount{grid-column:2;text-align:left}.movement-amount span{display:inline;margin-left:6px}}
    @media(max-width:390px){.summary{grid-template-columns:1fr}.summary article{display:flex;align-items:center;justify-content:space-between}.summary b{margin:0}}
  `],
})
export class InventoryComponent {
  private http = inject(HttpClient);
  private route = inject(ActivatedRoute);
  private scope = inject(LocationScopeService);
  private queryParams = toSignal(this.route.queryParamMap, { initialValue: this.route.snapshot.queryParamMap });
  private stockGeneration = 0;
  electronicsOpen = signal(Boolean(this.queryParams().get("locationId")));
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
  menuItem = signal<InventoryItem | null>(null);
  menuGameId = "";
  menuMinimum: number | string = 0;
  games=signal<Game[]>([]);
  error = signal("");
  categories = ["Магниты", "Батарейки", "Крепёж", "Электроника", "Одноразовые расходники", "Другое"];
  units = ["шт.", "уп.", "м", "л", "кг"];
  draft = { name: "", category: "Магниты", locationId: "", unit: "шт.", quantity: 0, minimumQuantity: 10, notes: "",gameId:"" };

  categoryOptions = computed(() => [...new Set(this.items().map(item => item.category).filter(Boolean))].sort((a, b) => this.compareCategories(a, b)));
  filtersActive = computed(() => Boolean(this.search().trim() || this.categoryFilter()));
  filteredItems = computed(() => {
    const query = this.search().trim().toLocaleLowerCase("ru-RU");
    const category = this.categoryFilter();
    return this.items()
      .filter(item => (!category || item.category === category) && (!query || item.name.toLocaleLowerCase("ru-RU").includes(query)))
      .sort((a, b) => this.compareCategories(a.category, b.category) || a.name.localeCompare(b.name, "ru-RU", { numeric: true }) || a.location_name.localeCompare(b.location_name, "ru-RU"));
  });
  categoryGroups = computed(() => {
    const groups = new Map<string, InventoryItem[]>();
    for (const item of this.filteredItems()) {
      const category = item.category || "Без категории";
      const existing = groups.get(category);
      if (existing) existing.push(item);
      else groups.set(category, [item]);
    }
    return [...groups.entries()].map(([category, items]) => ({ category, items }));
  });
  lowStockCount = computed(() => this.filteredItems().filter((item) => item.low_stock).length);
  magnetQuantity = computed(() => this.displayNumber(this.filteredItems().filter((item) => /магнит/i.test(item.category)).reduce((total, item) => total + this.number(item.quantity), 0)));

  constructor() {
    effect(() => {
      if (this.requestedZoneId()) this.electronicsOpen.set(true);
    });
    effect(() => {
      if (!this.scope.ready()) return;
      this.draft.locationId = this.locationId();
      this.items.set([]);
      this.menuItem.set(null);
      this.historyItemId.set("");
      if (this.electronicsOpen()) {
        this.stockGeneration++;
        this.loading.set(false);
      } else {
        this.load();
      }
    });
    this.http.get<Game[]>("/api/games").subscribe({next:games=>this.games.set(games)});
  }

  number(value: number | string) { return Number(value) || 0; }
  gamesForLocation(locationId:string){return this.games().filter(game=>game.location_id===locationId).sort((a,b)=>a.name.localeCompare(b.name,"ru"))}
  abs(value: number | string) { return Math.abs(this.number(value)); }
  stockPercent(item:InventoryItem) {
    const target=Math.max(this.number(item.minimum_quantity)*2,1);
    return Math.min(100,Math.max(3,this.number(item.quantity)/target*100));
  }
  displayNumber(value: number | string) { return new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(this.number(value)); }
  formatDate(value: string) { return new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(value)); }
  formatDateTime(value: string) { return new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(value)); }
  compareCategories(a: string, b: string) {
    const aIndex = this.categories.indexOf(a);
    const bIndex = this.categories.indexOf(b);
    return (aIndex < 0 ? Number.MAX_SAFE_INTEGER : aIndex) - (bIndex < 0 ? Number.MAX_SAFE_INTEGER : bIndex)
      || a.localeCompare(b, "ru-RU", { numeric: true });
  }

  clearFilters() {
    this.search.set("");
    this.categoryFilter.set("");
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
    if (!this.draft.name.trim() || !this.draft.locationId) { this.error.set("Укажите название и клуб."); return; }
    this.saving.set(true);
    this.error.set("");
    const payload={...this.draft,gameId:this.draft.category==="Магниты"&&this.draft.gameId?this.draft.gameId:null};
    this.http.post("/api/inventory", payload).subscribe({
      next: () => {
        const locationId = this.draft.locationId;
        this.draft = { name: "", category: "Магниты", locationId, unit: "шт.", quantity: 0, minimumQuantity: 10, notes: "",gameId:"" };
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
      next: () => { this.busyId.set(""); this.load(); if (this.historyItemId() === item.id) this.loadHistory(item); },
      error: ({ error }) => {
        this.busyId.set("");
        this.error.set(error?.error === "INSUFFICIENT_STOCK" ? "Нельзя списать больше, чем есть в наличии." : "Не удалось изменить остаток.");
      },
    });
  }

  customAdjust(item: InventoryItem, direction: 1 | -1) {
    const raw = prompt(direction > 0 ? `Сколько ${item.unit} добавить?` : `Сколько ${item.unit} списать?`, "1");
    if (raw === null) return;
    const amount = Number(raw.replace(",", "."));
    if (!Number.isFinite(amount) || amount <= 0) { alert("Введите положительное число."); return; }
    const reason = prompt(direction > 0 ? "Причина прихода:" : "Причина списания:", direction > 0 ? "Поставка" : "Использовано")?.trim();
    if (!reason) return;
    this.adjust(item, amount * direction, reason);
  }

  changeMinimum(item: InventoryItem) {
    const raw = prompt(`Минимальный остаток для «${item.name}»:`, String(this.number(item.minimum_quantity)));
    if (raw === null) return;
    const minimumQuantity = Number(raw.replace(",", "."));
    if (!Number.isFinite(minimumQuantity) || minimumQuantity < 0) { alert("Введите число не меньше нуля."); return; }
    this.busyId.set(item.id);
    this.error.set("");
    this.http.patch(`/api/inventory/${item.id}`, { minimumQuantity }).subscribe({
      next: () => { this.busyId.set(""); this.load(); },
      error: () => { this.busyId.set(""); this.error.set("Не удалось изменить минимальный остаток."); },
    });
  }
  changeGame(item:InventoryItem,gameId:string){this.busyId.set(item.id);this.http.patch(`/api/inventory/${item.id}`,{gameId:gameId||null}).subscribe({next:()=>{this.busyId.set("");this.load()},error:()=>{this.busyId.set("");this.error.set("Не удалось привязать магнит к игре.")}})}

  openItemMenu(item:InventoryItem){this.menuItem.set(item);this.menuGameId=item.game_id||"";this.menuMinimum=this.number(item.minimum_quantity);this.historyItemId.set(item.id);this.loadHistory(item)}
  closeItemMenu(){if(this.busyId())return;this.menuItem.set(null);this.historyItemId.set("")}
  saveItemSettings(item:InventoryItem){
    const minimumQuantity=Number(String(this.menuMinimum).replace(",","."));
    if(!Number.isFinite(minimumQuantity)||minimumQuantity<0){this.historyError.set("Минимальный остаток должен быть не меньше нуля.");return}
    const payload:{minimumQuantity:number;gameId?:string|null}={minimumQuantity};
    if(item.category==="Магниты")payload.gameId=this.menuGameId||null;
    this.busyId.set(item.id);this.historyError.set("");
    this.http.patch(`/api/inventory/${item.id}`,payload).subscribe({next:()=>{this.busyId.set("");this.menuItem.set(null);this.historyItemId.set("");this.load()},error:()=>{this.busyId.set("");this.historyError.set("Не удалось сохранить изменения.")}})
  }

  removeItem(item: InventoryItem) {
    if (!confirm(`Удалить позицию «${item.name}»? Она исчезнет из инвентаря, но история операций сохранится.`)) return;
    this.busyId.set(item.id);
    this.error.set("");
    this.http.delete(`/api/inventory/${item.id}`).subscribe({
      next: () => {
        this.busyId.set("");
        if (this.historyItemId() === item.id) this.historyItemId.set("");
        if (this.menuItem()?.id === item.id) this.menuItem.set(null);
        this.load();
      },
      error: () => { this.busyId.set(""); this.error.set("Не удалось удалить позицию."); },
    });
  }

  toggleHistory(item: InventoryItem) {
    if (this.historyItemId() === item.id) {
      this.historyItemId.set("");
      return;
    }
    this.historyItemId.set(item.id);
    this.loadHistory(item);
  }

  loadHistory(item: InventoryItem) {
    this.historyLoading.set(true);
    this.historyError.set("");
    this.http.get<{ item: InventoryHistoryItem; movements: InventoryMovement[] }>(`/api/inventory/${item.id}/movements`).subscribe({
      next: (response) => {
        this.historyItem.set(response.item);
        this.historyMovements.set(response.movements);
        this.historyLoading.set(false);
      },
      error: () => {
        this.historyLoading.set(false);
        this.historyError.set("Не удалось загрузить историю операций.");
      },
    });
  }
}
