import { LocationScopeService } from "../../core/location-scope.service";
import { Component, DestroyRef, inject, signal } from "@angular/core";
import { HttpClient } from "@angular/common/http";
import { RouterLink } from "@angular/router";
import { FormsModule } from "@angular/forms";
import { firstValueFrom } from "rxjs";

type Location={
  id:string;
  external_id:string|null;
  name:string;
  timezone:string;
  address:string|null;
};
type ClubContact={
  id:string;
  phone:string|null;
  email:string|null;
};
type Zone = { id:string; name:string; kind:"VR"|"REAL" };
type ZoneList = { zones:Zone[]; state:"loading"|"ready"|"error" };

@Component({
  selector:"app-locations",
  standalone:true,
  imports:[RouterLink,FormsModule],
  template:`
  <main>
    <aside><h1>Q <span>QUESTCONTROL</span></h1><nav><a routerLink="/">Обзор</a><a routerLink="/bookings">Бронирования</a><a class="sessions-nav" routerLink="/sessions">Сессии</a><a class="active" routerLink="/locations">Локации</a><a routerLink="/rooms">Комнаты</a><a routerLink="/cameras">Камеры</a><a routerLink="/inventory">Инвентарь</a><a routerLink="/users">Пользователи</a></nav></aside>
    <section>
      <header><div><h2>Локации</h2><p>Зоны, оборудование и проверки</p></div><button class="secondary" (click)="load()" [disabled]="loading()">{{loading()?"Обновляем…":"↻ Обновить"}}</button></header>
      @if(error()){<p class="error">{{error()}}</p>}
      <div class="location-grid">
        @for(location of locations();track location.id){<article>
          <div class="location-head"><h3>{{location.name}}</h3><span class="timezone">{{location.timezone}}</span></div>
          <dl>
            <div><dt>Адрес</dt><dd>{{location.address||"Не указан"}}</dd></div>
            @if (contacts()[location.external_id || '']; as contact) {
              @if (contact.phone) { <div><dt>Телефон</dt><dd><a [href]="'tel:'+contact.phone">{{contact.phone}}</a></dd></div> }
              @if (contact.email) { <div><dt>Email</dt><dd><a [href]="'mailto:'+contact.email">{{contact.email}}</a></dd></div> }
            }
          </dl>
          <div class="card-actions">
            <a routerLink="/inventory" [queryParams]="{locationId:location.id}" [attr.aria-label]="'Инвентарь · '+location.name">Инвентарь</a>
            <a routerLink="/compliance" [queryParams]="{locationId:location.id}" [attr.aria-label]="'Аудиты · '+location.name">Аудиты</a>
            <a routerLink="/bookings" [queryParams]="{locationId:location.id}">Бронирования</a>
            <a routerLink="/rooms" [queryParams]="{locationId:location.id}">Зоны</a>
            <a routerLink="/cameras" [queryParams]="{locationId:location.id}">Камеры</a>
            @if (location.external_id) { <button class="secondary" (click)="openSettings(location)">Настройки</button> }
          </div>
          <div class="zones">
            <h4>Зоны</h4>
            @if (zoneLists()[location.id]; as list) {
              @switch (list.state) {
                @case ('loading') { <p>Загружаем зоны…</p> }
                @case ('error') { <p role="alert">Не удалось загрузить зоны. <button type="button" class="secondary retry" (click)="loadZones(location.id)">Повторить</button></p> }
                @case ('ready') {
                  <ul>
                    @for (zone of list.zones; track zone.id) {
                      <li>
                        <strong>{{zone.name}}</strong>
                        <div class="zone-actions">
                          <a routerLink="/inventory" [queryParams]="{locationId:location.id,zoneId:zone.id}" [attr.aria-label]="'Инвентарь · '+zone.name">Инвентарь</a>
                          <a routerLink="/compliance" [queryParams]="{locationId:location.id,zoneId:zone.id}" [attr.aria-label]="'Аудиты · '+zone.name">Аудиты</a>
                        </div>
                      </li>
                    } @empty { <li>В этой локации пока нет зон.</li> }
                  </ul>
                }
              }
            }
          </div>
        </article>}@empty{@if(!loading()&&!error()){<div class="empty"><b>Локаций пока нет</b><span>Нет доступных площадок QuestControl.</span></div>}}
      </div>
    </section>
  </main>
  @if(settingsLocation()){<div class="backdrop" (click)="closeSettings()"><section class="dialog" role="dialog" aria-modal="true" (click)="$event.stopPropagation()"><header><div><small>НАСТРОЙКИ ЛОКАЦИИ</small><h2>{{settingsLocation()!.name}}</h2><p>Запись завершённых игр в Google Sheets</p></div><button class="close" (click)="closeSettings()">×</button></header><div class="body"><label>URL веб-приложения<input type="url" [(ngModel)]="sheetsDraft.url" placeholder="https://script.google.com/macros/s/…/exec"></label><label>Секретный ключ<input type="password" [(ngModel)]="sheetsDraft.secret" [placeholder]="sheetsConfigured()?'Сохранён — оставьте пустым':'Введите ключ'"></label><p class="hint">Подключение применяется только к этой локации. Ключ хранится зашифрованно.</p>@if(settingsNotice()){<p class="settings-notice" [class.success]="settingsSuccess()">{{settingsNotice()}}</p>}<footer><button class="secondary" [disabled]="settingsBusy()" (click)="testSheets()">Проверить</button><button [disabled]="settingsBusy()" (click)="saveSheets()">{{settingsBusy()?'Сохраняем…':'Сохранить'}}</button></footer></div></section></div>}
  `,
  styles:[`
    .secondary{background:#eef1f6;color:#344054;box-shadow:none}
    .location-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin-top:24px}
    .location-grid article{padding:22px;background:#fff;border:1px solid var(--line);border-radius:16px;box-shadow:0 8px 24px #19213a08}
    .location-head{display:flex;justify-content:space-between;align-items:start;gap:16px}
    .location-head h3{margin:6px 0 20px;font-size:21px}
    .timezone{padding:7px 9px;border-radius:999px;background:#eef4ff;color:#3448a5;font-size:10px;font-weight:800}
    dl{display:grid;gap:12px;margin:0}dl div{display:grid;grid-template-columns:75px 1fr;gap:12px}dt{color:var(--muted)}dd{margin:0;overflow-wrap:anywhere}dd a{color:var(--ink);text-decoration:none}dd a:hover{color:var(--primary)}
    .card-actions,.zone-actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px 16px}.card-actions{margin-top:20px}.card-actions a,.zone-actions a{color:var(--primary);text-decoration:none;font-weight:700}.card-actions a:hover,.zone-actions a:hover{text-decoration:underline}.empty{grid-column:1/-1}
    .zones{margin-top:16px;padding-top:13px;border-top:1px solid var(--line)}.zones h4,.zones p{margin:0 0 8px}.zones ul{display:grid;gap:6px;padding:0;margin:0;list-style:none}.zones li{display:flex;align-items:center;justify-content:space-between;gap:8px 16px;flex-wrap:wrap;padding:10px 12px;border:1px solid var(--line);border-radius:9px}.zone-actions{font-size:13px}.retry{margin-left:5px}
    .backdrop{position:fixed;z-index:2000;inset:0;display:grid;place-items:center;padding:20px;background:#10182899}.dialog{width:min(620px,100%);overflow:hidden;border-radius:18px;background:#fff}.dialog>header{display:flex;justify-content:space-between;padding:22px;border-bottom:1px solid var(--line)}.dialog header h2{margin:4px 0}.dialog header p{margin:0;color:var(--muted)}.dialog small{color:var(--primary);font-weight:800;letter-spacing:.08em}.close{width:42px;height:42px;padding:0;border-radius:50%;background:#f2f4f7;color:#344054}.body{display:grid;gap:15px;padding:22px}.hint{margin:0;color:var(--muted)}.settings-notice{margin:0;padding:10px 12px;border-radius:10px;background:#fff1f2;color:#b42318}.settings-notice.success{background:#ecfdf3;color:#067647}.body footer{display:flex;justify-content:flex-end;gap:10px}
    @media(max-width:900px){.location-grid{grid-template-columns:1fr}}@media(max-width:600px){.location-grid article{padding:17px}.location-head{align-items:flex-start;flex-direction:column;gap:4px}.location-head h3{margin-bottom:4px}.timezone{margin-bottom:12px}dl div{grid-template-columns:1fr;gap:3px}.card-actions a,.zone-actions a{min-height:42px;display:inline-flex;align-items:center}}
  `]
})
export class LocationsComponent{
  private http=inject(HttpClient);
  private scope=inject(LocationScopeService);
  locations=signal<Location[]>([]);
  contacts=signal<Record<string, ClubContact>>({});
  zoneLists=signal<Record<string, ZoneList>>({});
  private generation=0;
  loading=signal(false);
  error=signal("");
  settingsLocation=signal<Location|null>(null);settingsBusy=signal(false);settingsNotice=signal("");settingsSuccess=signal(false);sheetsConfigured=signal(false);sheetsDraft={url:"",secret:""};
  constructor(){inject(DestroyRef).onDestroy(()=>this.generation++);this.load();}
  async load() {
    const generation = ++this.generation;
    this.loading.set(true);
    this.error.set("");
    try {
      const local = await firstValueFrom(this.http.get<Location[]>("/api/locations"));
      if (generation !== this.generation) return;
      this.locations.set(local);
      this.scope.refreshAvailableLocations(local);
      this.zoneLists.set({});
      for (const location of local) void this.loadZones(location.id, generation);
      // Time to Grow enriches the local hub and syncs any new provider locations.
      void this.loadClubContacts(generation);
    } catch {
      if (generation === this.generation) this.error.set("Не удалось загрузить локации QuestControl.");
    } finally {
      if (generation === this.generation) this.loading.set(false);
    }
  }

