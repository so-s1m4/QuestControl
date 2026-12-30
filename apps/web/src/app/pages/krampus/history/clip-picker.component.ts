import { Component, computed, input, model, signal } from "@angular/core";
import { Clip, Moment, Replay, clock } from "./models";
import { Footage, MomentPlayerComponent, views } from "./moment-player.component";
import { clipKey } from "./clip-trim.component";

@Component({
  selector:"app-clip-picker",standalone:true,imports:[MomentPlayerComponent],
  template:`
    <h3>Видеомоменты <small>{{clips().length}} / 12</small></h3>
    @if(footage().pending){<p role="status">Камеры дописывают последние секунды. Список обновится автоматически.</p>}
    @if(videoError()){<p role="alert">Не удалось загрузить список записей.</p>}
    @else if(current();as event){
      <p>Выберите событие и сравните обе камеры. Проверьте, что в кадре только ваша команда и нет решений загадок.</p>
      <div class="select">
        <select aria-label="Событие для видео" (change)="selected.set(+$any($event.target).value)">
          @for(e of options();track e.videoSecond){
            <option [value]="e.videoSecond" [selected]="e===event">{{clock(e.at)}} · {{e.label.slice(0,75)}}</option>
          }
        </select>
        <button type="button" class="open" (click)="player.open(event)">Смотреть и обрезать</button>
      </div>
    }@else if(!footage().pending){<p>Для этой игры нет доступных видео.</p>}
    @if(clips().length){
      <p>В подборке · без звука · 7 дней с момента записи</p>
      @for(c of clips();track key(c)){
        <div class="row chosen">
          <strong>{{describe(c)}} <small> · {{c.to-c.from}} с</small></strong>
          @if(findEvent(c);as event){
            <button type="button" (click)="player.open(event,c)" [attr.aria-label]="'Изменить '+describe(c)">Изменить</button>
          }@else{<small>Недоступно</small>}
          <button type="button" (click)="remove(c)" [attr.aria-label]="'Убрать '+describe(c)">Убрать</button>
        </div>
      }
    }
    <app-krampus-moment-player #player [sessionId]="sessionId()" [footage]="footage()"
      [videoWindow]="game().videoWindow" [clips]="clips()" (picked)="clips.set($event)"/>
  `,
  styles:[`
    :host{display:block;min-width:0;margin-top:22px;border-top:1px solid var(--qc-line);padding-top:18px}
    h3,.row,.select{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
    h3{margin:0;font-size:18px}
    small,p{font-size:13px;line-height:1.55;color:var(--qc-muted)}
    select,button{border:1px solid var(--qc-line);border-radius:9px;min-height:42px;padding:8px 10px;font-size:13px}
    select{min-width:0;flex:4 1 270px;width:100%}
    .open{flex:1 0 auto;--qc-control:#34302a;--qc-ink:#fff8e9;--qc-hover:#474138}
    .chosen{border-top:1px solid var(--qc-line);padding:5px 0;font-size:14px}
    .chosen strong{margin-right:auto;font-variant-numeric:tabular-nums}
    .chosen button{--qc-control:transparent;border:none;text-align:left;padding-inline:4px}
    .chosen button:last-child{--qc-ink:#bf4742}
    @media(max-width:500px){.chosen strong{width:100%}.chosen{justify-content:flex-start;gap:0 12px}}
  `]
})
export class ClipPickerComponent {
  game=input.required<Replay>();
  sessionId=input.required<string>();
  footage=input.required<Footage>();
  videoError=input(false);
  clips=model.required<Clip[]>();
  selected=signal<number|null>(null);
  clock=clock;
  key=clipKey;
  options=computed(()=>{
    const game=this.game(),window=game.videoWindow;
    if(!window)return [];
    const result=new Map<number,Moment>();
    for(const e of game.events){
      if(e.kind==="hintCorrection")continue;
      const second=e.videoSecond;
      if(result.has(second)&&e.kind!=="manual")continue;
      if(views.some(view=>this.footage()[view].some(([a,b])=>
        Math.max(a,window[0],second-40)<Math.min(b,window[1],second+40))))result.set(second,e);
    }
    return [...result.values()];
  });
  current=computed(()=>this.options().find(e=>e.videoSecond===this.selected())
    ??this.options().find(e=>e.kind==="manual")??this.options().find(e=>e.kind==="stage")??this.options()[0]);
  findEvent(c:Clip){
    if(this.footage()[c.view].some(([a,b])=>a<=c.from&&b>=c.to))
      return this.options().find(e=>e.videoSecond===c.second);
    return undefined;
  }
  describe(c:Clip){
    const start=this.game().videoWindow?.[0]??c.from;
    return (c.view==="door"?"Gitter":"Bear")+" · "+clock(c.from-start)+"–"+clock(c.to-start);
  }
  remove(c:Clip){this.clips.update(list=>list.filter(item=>clipKey(item)!==clipKey(c)));}
}
