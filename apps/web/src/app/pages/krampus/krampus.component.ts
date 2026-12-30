import { BookingPickerComponent } from "./booking-picker.component";
import { MomentButtonComponent } from "./moment-button.component";
import { tableLabels, mechanismLabels } from "./sensor-labels";
import { locationLabel } from "../../core/location-label";
import {RadioComponent} from "./radio.component";
import { KrampusClipsComponent } from "./krampus-clips.component";
import { Component, effect, inject, OnDestroy, signal, viewChild } from "@angular/core";
import { HttpClient, HttpErrorResponse } from "@angular/common/http";
import { RouterLink } from "@angular/router";
import { DatePipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { Subscription, catchError, forkJoin, interval, of, startWith, switchMap } from "rxjs";
import { io, Socket } from "socket.io-client";

type Room = { id:string; name:string; location_name?:string };
type KrampusStatus = {
  serial?: { enabled?:boolean; path?:string };
  game?: { state?:string };
  uptime?:number;
  [key:string]:unknown;
};
type LogLine = { at?:string; direction?:string; line?:string };
type VoiceHint = { id:string; name:string; file_name:string; content_type:string; size_bytes:number; created_at:string };
type DoorbellCall = { id:string; camera_id:string; camera_name:string; camera_status:string; status:"RINGING"|"ACKNOWLEDGED"|"EXPIRED"; rang_at:string; acknowledged_at:string|null };
type Game = { id:string; name:string; room_id:string };
type GameSession = { id:string; hints?:number; booking_time?:string|null; room_id:string; game_id:string|null; status:"RUNNING"|"PAUSED"|"FINISHED"|"CANCELLED"; started_at:string|null; ended_at:string|null; remaining_seconds:number|null };
type PollResult<T> = { ok:true; value:T } | { ok:false };
type Pane = "controls"|"team"|"game"|"clips";

const ATMOSPHERE = ["LIGHT UV","LIGHT WHITE","LIGHT OK","LIGHT OFF","LIGHT RESET","MASK SOUND"] as const;
const MECHANISMS = ["PUZZLE SOLVE","PUZZLE RESET","BEAR SOUND","BEAR OPEN","BEAR CLOSE","DOOR OPEN","DOOR CLOSE","TABLE OPEN","TABLE CLOSE","TABLE LEG OPEN","TABLE LEG CLOSE"] as const;
const OVEN = ["OVEN SOLVED","OVEN RESET","OVEN UV ON","OVEN UV OFF","OVEN LIGHT ON","OVEN LIGHT OFF","OVEN MOVE ON","OVEN MOVE OFF","OVEN FOG ON","OVEN FOG OFF"] as const;
type ToggleKey="bear"|"door"|"table"|"tableLeg"|"ovenUv"|"ovenLight"|"ovenMove"|"ovenFog";

@Component({
  selector:"app-krampus", standalone:true, imports:[BookingPickerComponent,MomentButtonComponent,RadioComponent,KrampusClipsComponent,RouterLink,DatePipe,FormsModule],
  templateUrl:"./krampus.component.html",
  styleUrl:"./krampus.component.css"
})
export class KrampusComponent implements OnDestroy {
  private http=inject(HttpClient);
  private poll?:Subscription;
  lastFinished=signal("");
  roomId=signal(""); roomName=signal(""); status=signal<KrampusStatus|null>(null);
  sensors=signal<Record<string,unknown>>({}); logLines=signal<LogLine[]>([]);
  error=signal(""); notice=signal(""); loading=signal(true); busy=signal(false);
  agentOnline=signal(false); connectionChecked=signal(false);
  recording=signal(false); voiceStatus=signal("");
  voiceHints=signal<VoiceHint[]>([]); hintName=signal(""); hintFile=signal<File|null>(null); hintFileName=signal("");
  doorbellCalls=signal<DoorbellCall[]>([]);
  serialPort=signal("/dev/ttyUSB0"); savingSerial=signal(false);
  activeSession=signal<GameSession|null>(null); roomGameId=signal<string|null>(null); sessionMinutes=signal(60); sessionBusy=signal(false); now=signal(Date.now());
  readonly atmosphere=ATMOSPHERE; readonly mechanisms=MECHANISMS; readonly oven=OVEN;
  toggleStates=signal<Partial<Record<ToggleKey,boolean>>>({});
  private voiceSocket?:Socket;
  private doorbellSocket?:Socket;
  private talkPending=false;
  private talkHeld=false;
  private recorder?:MediaRecorder;
  private microphone?:MediaStream;
  private lastDoorbellId="";
  private clockTimer?:ReturnType<typeof setInterval>;

  readonly manualGroups=[
    {name:"Стол",icon:"M3 6h18v4H3zM5 10v9M19 10v9M5 14h14",actions:[["Поднять крышку","TABLE OPEN"],["Опустить крышку","TABLE CLOSE"]]},
    {name:"Ножка стола",icon:"M3 4h18v4H3zM6 8v12h4V8M14 13h7m-3-3 3 3-3 3",actions:[["Отключить магнит","TABLE LEG OPEN"],["Включить магнит","TABLE LEG CLOSE"]]},
    {name:"Дверь",icon:"M3 21h18M5 21V4a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v17M15 12h.2",actions:[["Открыть дверь","DOOR OPEN"],["Закрыть дверь","DOOR CLOSE"]]},
    {name:"Медведь",icon:"M5 9a3 3 0 1 1 4-4a10 10 0 0 1 6 0a3 3 0 1 1 4 4c5 8-1 12-7 12S0 17 5 9ZM9 11v.5m6-.5v.5M10 15q2-1 4 0l-2 2z",actions:[["Открыть медведя","BEAR OPEN"],["Закрыть медведя","BEAR CLOSE"],["Звук медведя","BEAR SOUND"]]},
    {name:"Маска",icon:"M3 5q9-4 18 0v5q0 8-9 12-9-4-9-12zM7 10l3 1m7-1-3 1m-4 5q2-1 4 0",actions:[["Воспроизвести звук маски","MASK SOUND"]]},
    {name:"Пятнашки",icon:"M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM17 14v6m-3-3h6",actions:[["Засчитать пятнашки","PUZZLE SOLVE"],["Сбросить пятнашки","PUZZLE RESET"]]},
    {name:"Свет",icon:"M9 17c0-3-4-3-4-8a7 7 0 0 1 14 0c0 5-4 5-4 8zM10 21h4",actions:[["Ультрафиолет","LIGHT UV"],["Белый свет","LIGHT WHITE"],["Игровой свет","LIGHT OK"],["Выключить свет","LIGHT OFF"],["Сбросить свет","LIGHT RESET"]]},
    {name:"Печка",icon:"M4 21V10a8 8 0 0 1 16 0v11zM4 9h16M9 18c-2-3 2-3 2-6 4 2 5 4 4 6z",actions:[["Включить УФ","OVEN UV ON"],["Выключить УФ","OVEN UV OFF"],["Включить движение","OVEN MOVE ON"],["Выключить движение","OVEN MOVE OFF"],["Включить свет","OVEN LIGHT ON"],["Выключить свет","OVEN LIGHT OFF"],["Включить туман","OVEN FOG ON"],["Выключить туман","OVEN FOG OFF"]]},
    {name:"Звуки",icon:"M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4",actions:[["Сигнал тревоги","alert.mp3"],["Звук вызова","calling.mp3"],["Остановить звук","stop"]]}
  ];
  manualGroup=signal(this.manualGroups[0]);
  manualCommand([label,value]:string[]){
    if(value==="stop")return this.sound("stop");
    if(value==="alert.mp3"||value==="calling.mp3")return this.sound("play",value);
    if(value.endsWith("RESET")&&!confirm(label+"?"))return;
    this.send(`/api/rooms/${this.roomId()}/krampus/command`,{command:"ADMIN "+value},"Отправлена команда «"+label+"».");
  }
  lidConflict(){return this.freshSensors() && this.sensors()["tableTop"]===1 && this.sensors()["tableBottom"]===1;}
  lidStatus(compact=false){
    const {tableTop:top,tableBottom:bottom}=this.sensors();
    if(!this.freshSensors() || (top!==0 && top!==1) || (bottom!==0 && bottom!==1))return compact?"Нет данных":"Нет свежих данных о положении крышки";
    if(this.lidConflict())return compact?"Ошибка":"Противоречивые показания концевиков";
    if(top===1)return compact?"Поднята":"Крышка в верхнем положении";
    if(bottom===1)return compact?"Опущена":"Крышка в нижнем положении";
    return compact?"Не подтверждено":"Крайнее положение крышки не подтверждено";
  }
  mobilePane=signal<Pane>('controls');
  selectPane(screen:HTMLElement,pane:Pane){
    if(this.mobilePane()!==pane) screen.querySelectorAll<HTMLAudioElement>(".team audio").forEach(audio=>audio.pause());
    this.mobilePane.set(pane);
    screen.scrollTop=0;
    if(window.scrollY)window.scrollTo({top:0,behavior:"instant"});
  }
  zoneStatus(keys:string[]){
    if(!this.freshSensors())return "Нет данных";
    const values=this.sensors();
    const [key]=keys;
    if(key==="tableTop")return this.lidStatus(true);
    if(key==="table0" || key==="plate1Home"){
      const positions=keys.filter(k=>!k.endsWith("Move"));
      if(positions.some(k=>values[k]!==0 && values[k]!==1))return "Нет данных";
      return positions.filter(k=>this.sensorActive(k,values[k])).length+" из "+positions.length+" на месте";
    }
    const primary=key==="start"?"game":key;
    if(values[primary]==null)return "Нет данных";
    const value=values[primary];
    if(key==="mask" && (value===1||value===0))return value?"Активна":"Неактивна";
    if(key==="puzzle15" && typeof value==="number")return this.sensorActive(key,value)?"Порог достигнут":"Порог не достигнут";
    if(key==="bearHead" && typeof value==="number")return "Голова "+this.sensorValue(primary,value).toLowerCase();
    return this.sensorValue(primary,value);
  }
  freshSensors=signal(false);
  sensorTime=signal<Date|null>(null);
  readonly zones:{name:string;keys:string[];puzzle?:string;commands?:string[][]}[]=[
    {name:"Ритуальный стол",keys:Object.keys(tableLabels),puzzle:"ritual-table"},
    {name:"Медведь",keys:["bearHead","ir","bearItem","rope"],puzzle:"ankh",commands:[["Открыть медведя","BEAR OPEN"],["Закрыть медведя","BEAR CLOSE"],["Звук медведя","BEAR SOUND"]]},
    {name:"Маска",keys:["mask"],commands:[["Воспроизвести звук маски","MASK SOUND"]]},
    {name:"Книга и поле с рунами",keys:["puzzle15"],puzzle:"tiles",commands:[["Засчитать пятнашки","PUZZLE SOLVE"],["Сбросить пятнашки","PUZZLE RESET"]]},
    {name:"Крышка стола",keys:["tableTop","tableBottom"],puzzle:"lid",commands:[["Открыть стол","TABLE OPEN"],["Закрыть стол","TABLE CLOSE"],["Отключить магнит ножки","TABLE LEG OPEN"],["Включить магнит ножки","TABLE LEG CLOSE"]]},
    {name:"Четыре диска",puzzle:"elements",keys:[1,2,3,4].flatMap(n=>["plate"+n+"Home","plate"+n+"Move"])},
    {name:"Ступа",keys:["mortar"]},
    {name:"Контроллер",keys:["start","game"]}
  ];
  constructor(){
    this.loadRoom();
    this.clockTimer=setInterval(()=>this.now.set(Date.now()),1000);
    effect(onCleanup=>{
      if(!this.notice())return;
      const timer=setTimeout(()=>this.notice.set(""),4000);
      onCleanup(()=>clearTimeout(timer));
    });
  }

  loadRoom(){
    this.poll?.unsubscribe(); this.connectionChecked.set(false); this.loading.set(true); this.error.set("");
    this.http.get<Room[]>("/api/krampus/rooms").subscribe({
      next:rooms=>{
        const room=rooms.find(r=>/krampus/i.test(r.name));
        this.loading.set(false);
        if(!room){ this.roomId.set(""); return; }
        this.roomId.set(room.id); this.roomName.set(room.location_name?`${room.name} · ${locationLabel(room.location_name)}`:room.name); this.loadHints(); this.loadRoomGame(); this.connectDoorbell(); this.startPolling();
      },
      error:error=>{ this.loading.set(false); this.error.set(this.message(error,"Не удалось загрузить комнаты.")); }
    });
  }
  loadRoomGame(){ this.http.get<Game[]>("/api/krampus/games").subscribe({next:games=>this.roomGameId.set(games.find(game=>game.room_id===this.roomId())?.id||null)}); }
  hintBusy=signal(false);
  private hintRevision=0;
  changeHint(delta:1|-1){
    const game=this.activeSession();
    if(!game || game.status!=="RUNNING" || this.sessionBusy() || this.hintBusy())return;
    const expected=game.hints??0;
    if(expected+delta<0 || (delta===1 && expected>=999))return;
    this.hintBusy.set(true);
    this.notice.set("");
    this.error.set("");
    const finish=(hints?:number)=>{
      this.hintBusy.set(false);
      this.hintRevision++;
      if(this.activeSession()?.id!==game.id)return false;
      if(hints!==undefined)this.activeSession.update(current=>current && {...current,hints});
      return true;
    };
    this.http.post<{hints:number;at:string;cameras?:number}>(
      "/api/krampus/sessions/"+game.id+"/hints",
      {delta,expected,requestId:crypto.randomUUID?.()},{timeout:10000}
    ).subscribe({
      next:r=>{
        if(!finish(r.hints))return;
        const time=new Date(r.at).toLocaleTimeString("ru-RU");
        const video=r.cameras===2?"Запись с обеих камер.":r.cameras===1?"Доступна одна камера.":"Камеры не записывают.";
        this.notice.set(delta===1?"Подсказка отмечена в "+time+". "+video:"Подсказок на одну меньше. Исправление в истории.");
      },
      error:({error})=>{
        if(!finish(error?.hints))return;
        this.error.set(error?.error==="HINT_COUNT_CHANGED"?"Счётчик уже изменился. Проверьте новое значение.":
          error?.error==="SESSION_NOT_RUNNING"?"Игра уже завершена или на паузе.":
          "Не удалось подтвердить отметку. Проверьте счётчик перед повтором.");
        this.refreshSession();
      }
    });
  }

  bookingPicker=viewChild(BookingPickerComponent);
  startSession(){
    const picker=this.bookingPicker(), booking=picker?.selection();
    if(this.sessionBusy()||this.activeSession()||picker?.loading()||!booking) return;
    const minutes=Math.max(5,Math.min(240,Math.round(this.sessionMinutes()||60)));
    this.sessionMinutes.set(minutes); this.sessionBusy.set(true); this.error.set("");
    this.http.post<GameSession>("/api/krampus/sessions",{roomId:this.roomId(),gameId:this.roomGameId(),durationSeconds:minutes*60,...booking}).subscribe({
      next:session=>{this.lastFinished.set("");this.activeSession.set(session);this.sessionBusy.set(false);this.notice.set("Игровая сессия и таймер запущены на всех устройствах.");this.command("START");},
      error:({error})=>{
        this.sessionBusy.set(false);
        if(error?.error==="SESSION_EXISTS"){
          this.notice.set("Сессия уже запущена на другом устройстве.");
          this.refreshSession();
        }else{
          this.error.set(error?.error==="SESSION_ALREADY_RECORDED" ? "По этой брони уже есть игра." :
            error?.error==="BOOKING_UNAVAILABLE" ? "Бронь недоступна. Проверьте список." :
            error?.error==="BOOKINGS_UNAVAILABLE" ? "Не удалось проверить бронь в Time to Grow." :
            "Не удалось запустить игровую сессию.");
          picker?.reload();
        }
      }
    });
  }
  finishSession(){
    const session=this.activeSession();
    if(!session || this.sessionBusy() || this.hintBusy())return;
    this.sessionBusy.set(true);
    this.notice.set("");
    this.error.set("");
    this.http.patch<GameSession & {roomReset?:"accepted"|"in_use"|"forbidden"|"unconfirmed"}>(
      `/api/krampus/sessions/${session.id}`, {action:"FINISH"}
    ).subscribe({
      next:({roomReset})=>{
        this.lastFinished.set(session.id);
        this.activeSession.set(null);
        this.sessionBusy.set(false);
        if(roomReset==="accepted"){
          this.notice.set("Игра завершена. Команда сброса принята.");
        }else if(roomReset==="in_use"){
          this.error.set("Игра завершена. В комнате уже идёт другая сессия, сброс отменён.");
        }else if(roomReset==="forbidden"){
          this.error.set("Игра завершена. Для сброса комнаты нет прав на управление устройствами.");
        }else{
          this.error.set("Игра завершена. Сброс не подтверждён. Проверьте комнату перед следующей игрой.");
        }
        this.refreshSession();
      },
      error:({status})=>{
        this.sessionBusy.set(false);
        this.error.set(status===409
          ? "Сессия уже не активна. Повторный сброс не отправлен."
          : "Не удалось подтвердить завершение игры. Проверьте сессию и состояние комнаты.");
        this.refreshSession();
      }
    });
  }
  refreshSession(){ this.http.get<GameSession[]>("/api/krampus/sessions").subscribe({next:sessions=>this.activeSession.set(sessions.find(session=>session.room_id===this.roomId()&&(session.status==="RUNNING"||session.status==="PAUSED"))||null)}); }
  timerText(){ const session=this.activeSession();if(!session?.started_at)return `${String(this.sessionMinutes()).padStart(2,"0")}:00`;const total=session.remaining_seconds??3600;const elapsed=session.status==="RUNNING"?Math.max(0,Math.floor((this.now()-new Date(session.started_at).getTime())/1000)):0;const left=Math.max(0,total-elapsed);return `${String(Math.floor(left/60)).padStart(2,"0")}:${String(left%60).padStart(2,"0")}`; }
  connectDoorbell(){
    this.doorbellSocket?.disconnect();
    const token=sessionStorage.getItem("access_token");
    if(!token) return;
    this.doorbellSocket=io({path:"/socket.io",transports:["websocket"],auth:{token}});
    this.doorbellSocket.on("doorbell-call",(call:DoorbellCall&{room_id:string})=>{
      if(call.room_id!==this.roomId()) return;
      this.doorbellCalls.update(items=>[call,...items.filter(item=>item.id!==call.id)].slice(0,20));
      if(call.id!==this.lastDoorbellId){ this.lastDoorbellId=call.id; this.playDoorbellAlert(); }
    });
  }

  startPolling(){
    const safe=<T>(request:ReturnType<HttpClient["get"]>)=>request.pipe(
      switchMap(value=>of({ok:true,value} as PollResult<T>)),
      catchError(()=>of({ok:false} as PollResult<T>))
    );
    this.poll=interval(2000).pipe(startWith(0),switchMap(()=>forkJoin({
      hintRevision:of(this.hintRevision),
      status:safe<KrampusStatus>(this.http.get<KrampusStatus>(`/api/rooms/${this.roomId()}/krampus/status`)),
      sensors:safe<{stale?:boolean;values?:Record<string,unknown>}>(this.http.get<{values?:Record<string,unknown>}>(`/api/rooms/${this.roomId()}/krampus/sensors`)),
      logs:safe<{lines?:LogLine[]}>(this.http.get<{lines?:LogLine[]}>(`/api/rooms/${this.roomId()}/krampus/logs`)),
      doorbell:safe<DoorbellCall[]>(this.http.get<DoorbellCall[]>(`/api/rooms/${this.roomId()}/doorbell-calls`)),
      sessions:safe<GameSession[]>(this.http.get<GameSession[]>("/api/krampus/sessions"))
    }))).subscribe(result=>{
      this.agentOnline.set(result.status.ok||result.sensors.ok||result.logs.ok);
      if(!result.status.ok)this.status.set(null);
      if(result.status.ok) {
        this.status.set(result.status.value);
        const path=result.status.value.serial?.path;
        if(path&&!this.savingSerial()) this.serialPort.set(path);
      }
      this.freshSensors.set(result.sensors.ok && result.sensors.value.stale===false && !!result.sensors.value.values);
      if(result.sensors.ok && this.freshSensors()){
        this.sensors.set(result.sensors.value.values||{});
        this.sensorTime.set(new Date());
      }
      this.syncToggleStates();
      if(result.logs.ok) this.logLines.set((result.logs.value.lines||[]).slice(-150));
      if(result.sessions.ok && !this.sessionBusy() && !this.hintBusy() && result.hintRevision===this.hintRevision) this.activeSession.set(result.sessions.value.find(session=>session.room_id===this.roomId()&&(session.status==="RUNNING"||session.status==="PAUSED"))||null);
      if(result.doorbell.ok){
        this.doorbellCalls.set(result.doorbell.value);
        const active=result.doorbell.value.find(call=>call.status==="RINGING");
        if(active&&active.id!==this.lastDoorbellId){ this.lastDoorbellId=active.id; this.playDoorbellAlert(); }
      }
      this.connectionChecked.set(true);
    });
  }
  activeDoorbellCall(){ return this.doorbellCalls().find(call=>call.status==="RINGING")||null; }
  acknowledgeDoorbell(call:DoorbellCall){
    this.http.patch(`/api/rooms/${this.roomId()}/doorbell-calls/${call.id}/acknowledge`,{}).subscribe({
      next:()=>{ this.doorbellCalls.update(items=>items.map(item=>item.id===call.id?{...item,status:"ACKNOWLEDGED",acknowledged_at:new Date().toISOString()}:item)); this.notice.set("Вызов Doorbell принят."); },
      error:error=>this.error.set(this.message(error,"Не удалось подтвердить вызов."))
    });
  }
  private playDoorbellAlert(){
    try {
      const AudioContextClass=window.AudioContext||(window as typeof window&{webkitAudioContext:typeof AudioContext}).webkitAudioContext;
      const context=new AudioContextClass();
      const oscillator=context.createOscillator(); const gain=context.createGain();
      oscillator.type="sine"; oscillator.frequency.setValueAtTime(880,context.currentTime);
      oscillator.frequency.setValueAtTime(660,context.currentTime+.22);
      gain.gain.setValueAtTime(.18,context.currentTime); gain.gain.exponentialRampToValueAtTime(.001,context.currentTime+.55);
      oscillator.connect(gain); gain.connect(context.destination); oscillator.start(); oscillator.stop(context.currentTime+.55);
      oscillator.onended=()=>void context.close();
    } catch { /* Visual alert remains available when autoplay audio is blocked. */ }
  }

  command(value:string,confirmRequired=false){
    if(confirmRequired&&!confirm(value==="ESTOP"?"Аварийно остановить комнату?":"Сбросить состояние комнаты?")) return;
    this.send(`/api/rooms/${this.roomId()}/krampus/command`,{command:`ADMIN ${value}`},`Команда ${value} отправлена.`);
  }
  toggleOn(key:ToggleKey){ return this.toggleStates()[key]===true; }
  toggleText(key:ToggleKey,off="Выключено",on="Включено"){ return this.toggleStates()[key]===undefined?"Состояние не получено":this.toggleOn(key)?on:off; }
  private syncToggleStates(){
    const flat=new Map<string,unknown>();
    const visit=(value:unknown,path:string[]=[]):void=>{
      if(!value||typeof value!=="object"||Array.isArray(value))return;
      for(const [key,item] of Object.entries(value as Record<string,unknown>)){
        const next=[...path,key];const normalized=next.join("_").replace(/[^a-z0-9]/gi,"").toLowerCase();
        if(item&&typeof item==="object"&&!Array.isArray(item))visit(item,next);else flat.set(normalized,item);
      }
    };
    visit(this.status());if(this.freshSensors())visit(this.sensors());
    const aliases:Record<Exclude<ToggleKey,"bear">,string[]>={
      door:["dooropen","dooropened","doorstate"],table:["tableopen","tableopened","tablestate"],tableLeg:["tablelegopen","tablelegopened","tablelegstate"],
      ovenUv:["ovenuv","ovenuvon"],ovenLight:["ovenlight","ovenlighton"],ovenMove:["ovenmove","ovenmoving","ovenmoveon"],ovenFog:["ovenfog","ovenfogon"]
    };
    const updates:Partial<Record<ToggleKey,boolean>>={};
    for(const [key,names] of Object.entries(aliases) as [Exclude<ToggleKey,"bear">,string[]][]){
      const entry=[...flat.entries()].find(([path])=>names.some(name=>path===name||path.endsWith(name)));
      const parsed=entry?this.booleanState(entry[1]):undefined;if(parsed!==undefined)updates[key]=parsed;
    }
    this.toggleStates.set(updates);
  }
  private booleanState(value:unknown){if(value===true||value===1||value==="1")return true;if(value===false||value===0||value==="0")return false;if(typeof value==="string"){const normalized=value.trim().toLowerCase();if(["on","open","opened","active","solved","true","yes"].includes(normalized))return true;if(["off","closed","inactive","unsolved","false","no"].includes(normalized))return false;}return undefined;}
  sound(action:"play"|"stop",sound?:"alert.mp3"|"calling.mp3"){
    this.send(`/api/rooms/${this.roomId()}/krampus/sound`,{action,sound},action==="stop"?"Звук остановлен.":"Звук запущен.");
  }
  loadHints(){
    this.http.get<VoiceHint[]>(`/api/rooms/${this.roomId()}/voice-hints`).subscribe({
      next:hints=>this.voiceHints.set(hints),
      error:error=>this.error.set(this.message(error,"Не удалось загрузить голосовые подсказки."))
    });
  }
  selectHintFile(event:Event){
    const input=event.target as HTMLInputElement;
    const file=input.files?.[0]||null;
    if(file&&file.size>6_000_000){ this.error.set("Аудиофайл должен быть не больше 6 МБ."); input.value=""; this.hintFile.set(null); this.hintFileName.set(""); return; }
    this.error.set(""); this.hintFile.set(file); this.hintFileName.set(file?.name||"");
    if(file&&!this.hintName().trim()) this.hintName.set(file.name.replace(/\.[^.]+$/,"").replaceAll("_"," "));
  }
  uploadHint(){
    const file=this.hintFile(); const name=this.hintName().trim();
    if(!file||!name||this.busy()) return;
    const contentType=this.audioType(file);
    if(!contentType){ this.error.set("Поддерживаются MP3, WAV, OGG, WebM и M4A."); return; }
    this.busy.set(true); this.error.set(""); this.notice.set("");
    const reader=new FileReader();
    reader.onerror=()=>{ this.busy.set(false); this.error.set("Не удалось прочитать аудиофайл."); };
    reader.onload=()=>{
      const data=String(reader.result).split(",",2)[1]||"";
      this.http.post<VoiceHint>(`/api/rooms/${this.roomId()}/voice-hints`,{name,fileName:file.name,contentType,data}).subscribe({
        next:hint=>{ this.busy.set(false); this.voiceHints.update(items=>[...items,hint].sort((a,b)=>a.name.localeCompare(b.name))); this.hintName.set(""); this.hintFile.set(null); this.hintFileName.set(""); this.notice.set(`Подсказка «${hint.name}» добавлена.`); },
        error:error=>{ this.busy.set(false); this.error.set(this.message(error,"Не удалось добавить подсказку.")); }
      });
    };
    reader.readAsDataURL(file);
  }
  playHint(hint:VoiceHint){ this.send(`/api/rooms/${this.roomId()}/voice-hints/${hint.id}/play`,{},`Подсказка «${hint.name}» отправлена в комнату.`); }
  previewHint(hint:VoiceHint){
    if(this.busy()) return;
    this.http.get(`/api/rooms/${this.roomId()}/voice-hints/${hint.id}/audio`,{responseType:"blob"}).subscribe({
      next:blob=>{ const url=URL.createObjectURL(blob); const audio=new Audio(url); audio.onended=()=>URL.revokeObjectURL(url); audio.onerror=()=>{ URL.revokeObjectURL(url); this.error.set("Не удалось воспроизвести подсказку."); }; void audio.play(); },
      error:error=>this.error.set(this.message(error,"Не удалось загрузить подсказку."))
    });
  }
  deleteHint(hint:VoiceHint){
    if(this.busy()||!confirm(`Удалить подсказку «${hint.name}»?`)) return;
    this.busy.set(true); this.error.set(""); this.notice.set("");
    this.http.delete(`/api/rooms/${this.roomId()}/voice-hints/${hint.id}`).subscribe({
      next:()=>{ this.busy.set(false); this.voiceHints.update(items=>items.filter(item=>item.id!==hint.id)); this.notice.set(`Подсказка «${hint.name}» удалена.`); },
      error:error=>{ this.busy.set(false); this.error.set(this.message(error,"Не удалось удалить подсказку.")); }
    });
  }
  fileSize(bytes:number){ return bytes>=1_000_000?`${(bytes/1_000_000).toFixed(1)} МБ`:`${Math.ceil(bytes/1000)} КБ`; }
  private audioType(file:File){
    const byExtension:Record<string,string>={mp3:"audio/mpeg",wav:"audio/wav",ogg:"audio/ogg",webm:"audio/webm",m4a:"audio/mp4"};
    const extension=file.name.split(".").pop()?.toLowerCase()||"";
    return byExtension[extension]||(["audio/mpeg","audio/wav","audio/x-wav","audio/ogg","audio/webm","audio/mp4","audio/x-m4a"].includes(file.type)?file.type:"");
  }
  async startTalking(event:Event){
    event.preventDefault();
    if(this.talkPending||this.voiceSocket||this.recording()||!this.roomId()) return;
    if(event instanceof KeyboardEvent && event.repeat)return;
    if(event instanceof PointerEvent){
      if(!event.isPrimary || event.button!==0)return;
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    }
    this.talkHeld=true;this.talkPending=true;
    try {
      this.notice.set("");this.voiceStatus.set("Подключение микрофона…");
      this.microphone=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});
      if(!this.talkHeld){this.closeVoice();return;}
      const supported=["audio/webm;codecs=opus","audio/webm","audio/ogg;codecs=opus","audio/ogg"].find(type=>MediaRecorder.isTypeSupported(type));
      if(!supported) throw new Error("VOICE_FORMAT_UNSUPPORTED");
      const token=sessionStorage.getItem("access_token");
      if(!token) throw new Error("UNAUTHORIZED");
      this.voiceSocket=io("/voice",{path:"/socket.io",transports:["websocket"],auth:{token},reconnection:false});
      await new Promise<void>((resolve,reject)=>{
        const timeout=setTimeout(()=>reject(new Error("VOICE_CONNECTION_TIMEOUT")),7000);
        this.voiceSocket!.once("connect_error",reject);
        this.voiceSocket!.emit("start",{roomId:this.roomId(),contentType:supported},(result:{success:boolean;error?:string})=>{
          clearTimeout(timeout);
          result?.success?resolve():reject(new Error(result?.error||"VOICE_START_FAILED"));
        });
      });
      if(!this.talkHeld){this.closeVoice();return;}
      this.recorder=new MediaRecorder(this.microphone,{mimeType:supported,audioBitsPerSecond:64000});
      this.recorder.ondataavailable=event=>{
        if(event.data.size) void event.data.arrayBuffer().then(data=>this.voiceSocket?.emit("chunk",data));
      };
      this.recorder.onerror=()=>{ this.voiceStatus.set("Ошибка записи микрофона."); this.stopTalking(); };
      this.recorder.onstop=()=>setTimeout(()=>this.voiceSocket?.emit("stop",{},()=>this.closeVoice()),300);
      this.recorder.start(250);
      this.recording.set(true); this.voiceStatus.set("Идёт передача голоса в комнату.");
    } catch(error){
      this.closeVoice();
      const code=error instanceof DOMException?error.name:error instanceof Error?error.message:"";
      if(["EMPTY_AGENT_RESPONSE","AGENT_TIMEOUT","AGENT_OFFLINE"].includes(code)){
        this.voiceStatus.set("Колонка комнаты недоступна. Проверьте питание и сеть Raspberry Pi.");
        return;
      }
      this.voiceStatus.set(code==="NotAllowedError"?"Нет разрешения на использование микрофона.":`Голосовая связь недоступна${code?` (${code})`:""}.`);
    }finally{this.talkPending=false;}
  }
  stopTalking(){
    this.talkHeld=false;
    if(!this.recording()) return;
    this.recording.set(false); this.voiceStatus.set("Завершение передачи…");
    if(this.recorder?.state!=="inactive") this.recorder?.stop(); else this.closeVoice();
  }
  private closeVoice(){
    this.voiceSocket?.emit("stop",{},()=>this.voiceSocket?.disconnect());
    this.voiceSocket?.disconnect(); this.voiceSocket=undefined;
    this.microphone?.getTracks().forEach(track=>track.stop()); this.microphone=undefined; this.recorder=undefined;
    this.recording.set(false);
    if(!this.voiceStatus().includes("недоступна")&&!this.voiceStatus().includes("разрешения")) this.voiceStatus.set("");
  }
  private send(url:string,body:unknown,success:string,onSuccess?:()=>void){
    if(this.busy()||!this.roomId()) return;
    this.busy.set(true); this.error.set(""); this.notice.set("");
    this.http.post(url,body).subscribe({
      next:()=>{ this.busy.set(false); onSuccess?.(); this.notice.set(success); },
      error:error=>{ this.busy.set(false); this.error.set(this.message(error,"Команда не доставлена.")); }
    });
  }
  saveSerialPort(){
    const path=this.serialPort().trim();
    if(this.savingSerial()||!this.roomId()||!path) return;
    this.savingSerial.set(true); this.error.set(""); this.notice.set("");
    this.http.post(`/api/rooms/${this.roomId()}/krampus/serial`,{path}).subscribe({
      next:()=>{ this.savingSerial.set(false); this.serialPort.set(path); this.notice.set(`Arduino переключена на ${path}.`); },
      error:error=>{ this.savingSerial.set(false); this.error.set(this.message(error,"Не удалось переключить порт Arduino.")); }
    });
  }
  private message(error:HttpErrorResponse,fallback:string){ return typeof error.error?.error==="string" ? `${fallback} (${error.error.error})` : fallback; }
  arduinoOnline(){ return this.agentOnline() && this.status()?.serial?.enabled===true; }
  gameState(){ return this.status()?.game?.state||String(this.status()?.["state"]||"—"); }
  serialPath(){ return this.status()?.serial?.path||"—"; }
  sensorActive(key:string,value:unknown){ if(Object.hasOwn(tableLabels,key))return value===0; if(key==="puzzle15"&&typeof value==="number")return value<=428; if(key==="bearHead"&&typeof value==="number")return value>200; return this.booleanState(value)===true; }
  sensorValue(key:string,value:unknown){
    if(key==="puzzle15"&&typeof value==="number")return value<=428?"Порог сработал":"Выше порога";
    if(key==="bearHead"&&typeof value==="number")return value>200?"Поднята":value<100?"Опущена":"Между порогами";
    if(mechanismLabels[key]&&(value===0||value===1))return mechanismLabels[key][value===1?2:1];
    if(Object.hasOwn(tableLabels,key))return value===0?"На месте":value===1?"Не на месте":"Нет данных";const state=this.booleanState(value);return state===true?"Правильно":state===false?"Не сработал":String(value??"—"); }
  sensorLabel(key:string){ return tableLabels[key]||mechanismLabels[key]?.[0]||({bearHead:"Голова медведя",puzzle15:"Пятнашки"} as Record<string,string>)[key]||key.replaceAll("_"," ").replace(/\b\w/g,char=>char.toUpperCase()); }
  logTime(line:LogLine){ const date=line.at?new Date(line.at):null; return date&&!Number.isNaN(date.getTime())?date.toLocaleTimeString("ru-RU",{hour12:false}):"—"; }
  ngOnDestroy(){ this.talkHeld=false; this.poll?.unsubscribe(); if(this.clockTimer)clearInterval(this.clockTimer); this.doorbellSocket?.disconnect(); this.closeVoice(); }
}
