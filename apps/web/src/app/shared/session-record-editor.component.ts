import { Component, DestroyRef, inject, input, output, signal } from "@angular/core";
import { HttpClient } from "@angular/common/http";
import { DecimalPipe, NgTemplateOutlet } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { forkJoin, of } from "rxjs";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { EditorDrawerComponent } from "./editor-drawer.component";
import { locationLabel } from "../core/location-label";

type Prices = {
  price:number; total:number; onlineAmount:number; discountAmount:number|null; discountReason:string; promoCode:string;
};
type Line = Prices & {game:string;startTime:string;players:number;durationMinutes:number};
type Details = Prices & {game:string;paymentStatus:string;phone:string;customer:string;administrator:string;comments:string;lines:Line[]};
type Booking = {
  id:string;clubId:string|null;date:string;startsAt:string;endsAt:string;zoneName:string;
  gameId:string|null;suggestedGameName:string|null;customerName:string;customerPhone:string|null;
  paymentStatus:string;amountCents:number|null;checkedIn:number|null;players:number|null;
  pricing?:{pricePerPerson:number;total:number;discountAmount:number;discountReason:string;promoCode:string}|null;
};
type Launch = {nonce:string;date?:string;discountAmount?:number;start:string;end:string;time:string;name:string;players:number;amount:number;minutes:number};
type Site = {id:string;name:string;sheets:boolean;local_now:string};
type Stock = {id:string;name:string;location_id:string;game_id:string|null;quantity:number;deducted:number};
type Saved = {
  revision:string;room_id:string;game_id:string|null;game_name:string;start:string;finish:string;players:number;
  customer_name:string;customer_phone:string;payment_status:string;amount_cents:number;record?:Details;
  sheet_sync_status:string|null;sheet_sync_payload?:{payload:Line & Details;extraRows?:Line[]};work_time:boolean;
};
type Options = {
  sites:Site[];rooms:{id:string;name:string;location_id:string}[];games:{id:string;name:string;room_id:string}[];
  stock:Stock[];administrator:string;session?:Saved;
};
export type RecordResult={id:string;date:string;sheetStatus:string|null};

const plusMinutes=(local:string,n:number)=>new Date(Date.parse(local+"Z")+n*60000).toISOString().slice(0,16);
const cents=(n:number)=>Math.round(n*100)/100;
const normalize=(value:string)=>value.toLowerCase().replace(/^er: */,"").replace(/\s+/g,"");
const basePrices=():Prices=>({price:0,total:0,onlineAmount:0,discountAmount:0,discountReason:"",promoCode:""});

@Component({
  selector:"app-session-record-editor",
  standalone:true,
  imports:[FormsModule,DecimalPipe,NgTemplateOutlet,EditorDrawerComponent],
  templateUrl:"./session-record-editor.component.html",
  styleUrl:"./session-record-editor.component.css",
})
export class SessionRecordEditorComponent {
  private http=inject(HttpClient);
  private destroy=inject(DestroyRef);
  readonly booking=input<Booking|null>(null);
  readonly locationId=input<string|null>(null);
  readonly sessionId=input<string|null>(null);
  readonly saved=output<RecordResult>();
  readonly dismissed=output<void>();
  readonly loading=signal(true);
  readonly busy=signal(false);
  readonly error=signal("");
  readonly locationLabel=locationLabel;
  readonly methods=[{id:"paid",name:"Оплачено онлайн"},{id:"cash",name:"Наличные"},{id:"card",name:"Карта"},{id:"not_paid",name:"Не оплачено"}];
  options!:Options;
  site!:Site;
  roomId="";
  gameId="";
  start="";
  finish="";
  players=1;
  detail:Details={...basePrices(),game:"",customer:"",phone:"",paymentStatus:"cash",administrator:"",comments:"",lines:[]};
  lines:Line[]=[];
  deductions:Record<string,number>={};
  launchIds:string[]=[];
  workTime=false;
  sync=false;
  stockEdited=false;

