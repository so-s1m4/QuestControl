import {Component, inject, signal} from "@angular/core";
import {FormsModule} from "@angular/forms";
import {HttpClient} from "@angular/common/http";
import {finalize} from "rxjs";

interface ArviStatus { configured:boolean; email:string; connected:boolean; }

@Component({
  selector:"app-arvi-settings", standalone:true, imports:[FormsModule],
  template:`
    @if(state(); as saved){
      <details name="integration">
        <summary><strong>ARVI<small>VR-станции · Санкт-Пёльтен</small></strong>
          <span [class.on]="saved.connected">{{ saved.connected ? 'Сессия сохранена' : saved.configured ? 'Нет активной сессии' : 'Не настроено' }}</span>
        </summary>
        <form #form="ngForm" (ngSubmit)="save()">
        <p>Автовход для просмотра VR-станций и отслеживания игр. Для управления через панель ARVI нужен отдельный вход.</p>
        <div class="fields">
          <label>Почта ARVI<input type="email" name="arviEmail" autocomplete="username" required email maxlength="254" [(ngModel)]="email" [disabled]="busy()"></label>
          <label>Пароль ARVI<input type="password" name="arviPassword" autocomplete="current-password" required maxlength="512" [(ngModel)]="password" [disabled]="busy()" [placeholder]="saved.configured ? 'Введите для замены' : ''"></label>
        </div>
        <footer>
          <button type="submit" [disabled]="busy() || !form.valid">{{busy() ? 'Подождите…' : 'Проверить и сохранить'}}</button>
          @if(saved.configured){<button class="secondary" type="button" [disabled]="busy()" (click)="remove()">Отключить автовход</button>}
        </footer>
        @if(message()){<p role="status">{{message()}}</p>}
        </form>
      </details>
    } @else if(message()){<p role="alert">{{message()}}</p>}
  `,
  styles:[`
    :host{display:block;color:var(--qc-ink,inherit)}
    :host:empty{display:none}
    details{overflow:hidden;border:1px solid var(--qc-line,#444);border-radius:16px;background:var(--qc-surface,transparent)}
    form{padding:0 20px 20px}
    summary{list-style:none;padding:17px 20px;cursor:pointer}
    summary::-webkit-details-marker{display:none}
    summary strong{margin-right:auto}
    summary small{display:block;color:var(--qc-muted);font-size:13px;font-weight:500;margin-top:3px}
    summary span{font-size:12px;font-weight:650;padding:5px 9px;border-radius:20px;background:var(--qc-control)}
    summary:after{content:"";width:7px;height:7px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(45deg)}
    details[open] summary:after{transform:rotate(225deg)}
    summary,footer{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
    summary{font-size:16px}
    p,span{font-size:14px;color:var(--qc-muted,#888)}.on:before{content:"";display:inline-block;width:7px;height:7px;background:#38b77d;border-radius:50%;margin-right:7px}
    .fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));gap:14px}
    label{display:grid;gap:6px;font-size:14px;min-width:0}
    input,button{box-sizing:border-box;font:inherit;color:inherit;padding:10px 12px;border:1px solid var(--qc-line,#555);border-radius:9px;background:var(--qc-control,transparent);min-width:0}
    footer{margin-top:16px}button{font-size:14px;font-weight:600;cursor:pointer}.secondary{background:transparent}button:disabled{opacity:.5;cursor:default}
  `]
})
export class ArviSettingsComponent {
  private http=inject(HttpClient);
  private url="/api/settings/arvi";
  state=signal<ArviStatus|null>(null);
  busy=signal(false);
  message=signal("");
  email="";
  password="";

  constructor(){
    this.http.get<ArviStatus>(this.url).subscribe({
      next:data=>{this.email=data.email;this.state.set(data);},
      error:e=>{if(e.status!==403)this.message.set("Не удалось загрузить настройки ARVI.");}
    });
  }
  save(){
    if(!this.busy() && this.password)this.update(false);
  }
  remove(){
    if(!this.busy() && confirm("Удалить сохранённые данные входа ARVI для всей локации?"))this.update(true);
  }
  private update(remove:boolean){
    this.busy.set(true);
    this.message.set("");
    const request=remove ? this.http.delete<ArviStatus>(this.url)
      : this.http.put<ArviStatus>(this.url,{email:this.email.trim(),password:this.password});
    this.password="";
    request.pipe(finalize(()=>this.busy.set(false))).subscribe({
      next:data=>{
        this.email=data.email;
        this.state.set(data);
        this.message.set(remove?"Автовход отключён.":"Вход проверен. Автовход включён.");
      },
      error:e=>this.message.set(e.status===422?"ARVI отклонил вход. Проверьте почту и пароль.":
        e.status===400?"Проверьте почту и пароль.":"Не удалось обновить настройки ARVI. Попробуйте позже.")
    });
  }
}
