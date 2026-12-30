import { Component, OnDestroy, inject, input, signal } from "@angular/core";
import { HttpClient } from "@angular/common/http";
import { Subscription, timer } from "rxjs";

type Booking = {
  bookingId?:string;
  externalBookingId?:string;
  time:string;
  name:string;
  players:number;
  suggested?:boolean;
};
type Response = { options:Booking[]; unavailable:boolean };

@Component({
  selector:"app-krampus-booking-picker",standalone:true,
  template:`
    <div>
      <label for="krampus-visit">Бронь на сегодня</label>
      <select id="krampus-visit" [disabled]="busy() || loading()" [value]="chosen()"
        (change)="chosen.set($any($event.target).value)">
        <option value="" disabled>{{loading() ? "Загрузка…" : options().length ? "Выберите бронь" : "Нет доступных броней"}}</option>
        @for(b of options();track key(b)){
          <option [value]="key(b)" [selected]="chosen()===key(b)">{{b.time}} · {{b.name}} · {{b.players}} чел.</option>
        }
        <option value="test">Без брони · тестовая игра</option>
      </select>
      <button type="button" aria-label="Обновить брони" [disabled]="busy() || loading()" (click)="reload()">↻</button>
    </div>
    @if(problem()){<p role="status">{{problem()}}</p>}
  `,
  styles:[`
    :host{display:block;padding:12px 20px;border-bottom:1px solid var(--qc-line)}
    div{display:flex;align-items:center;gap:10px;font-size:14px}
    label{font-weight:600;white-space:nowrap}
    select,button{color:inherit;background:var(--qc-surface);border:1px solid var(--qc-line);border-radius:10px;height:38px;cursor:pointer}
    select{min-width:0;width:min(380px,100%);padding:0 10px;text-overflow:ellipsis}
    button{font-size:21px;flex:none;width:38px}
    p{margin:6px 0 0;color:var(--qc-muted);font-size:13px}
    @media(max-width:600px){:host{padding:10px 12px}div{display:grid;grid-template-columns:1fr auto;gap:5px 8px}label{grid-column:1/-1;font-size:12px}}
  `]
})
export class BookingPickerComponent implements OnDestroy {
  private http=inject(HttpClient);
  busy=input.required<boolean>();
  options=signal<Booking[]>([]);
  chosen=signal("");
  loading=signal(true);
  problem=signal("");
  private request?:Subscription;
  private refresh=timer(0,60000).subscribe(()=>{if(!this.busy())this.reload();});

  key(b:Booking){return b.bookingId || "ttg:"+b.externalBookingId;}
  selection(){
    if(this.chosen()==="test")return {withoutBooking:true};
    const b=this.options().find(item=>this.key(item)===this.chosen());
    if(!b)return null;
    return b.bookingId ? {bookingId:b.bookingId} : {externalBookingId:b.externalBookingId};
  }
  reload(){
    this.request?.unsubscribe();
    this.loading.set(true);
    this.request=this.http.get<Response>("/api/krampus/bookings",{timeout:12000}).subscribe({
      next:data=>{
        const current=this.chosen();
        this.options.set(data.options);
        this.problem.set(data.unavailable?"Time to Grow недоступен. Обновите брони перед запуском.":"");
        if(!current){
          const suggested=data.options.find(b=>b.suggested);
          if(suggested)this.chosen.set(this.key(suggested));
        }else if(current!=="test" && !this.selection()){
          this.chosen.set("");
          this.problem.set("Выбранная бронь недоступна. Проверьте список.");
        }
        this.loading.set(false);
      },
      error:()=>{
        this.loading.set(false);
        this.problem.set("Не удалось загрузить брони. Обновите список.");
        this.options.set([]);
        if(this.chosen()!=="test")this.chosen.set("");
      }
    });
  }
  ngOnDestroy(){this.refresh.unsubscribe();this.request?.unsubscribe();}
}