  private async loadClubContacts(generation: number) {
    try {
      const { data } = await firstValueFrom(this.http.get<{ data: ClubContact[] }>("/api/time-to-grow/clubs"));
      if (generation !== this.generation) return;
      this.contacts.set(Object.fromEntries(data.map(club => [club.id, club])));
      if (!data.length) return;
      const synced = await firstValueFrom(this.http.get<Location[]>("/api/locations"));
      if (generation !== this.generation) return;
      this.locations.set(synced);
      this.scope.refreshAvailableLocations(synced);
      for (const location of synced) {
        if (!this.zoneLists()[location.id]) void this.loadZones(location.id, generation);
      }
    } catch {
      // Local locations and zones are available even if the provider is unavailable.
    }
  }

  async loadZones(locationId: string, generation = this.generation) {
    this.zoneLists.update(lists => ({ ...lists, [locationId]: { state: "loading", zones: [] } }));
    try {
      const { zones } = await firstValueFrom(this.http.get<{ zones: Zone[] }>(`/api/locations/${encodeURIComponent(locationId)}/zones`));
      if (generation === this.generation) this.zoneLists.update(lists => ({ ...lists, [locationId]: { state: "ready", zones } }));
    } catch {
      if (generation === this.generation) this.zoneLists.update(lists => ({ ...lists, [locationId]: { state: "error", zones: [] } }));
    }
  }

