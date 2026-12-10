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
      <header><div><a routerLink="/krampus">Krampus House</a><h2>Питание комнаты</h2></div></header>
      @if (message()) { <p role="status">{{message()}}</p> }
      @if (state();as s) {
        <article><h3>{{s.plug === false && s.usb === false ? 'Комната спит' : s.plug && s.usb ? 'Питание включено' : 'Состояние питания'}}</h3>
          <dl><dt>Реквизит и игровой свет · LSC</dt><dd>{{label(s.plug)}}</dd>
          <dt>Arduino · питание USB</dt><dd>{{label(s.usb)}}</dd></dl>
          @if(s.error){<p role="alert">{{s.error}}</p>}
          @if(s.active){<p>Идёт игровая сессия. Сон доступен после завершения.</p>}
          <div class="actions">
            <button (click)="change('sleep')" [disabled]="busy() || s.active || !!s.error || (s.plug===false && s.usb===false)">Перевести в сон</button>
            <button (click)="change('wake')" [disabled]="busy() || !!s.error || (s.plug && s.usb)">Разбудить комнату</button>
          </div>
        </article>
        <article><h3>Автоматический сон</h3>
          <label><input type="checkbox" [checked]="s.automatic" [disabled]="busy()" (change)="automatic(!s.automatic)"> Через два часа простоя</label>
          @if(s.automatic){<p>{{s.idleSince ? 'Сон ожидается в ' + due(s.idleSince) : 'Ожидание подтверждённого простоя'}}</p>}
        </article>
      } @else {<p>Получаем состояние комнаты…</p>}
    </section></main>`,
  styles:[`section{max-width:1000px}article{margin:18px 0;padding:24px;border:1px solid var(--line);border-radius:16px;background:var(--surface)}h3{margin-top:0}dl{display:grid;grid-template-columns:1fr auto;gap:14px}dd{font-weight:700}.actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:24px}button{padding:10px 16px;border:1px solid var(--line);border-radius:8px;cursor:pointer}button:disabled{opacity:.55;cursor:default}p[role=alert]{color:var(--danger)}label{display:flex;gap:10px;align-items:center}`]
})
export class KrampusPowerComponent {
  private http=inject(HttpClient);
  private destroy=inject(DestroyRef);
  private readonly url="/api/rooms/e0b682df-0692-43d7-b8ab-c0495c92b1bb/krampus-power";
  state=signal<PowerState|null>(null);
  busy=signal(false);
  message=signal("");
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
      next:s=>{this.reading=false;if(rev===this.revision)this.state.set(s);else this.refresh();},
      error:()=>{this.reading=false;if(rev===this.revision){this.state.set(null);this.message.set("Не удалось прочитать состояние питания.");}}
    });
  }
  change(action:"sleep"|"wake"){
    if(!confirm(action==="sleep"?"Отключить питание реквизита и USB-портов Arduino?":"Подать питание на реквизит и Arduino?"))return;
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