  ngOnInit() {
    const b=this.booking(), id=this.sessionId(), site=this.locationId();
    const params=new URLSearchParams();
    if (id) params.set("sessionId",id);
    else if (b?.clubId) params.set("clubId",b.clubId);
    else if (site) params.set("locationId",site);
    this.players=b ? b.checkedIn || b.players || 0 : 1;
    const total=b?.pricing?.total ?? (b?.amountCents??0)/100;
    const preview=b?.clubId && !id ? this.http.get<Launch[]>("/api/time-to-grow/sessions/record-preview",{
      params:{clubId:b.clubId,bookingId:b.id,players:this.players,total,discountAmount:b.pricing?.discountAmount??0},
    }) : of([] as Launch[]);
    forkJoin({options:this.http.get<Options>("/api/session-records/options?"+params),preview})
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next:({options,preview})=>{
          this.options=options;
          this.site=options.sites[0];
          this.detail.administrator=options.administrator;
          if(options.session) this.restore(options.session);
          else if(b) this.fromBooking(b,preview,total);
          else this.chooseSite(this.site.id);
          this.loading.set(false);
        },
        error:err=>{ this.error.set(err.status===409?"Запись изменилась. Обновите список.":"Не удалось загрузить данные. Откройте запись ещё раз.");this.loading.set(false); },
      });
  }
  get rooms(){return this.options.rooms.filter(r=>r.location_id===this.site.id);}
  get games(){return this.options.games.filter(g=>g.room_id===this.roomId);}
  get items(){return this.options.stock.filter(i=>i.location_id===this.site.id)
    .sort((a,b)=>Number(b.game_id===this.gameId)-Number(a.game_id===this.gameId));}
  get duration(){return (Date.parse(this.finish+"Z")-Date.parse(this.start+"Z"))/60000;}
  get magnets(){return Object.values(this.deductions).reduce((sum,n)=>sum+Number(n),0);}
  get total(){return this.lines.length ? this.sum("total") : this.detail.total;}
  get method(){return this.methods.find(m=>m.id===this.detail.paymentStatus);}
  sum(field:keyof Pick<Prices,"total"|"onlineAmount"|"discountAmount">){
    return cents(this.lines.reduce((sum,row)=>sum+Number(row[field]),0));
  }
  chooseSite(id:string){
    this.site=this.options.sites.find(s=>s.id===id)!;
    this.deductions={};
    this.sync=false;
    this.chooseRoom(this.rooms.length===1 ? this.rooms[0].id : "");
    if(!this.start){this.finish=this.site.local_now;this.start=plusMinutes(this.finish,-60);}
  }
  chooseRoom(id:string){
    this.roomId=id;
    this.chooseGame(this.games.length===1 ? this.games[0].id : id && !this.games.length ? "custom" : "");
  }
  chooseGame(id:string){
    this.gameId=id;
    if(id!=="custom") this.detail.game=this.games.find(g=>g.id===id)?.name||"";
    if(this.lines.length && this.detail.game) this.lines[0].game=this.detail.game;
    if(this.booking() && !this.stockEdited) this.suggestMagnets();
  }
  private restore(s:Saved) {
    this.roomId=s.room_id;
    this.players=s.players;
    this.start=s.start;
    this.finish=s.finish || plusMinutes(this.start,60);
    const sheet=s.sheet_sync_payload;
    const row=sheet?.payload;
    const d=s.record || row;
    this.detail={
      game:d?.game || s.game_name || this.rooms.find(r=>r.id===s.room_id)?.name || "",
      price:d?.price??0,total:d?.total??(s.amount_cents||0)/100,onlineAmount:d?.onlineAmount??(s.amount_cents||0)/100,
      discountAmount:d?.discountAmount??0,discountReason:d?.discountReason??"",promoCode:d?.promoCode??"",
      paymentStatus:d?.paymentStatus??s.payment_status??"cash",phone:d?.phone??s.customer_phone??"",
      customer:d?.customer??s.customer_name??"",administrator:d?.administrator??this.options.administrator,
      comments:d?.comments??"",lines:[],
    };
    this.lines=sheet?.extraRows?.length ? [sheet.payload,...sheet.extraRows] : s.record?.lines || [];
    this.gameId=s.game_id && normalize(s.game_name||"")===normalize(this.detail.game) ? s.game_id : "custom";
    this.sync=!!sheet;
    for(const item of this.items) this.deductions[item.id]=item.deducted;
  }
  private fromBooking(b:Booking,launches:Launch[],total:number) {
    const pricing=b.pricing;
    const room=this.rooms.find(r=>normalize(r.name)===normalize(b.zoneName)) ||
      this.rooms.find(r=>/krampus/i.test(b.zoneName)&&/krampus/i.test(r.name));
    this.roomId=room?.id || "";
    const name=launches[0]?.name || b.suggestedGameName || "";
    const game=this.games.find(g=>normalize(g.name)===normalize(name)) || this.games.find(g=>g.id===b.gameId)
      || (this.games.length===1 && !name ? this.games[0] : null);
    this.gameId=game?.id || (name?"custom":"");
    this.detail={
      game:game?.name||name,customer:b.customerName,phone:b.customerPhone||"",administrator:this.options.administrator,comments:"",
      total,onlineAmount:total,paymentStatus:b.paymentStatus||"paid",price:cents(pricing?.pricePerPerson??total/(this.players||1)),
      discountAmount:pricing?.discountAmount??0,discountReason:pricing?.discountReason??"",promoCode:pricing?.promoCode??"",lines:[],
    };
    this.start=b.date+"T"+b.startsAt.slice(0,5);
    this.finish=b.endsAt ? b.date+"T"+b.endsAt.slice(0,5) : plusMinutes(this.start,60);
    if(this.finish<this.start) this.finish=plusMinutes(this.finish,1440);
    if(this.finish===this.start) this.finish=plusMinutes(this.start,60);
    this.workTime=true;
    this.sync=this.site.sheets;
    this.launchIds=launches.map(g=>g.nonce);
    if(launches.length){
      this.start=(launches[0].date||b.date)+"T"+launches[0].time;
      const duration=Math.round((Math.max(...launches.map(l=>Date.parse(l.end)))-Date.parse(launches[0].start))/60000);
      this.finish=plusMinutes(this.start,Math.max(duration,1));
      if(!this.players)this.players=Math.max(...launches.map(l=>l.players));
      if(launches.length>1){
        const bookingDiscount=this.detail.discountAmount??0;
        let left=bookingDiscount;
        this.lines=launches.map((l,i)=>{
          const discount=l.discountAmount ?? (i===launches.length-1 ? left : Math.min(left,cents(total ? bookingDiscount*l.amount/total : 0)));
          left=cents(left-discount);
          return {game:l.name,startTime:l.time,players:l.players,durationMinutes:Math.max(1,l.minutes),
            total:l.amount,onlineAmount:l.amount,price:l.amount?this.detail.price:0,discountAmount:discount,
            discountReason:l.amount?this.detail.discountReason:"",promoCode:l.amount?this.detail.promoCode:""};
        });
      }
    }
    this.suggestMagnets();
  }
  suggestMagnets(){
    this.deductions={};
    let remaining=this.players;
    for(const item of this.items){
      const n=Math.min(remaining,Math.floor(Number(item.quantity))+item.deducted);
      if(n>0){this.deductions[item.id]=n;remaining-=n;}
    }
  }
  setPlayers(value:number){
    this.players=value;
    if(this.booking() && !this.stockEdited)this.suggestMagnets();
  }
  setStart(value:string){
    const duration=this.duration;
    this.start=value;
    if(value && duration>0) this.finish=plusMinutes(value,duration);
    if(value && this.lines.length) this.lines[0].startTime=value.slice(11);
  }
  setDuration(value:number){
    if(this.start && value>0 && value<525600)this.finish=plusMinutes(this.start,value);
  }
  setMethod(value:string){
    if(value==="not_paid")this.detail.onlineAmount=0;
    if(this.detail.paymentStatus==="not_paid" && value!=="not_paid")this.detail.onlineAmount=this.detail.total;
    for(const line of this.lines){
      if(value==="not_paid")line.onlineAmount=0;
      else if(this.detail.paymentStatus==="not_paid")line.onlineAmount=line.total;
    }
    this.detail.paymentStatus=value;
  }
  setTotal(row:Prices,value:number){
    this.grossBeforeDiscount.delete(row);
    if(row.onlineAmount===row.total && this.detail.paymentStatus!=="not_paid")row.onlineAmount=value;
    row.total=value;
  }
  calculatedTotal(row:Prices,players:number){
    return cents(Math.max(0,cents(row.price)*players-(row.discountAmount??0)));
  }
  calculate(row:Prices,players:number){
    this.setTotal(row,this.calculatedTotal(row,players));
    this.grossBeforeDiscount.set(row,cents(row.price)*players);
  }
  // Imported and split VR amounts may differ from price × attendance.
  // Preserve the exact gross even while clearing or retyping a large discount.
  private grossBeforeDiscount=new WeakMap<Prices,number>();
  setDiscount(row:Prices,value:number|null){
    const gross=this.grossBeforeDiscount.get(row) ?? cents(row.total+(row.discountAmount??0));
    row.discountAmount=value;
    this.setTotal(row,cents(Math.max(0,gross-(value??0))));
    this.grossBeforeDiscount.set(row,gross);
  }
  addLine(){
    if(!this.start || !this.finish || !(this.duration>0)){
      this.error.set("Сначала укажите начало и окончание игры.");return;
    }
    const {game,price,total,onlineAmount,discountAmount,discountReason,promoCode}=this.detail;
    if(!this.lines.length)this.lines.push({game,price,total,onlineAmount,discountAmount,discountReason,promoCode,
      players:this.players,startTime:this.start.slice(11),durationMinutes:this.duration});
    this.lines.push({...basePrices(),game:"",players:this.players,startTime:this.finish.slice(11),durationMinutes:30});
  }
  removeLine(index:number){
    this.lines.splice(index,1);
    if(this.lines.length===1){
      const row=this.lines.pop()!;
      const {price,total,onlineAmount,discountAmount,discountReason,promoCode}=row;
      this.grossBeforeDiscount.delete(this.detail);
      Object.assign(this.detail,{price,total,onlineAmount,discountAmount,discountReason,promoCode,game:row.game});
      this.gameId=this.games.find(g=>g.name===row.game)?.id||"custom";
      this.start=this.start?.slice(0,11)+row.startTime;
      if(row.startTime && row.durationMinutes>0 && Number.isFinite(Date.parse(this.start)))this.finish=plusMinutes(this.start,row.durationMinutes);
    }
  }
  save(){
    if(!this.options || this.busy())return;
    const invalid=(v:number,max=999999.99)=>v==null || !Number.isFinite(v) || v<0 || v>max;
    const badCount=(v:number)=>invalid(v,1000)||!Number.isInteger(v);
    const fail=(msg:string)=>this.error.set(msg);
    if(!this.roomId||!this.gameId||!this.detail.game.trim())return fail("Укажите комнату и игру.");
    if(!this.start || !this.finish || !(this.duration>0))return fail("Проверьте начало и окончание игры.");
    if(badCount(this.players))return fail("Укажите число игроков от 0 до 1000.");
    if(this.lines.some(l=>!l.game.trim()||!l.startTime||badCount(l.players)||!Number.isInteger(l.durationMinutes)||l.durationMinutes<=0||l.durationMinutes>1440))
      return fail("Проверьте название, время и игроков каждой игры.");
    const prices=this.lines.length?this.lines:[this.detail];
    for(const row of prices){
      row.discountAmount??=0;
      if([row.price,row.discountAmount,row.total,row.onlineAmount].some(n=>invalid(n)))return fail("Проверьте суммы в оплате.");
    }
    if(this.items.some(i=>badCount(this.deductions[i.id]??0)||this.deductions[i.id]>Number(i.quantity)+i.deducted))
      return fail("Проверьте остатки магнитов.");
    const booking=this.booking(), id=this.sessionId();
    const body={
      ...this.detail,lines:this.lines,roomId:this.roomId,gameId:this.gameId==="custom"?null:this.gameId,
      players:this.players,startedAt:this.start,endedAt:this.finish,workTime:this.workTime,sync:this.sync,
      ...(this.lines.length?{
        price:this.lines[0].price,promoCode:this.lines[0].promoCode,discountReason:this.lines[0].discountReason,
        total:this.total,onlineAmount:this.sum("onlineAmount"),discountAmount:this.sum("discountAmount"),
      }:{}),
      revision:this.options.session?.revision,
      source:booking && !id ? {clubId:booking.clubId,bookingId:booking.id,date:booking.date,launchIds:this.launchIds}:undefined,
      deductions:Object.entries(this.deductions).filter(([,n])=>n>0).map(([itemId,quantity])=>({itemId,quantity})),
    };
    this.busy.set(true);
    this.error.set("");
    const request=id?this.http.put<RecordResult>("/api/session-records/"+id,body):this.http.post<RecordResult>("/api/session-records",body);
    request.subscribe({
      next:result=>{this.busy.set(false);this.saved.emit(result);},
      error:({error})=>{
        this.busy.set(false);
        const messages:Record<string,string>={
          INSUFFICIENT_STOCK:"Остатки магнитов изменились. Проверьте списание.",
          SESSION_ALREADY_RECORDED:"Игра уже записана. Откройте её в сессиях.",
          SESSION_CHANGED:"Сессия уже изменилась. Откройте её заново.",
          VR_LAUNCHES_CHANGED:"Список запусков изменился. Откройте запись заново.",
          INCOMPLETE_EXTERNAL_BOOKING:"Проверьте исходную бронь или запишите игру вручную.",
          INVALID_INPUT:"Проверьте время, суммы и количество игроков.",
        };
        fail(messages[error?.error] || "Не удалось сохранить. Проверьте список сессий перед повтором.");
      },
    });
  }
}