  openSettings(location:Location){if(!location.external_id)return;this.settingsLocation.set(location);this.settingsNotice.set("");this.settingsSuccess.set(false);this.sheetsConfigured.set(false);this.sheetsDraft={url:"",secret:""};this.http.get<{configured:boolean;url:string}>(`/api/settings/google-sheets?clubId=${encodeURIComponent(location.external_id)}`).subscribe({next:value=>{if(this.settingsLocation()?.id!==location.id)return;this.sheetsConfigured.set(value.configured);this.sheetsDraft.url=value.url||"";if(value.configured){this.settingsNotice.set("Google Sheets подключён к этой локации.");this.settingsSuccess.set(true);}},error:()=>this.settingsNotice.set("Не удалось загрузить настройки локации.")});}
  closeSettings(){this.settingsLocation.set(null);}
  saveSheets(){const clubId=this.settingsLocation()?.external_id;if(!clubId||!this.sheetsDraft.url||(!this.sheetsDraft.secret&&!this.sheetsConfigured())){this.settingsNotice.set("Укажите URL и секретный ключ.");this.settingsSuccess.set(false);return;}this.settingsBusy.set(true);this.http.put("/api/settings/google-sheets",{clubId,...this.sheetsDraft}).subscribe({next:()=>{this.settingsBusy.set(false);this.sheetsConfigured.set(true);this.sheetsDraft.secret="";this.settingsNotice.set("Подключение сохранено для этой локации.");this.settingsSuccess.set(true);},error:()=>{this.settingsBusy.set(false);this.settingsNotice.set("Не удалось сохранить подключение.");this.settingsSuccess.set(false);}});}
  testSheets(){const clubId=this.settingsLocation()?.external_id;if(!clubId)return;this.settingsBusy.set(true);this.http.post("/api/settings/google-sheets/test",{clubId}).subscribe({next:()=>{this.settingsBusy.set(false);this.settingsNotice.set("Google Sheets отвечает — всё работает.");this.settingsSuccess.set(true);},error:()=>{this.settingsBusy.set(false);this.settingsNotice.set("Google Sheets не ответил. Проверьте публикацию скрипта.");this.settingsSuccess.set(false);}});}
}
