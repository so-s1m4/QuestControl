import { Component, DestroyRef, inject, signal } from "@angular/core";
import { HttpClient, HttpErrorResponse } from "@angular/common/http";
import { RouterLink } from "@angular/router";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { timer } from "rxjs";

interface PowerState {
  plug:boolean|null;
  usb:boolean|null;
  active:boolean;
  automatic:boolean;
  idleSince:string|null;
  error?:string;
}

@Component({
  standalone:true,imports:[RouterLink],
  template:`
    <main><aside><h1>Q <span>QUESTCONTROL</span></h1><nav>
      <a routerLink="/">Обзор</a><a routerLink="/krampus">Управление игрой</a>
      <a routerLink="/krampus/power" aria-current="page">Питание комнаты</a>
    </nav></aside><section>
      <header><div><h2>Krampus House</h2></div></header><nav class="room-tabs" aria-label="Разделы комнаты"><a routerLink="/krampus">Управление игрой</a><a routerLink="/krampus/power" aria-current="page">Питание комнаты</a></nav>
      @if (message()) { <p role="status">{{message()}}</p> }
      @if (state();as s) {
        <div class="power-grid"><article><h3>{{s.plug === false && s.usb === false ? 'Комната спит' : s.plug && s.usb ? 'Питание включено' : s.usb === null && s.plug === null ? 'Состояние питания неизвестно' : s.usb === null ? 'Нет данных о питании Arduino' : s.plug === null ? 'Нет данных о питании реквизита' : 'Питание включено частично'}}</h3>
          @if(s.plug===false && s.usb===false){<p>Raspberry Pi остаётся под питанием в режиме сна.</p>}<dl><dt>Реквизит и игровой свет · LSC</dt><dd>{{label(s.plug)}}</dd>
          <dt>Arduino · питание USB</dt><dd>{{label(s.usb)}}</dd>
          <dt>Агент Raspberry Pi</dt><dd>{{s.usb!=null || s.plug!=null ? "Ответ получен" : "Нет подтверждения"}}</dd></dl>
          @if(s.error){<p role="alert">{{s.error}} {{lastConfirmed()}}</p>}
          @if(s.active){<p>Идёт игровая сессия. Сон доступен после завершения.</p>}
          <div class="actions">
            @if(s.usb===null || s.plug===null){<button (click)="refresh()" [disabled]="busy()">Обновить статус</button>}
            @if(s.plug!==false || s.usb!==false){<button (click)="change('sleep')" [disabled]="busy() || s.active || !!s.error || (s.plug===false && s.usb===false)">Перевести в сон</button>}
            @if(!s.plug || !s.usb){<button (click)="change('wake')" [disabled]="busy() || !!s.error || (s.plug && s.usb)">Разбудить комнату</button>}
          </div>
        </article>
        <article><h3>Автоматический сон</h3>
          <label><input type="checkbox" [checked]="s.automatic" [disabled]="busy()" (change)="automatic(!s.automatic)"> Через два часа простоя</label>
          @if(s.automatic){<p>{{s.idleSince ? 'Сон ожидается в ' + due(s.idleSince) : 'Ожидание подтверждённого простоя'}}</p>}
        </article></div>
      } @else if (readFailed()) {<p role="alert">Не удалось прочитать состояние питания. {{lastConfirmed()}}</p><button (click)="refresh()">Повторить</button>} @else {<p>Получаем состояние комнаты…</p>}
    </section></main>`,
  styleUrls:["./room-tabs.css"],
  styles:[`.power-grid{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,1fr);align-items:start;gap:16px}.power-grid article{margin:0}.power-grid dl{padding-block:16px;border-block:1px solid var(--line)}.power-grid dd{margin:0}.power-grid input{width:20px;height:20px}.power-grid h3{font-size:22px}@media(max-width:850px){.power-grid{grid-template-columns:minmax(0,1fr)}}article{margin:18px 0;padding:24px;border:1px solid var(--line);border-radius:16px;background:var(--surface)}h3{margin-top:0}dl{display:grid;grid-template-columns:1fr auto;gap:14px}dd{font-weight:700}.actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:24px}button{padding:10px 16px;border:1px solid var(--line);border-radius:8px;cursor:pointer}button:disabled{opacity:.55;cursor:default}p[role=alert]{color:var(--danger)}label{display:flex;gap:10px;align-items:center}@media(max-width:600px){article{padding:16px}.actions button{flex:1 1 100%;min-height:44px}.power-grid h3{font-size:19px}.power-grid dd{text-align:right}}`]
})
export class KrampusPowerComponent {
  private http=inject(HttpClient);
  private destroy=inject(DestroyRef);
  private readonly url="/api/rooms/e0b682df-0692-43d7-b8ab-c0495c92b1bb/krampus-power";
  state=signal<PowerState|null>(null);
  busy=signal(false);
  message=signal("");
  readFailed=signal(false);
  lastConfirmed=signal("");
  private reading=false;
  private revision=0;
  constructor(){timer(0,20000).pipe(takeUntilDestroyed()).subscribe(()=>this.refresh());}
  label(v:boolean|null){return v===true?"Включено":v===false?"Выключено":"Нет данных";}
  due(v:string){return new Date(Date.parse(v)+7200000).toLocaleTimeString("ru",{hour:"2-digit",minute:"2-digit"});}
  refresh(){
    if(this.busy()||this.reading)return;
    const rev=this.revision;
    this.reading=true;
    this.http.get<PowerState>(this.url).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next:s=>{this.reading=false;if(rev===this.revision){this.readFailed.set(false);this.state.set(s);if(!s.error)this.lastConfirmed.set("Последнее подтверждение · "+new Date().toLocaleTimeString("ru"));}else this.refresh();},
      error:()=>{this.reading=false;if(rev===this.revision){this.state.set(null);this.readFailed.set(true);}}
    });
  }
  change(action:"sleep"|"wake"){
    if(!confirm(action==="sleep"?"Выключить реквизит, игровой свет и USB-питание Arduino?":"Подать питание на реквизит и Arduino?"))return;
    this.send(action,{});
  }
  automatic(enabled:boolean){this.send("automatic",{enabled});}
  private send(action:string,body:object){
    if(this.busy())return;
    this.revision++;this.busy.set(true);this.message.set("Выполняется…");
    this.http.post(this.url+"/"+action,body).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next:()=>{this.message.set("Готово");this.busy.set(false);this.refresh();},
      error:(e:HttpErrorResponse)=>{this.message.set(e.error?.error||"Не удалось подтвердить результат");this.busy.set(false);this.refresh();}
    });
  }
}
