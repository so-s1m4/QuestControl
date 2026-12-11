import {RadioComponent} from "./radio.component";
import { Component, inject, OnDestroy, signal } from "@angular/core";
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
type GameSession = { id:string; room_id:string; game_id:string|null; status:"RUNNING"|"PAUSED"|"FINISHED"|"CANCELLED"; started_at:string|null; ended_at:string|null; remaining_seconds:number|null };
type PollResult<T> = { ok:true; value:T } | { ok:false };

const tableLabels:Record<string,string>={table0:"Кристалл",table1:"Книга Теней",table2:"Кубок",table3:"Нож Атам",table4:"Крест (анкх)"};
const mechanismLabels:Record<string,[string,string,string]>={
  tableTop:["Верхний концевик крышки","Свободен","Сработал"],tableBottom:["Нижний концевик крышки","Свободен","Сработал"],
  mortar:["Ступа","Вход свободен","На датчике"],rope:["Верёвка медведя","Отпущена","Натянута"],
  ir:["ИК-вход медведя","Свободен","Объект обнаружен"],mask:["Геркон маски","Свободен","Активен"],
  bearItem:["Геркон у медведя","Свободен","Активен"],start:["Кнопка запуска","Отпущена","Нажата"],
  game:["Контроллер игры","Режим сброса","Игра идёт"],spareTable:["Резервный вход стола","LOW","HIGH"]
};
for(const n of [1,2,3,4]){
  mechanismLabels["plate"+n+"Home"]=["Диск "+n+" · позиция","Вне позиции","В позиции"];
  mechanismLabels["plate"+n+"Move"]=["Диск "+n+" · контакт движения","Свободен","Активен"];
}
const ATMOSPHERE = ["LIGHT UV","LIGHT WHITE","LIGHT OK","LIGHT OFF","LIGHT RESET","MASK SOUND"] as const;
const MECHANISMS = ["PUZZLE SOLVE","PUZZLE RESET","BEAR SOUND","BEAR OPEN","BEAR CLOSE","DOOR OPEN","DOOR CLOSE","TABLE OPEN","TABLE CLOSE","TABLE LEG OPEN","TABLE LEG CLOSE"] as const;
const OVEN = ["OVEN SOLVED","OVEN RESET","OVEN UV ON","OVEN UV OFF","OVEN LIGHT ON","OVEN LIGHT OFF","OVEN MOVE ON","OVEN MOVE OFF","OVEN FOG ON","OVEN FOG OFF"] as const;
type ToggleKey="bear"|"door"|"table"|"tableLeg"|"ovenUv"|"ovenLight"|"ovenMove"|"ovenFog";

@Component({
  selector:"app-krampus", standalone:true, imports:[RadioComponent,RouterLink,DatePipe,FormsModule],
  template:`
  <main><aside><h1>Q <span>QUESTCONTROL</span></h1><nav><a routerLink="/">Обзор</a><a routerLink="/krampus/power">Питание комнаты</a><a routerLink="/bookings">Бронирования</a><a class="sessions-nav" routerLink="/sessions">Сессии</a><a routerLink="/locations">Локации</a><a routerLink="/rooms">Комнаты</a><a routerLink="/inventory">Инвентарь</a><a routerLink="/users">Пользователи</a></nav></aside>
  <section>
    <header><div><h2>Krampus House</h2></div>
      <div class="connections"><span class="connection" [class.online]="agentOnline()">{{agentOnline()?"Pi на связи":"Pi · нет связи"}}</span><span class="connection" [class.online]="arduinoOnline()">{{arduinoOnline()?"Arduino подключена":"Arduino · нет связи"}}</span></div>
    </header>
    <nav class="room-tabs" aria-label="Разделы комнаты"><a routerLink="/krampus" aria-current="page">Управление игрой</a><a routerLink="/krampus/power">Питание комнаты</a></nav>
    @if(error()){<p class="error">{{error()}} <button class="inline" (click)="loadRoom()">Повторить</button></p>}
    @if(notice()){<p class="notice">{{notice()}}</p>}
    @if(activeDoorbellCall();as call){
      <article class="help-call" role="alert" aria-live="assertive">
        <div class="help-call-copy">
          <span class="help-pulse">!</span>
          <div><small>ВЫЗОВ С DOORBELL</small><h3>Запрошена помощь</h3><p>{{call.camera_name}} · {{call.rang_at|date:'HH:mm:ss'}}</p></div>
        </div>
        <div class="help-call-actions">
          <button class="ack-button" (click)="acknowledgeDoorbell(call)">Вызов принят</button>
        </div>
      </article>
    }
    @if(loading()){<div class="empty"><b>Подключение к Krampus…</b><span>Ищем комнату и room-agent.</span></div>}
    @else if(!roomId()){<div class="empty"><b>Комната Krampus не настроена</b><span>Создайте комнату с «Krampus» в названии и привяжите устройство с agent_id.</span></div>}
    @else{
      <div class="talk-strip">
        <button class="room-talk" [class.recording]="recording()" [attr.aria-pressed]="recording()"
          [disabled]="!roomId()" (pointerdown)="startTalking($event)" (pointerup)="stopTalking()" (pointercancel)="stopTalking()"
          (lostpointercapture)="stopTalking()" (blur)="stopTalking()" (window:blur)="stopTalking()"
          (keydown.space)="startTalking($event)" (keyup.space)="stopTalking()"
          (keydown.enter)="startTalking($event)" (keyup.enter)="stopTalking()">
          {{recording()?'Говорите · отпустите для завершения':'Удерживать и говорить'}}
        </button>
        <span role="status">{{voiceStatus()}}</span>
      </div>
      <article class="session-timer" [class.running]="activeSession()?.status==='RUNNING'">
        <div><span>ИГРОВАЯ СЕССИЯ</span><b>{{activeSession()?.status==='PAUSED'?'Пауза':activeSession()?'Игра идёт':'Новая игра'}}</b><small>{{activeSession()?roomName():'Запуск синхронизируется на всех устройствах'}}</small></div>
        <strong>{{timerText()}}</strong>
        @if(activeSession()){<button class="finish-session" [disabled]="sessionBusy()" (click)="finishSession()">{{sessionBusy()?'Завершаем…':'Завершить'}}</button>}
        @else{<label><span>Минут</span><input type="number" min="5" max="240" step="5" [ngModel]="sessionMinutes()" (ngModelChange)="sessionMinutes.set(+$event)"></label><button class="start-session" [disabled]="sessionBusy()" (click)="startSession()">{{sessionBusy()?'Запускаем…':'Начать игру'}}</button>}
        <button class="danger-solid" [disabled]="busy()" (click)="command('ESTOP',true)">Аварийный стоп</button>
      </article>

      <article class="manual-panel zone" aria-labelledby="manual-heading">
        <div class="manual-head">
          <h3 id="manual-heading">Управление комнатой</h3>
          <label>Механизм <select [ngModel]="manualGroup()" (ngModelChange)="manualGroup.set($event)">
            @for(group of manualGroups;track group.name){<option [ngValue]="group">{{group.name}}</option>}
          </select></label>
        </div>
        <div class="button-grid">
          @for(action of manualGroup().actions;track action[1]){
            <button [disabled]="busy() || !agentOnline()" (click)="manualCommand(action)">{{action[0]}}</button>
          }
        </div>
        @if(manualGroup()===manualGroups[0]){
          <p aria-live="polite">{{lidStatus()}}</p>
        }
        @if(!agentOnline()){<small>Ожидаем связь с Raspberry Pi</small>}
      </article>
      <div class="mobile-panes"><button [attr.aria-pressed]="mobilePane()==='team'" (click)="mobilePane.set('team')">Команда @if(radio.questionKey && mobilePane()!=='team'){ · Вопрос}</button><button [attr.aria-pressed]="mobilePane()==='game'" (click)="mobilePane.set('game')">Ход игры</button></div>
      @if(radio.state?.question?.kind==='help'){<p role="alert" class="help-call">Команда просит остановить игру или зовёт на помощь.</p>}
      <div class="krampus-workspace" [class.show-team]="mobilePane()==='team'"><div class="control-pane">
      <h3>Ход игры</h3>
      @if(!freshSensors()){<p role="status">{{sensorTime() ? 'Данные устарели · '+(sensorTime()|date:'HH:mm:ss') : 'Ожидаем показания датчиков'}}</p>}
      @for(zone of zones;track zone.name){
        <article class="zone"><h4>{{zone.name}}</h4>
        @for(key of zone.keys;track key){
          <div class="reading"><span>{{sensorLabel(key)}}</span><b [class.detected]="freshSensors() && sensors()[key]!=null && sensorActive(key,sensors()[key])">{{sensors()[key]==null?'Нет данных':sensorValue(key,sensors()[key])}}</b></div>
          @if(radio.observation(key,activeSession()?.id)){<small>{{radio.observation(key,activeSession()?.id)}}</small>}
        }
        @if(zone.name==='Крышка стола' && freshSensors() && sensors()['tableTop']===1 && sensors()['tableBottom']===1){<p role="alert">Противоречивые показания концевиков</p>}
        @if(zone.name==='Крышка стола' && freshSensors() && sensors()['tableTop']===0 && sensors()['tableBottom']===0){<small>Крайнее положение не подтверждено</small>}
        @if(zone.commands?.length){
          <details><summary>Действия с механизмом</summary><div class="button-grid">
            @for(action of zone.commands;track action[1]){<button [disabled]="busy()" (click)="command(action[1],action[1].includes('RESET'))">{{action[0]}}</button>}
          </div></details>
        }
        @if(zone.puzzle && radio.book?.enabled && radio.book?.cards?.length && activeSession() && radio.hasCard(zone.puzzle)){<button [disabled]="radio.busy" (click)="radio.stage(zone.puzzle)">Выбрать тему вопроса</button>}
        </article>
      }
      <details class="maintenance"><summary>Диагностика и порт Arduino</summary>      <div class="krampus-actions"><button class="start" [disabled]="busy()" (click)="command('START')">Старт контроллера</button><button [disabled]="busy()" (click)="command('STATUS')">Статус</button><button class="danger-solid" [disabled]="busy()" (click)="command('RESET',true)">Сброс</button></div>
<div class="reading"><span>Резервный вход стола</span><b>{{sensors()['spareTable']==null?'Нет данных':sensorValue('spareTable',sensors()['spareTable'])}}</b></div><h3>Serial-консоль</h3><div class="terminal">@for(line of logLines();track $index){<div><time>{{logTime(line)}}</time><b>{{line.direction||"—"}}</b><code>{{line.line||""}}</code></div>}@empty{<span>Нет данных</span>}</div>
      <div class="service-settings">
        <article class="serial-settings">
          <div><span>ARDUINO SERIAL</span><h3>Порт подключения</h3><p>Для клонов чаще всего используется <code>/dev/ttyUSB0</code>, для оригинальных плат — <code>/dev/ttyACM0</code>.</p></div>
          <label><span>Путь устройства</span><input list="serial-ports" [ngModel]="serialPort()" (ngModelChange)="serialPort.set($event)" placeholder="/dev/ttyUSB0" autocomplete="off"><datalist id="serial-ports"><option value="/dev/ttyUSB0"><option value="/dev/ttyUSB1"><option value="/dev/ttyACM0"><option value="/dev/ttyACM1"></datalist></label>
          <button [disabled]="savingSerial()||!serialPort().trim()" (click)="saveSerialPort()">{{savingSerial()?"Подключение…":"Применить порт"}}</button>
        </article>
      </div></details></div>
      <section class="communication" aria-label="Связь с командой">
        <h3>Связь с командой</h3>
      <app-krampus-radio #radio [room]="roomId()" [session]="activeSession()?.id||''"/>
          <div class="voice-hints">
            <h4>Готовые записи</h4>
            <details class="upload-details"><summary>Добавить запись</summary>
            <div class="hint-upload">
              <label>Название<input maxlength="120" placeholder="Например: Посмотрите под столом" [ngModel]="hintName()" (ngModelChange)="hintName.set($event)"></label>
              <label class="file-picker">🎵 {{hintFileName()||"Выбрать аудиофайл"}}<input type="file" accept=".mp3,.wav,.ogg,.webm,.m4a,audio/mpeg,audio/wav,audio/ogg,audio/webm,audio/mp4" (change)="selectHintFile($event)"></label>
              <button [disabled]="busy()||!hintName().trim()||!hintFile()" (click)="uploadHint()">Добавить</button>
            </div>
            </details><div class="hint-list">
              @for(hint of voiceHints();track hint.id){
                <div class="hint-row">
                  <span><b>{{hint.name}}</b><small>{{hint.file_name}} · {{fileSize(hint.size_bytes)}}</small></span>
                  <div>
                    <button class="hint-preview" title="Прослушать на этом компьютере" [disabled]="busy()" (click)="previewHint(hint)">▶</button>
                    <button class="hint-send" [disabled]="busy()||!agentOnline()" (click)="playHint(hint)">Отправить</button>
                    <button class="hint-delete" title="Удалить" [disabled]="busy()" (click)="deleteHint(hint)">×</button>
                  </div>
                </div>
              } @empty {<div class="no-hints">Сохранённых подсказок пока нет.</div>}
            </div>
          </div>
      </section></div>
    }
  </section></main>`,
  styleUrls:["./room-tabs.css"],
  styles:[`
  .connections{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px}.connection{padding:8px 12px;border-radius:20px;background:#feecef;color:#ad2436}.connection.online{background:#e4f7ed;color:#137344}.notice{padding:12px 14px;border-radius:8px;background:#ecfdf3;color:#067647}.inline{padding:4px 8px;margin-left:8px;background:transparent;color:inherit;border:1px solid currentColor;box-shadow:none}
  .help-call{display:grid;grid-template-columns:1fr auto;gap:18px;margin:20px 0;padding:20px;border:2px solid #e43d50;border-radius:14px;background:linear-gradient(135deg,#fff1f2,#fff);box-shadow:0 12px 35px #b4231830}.help-call-copy{display:flex;align-items:center;gap:14px}.help-call-copy small{color:#b42318;font-size:10px;font-weight:900;letter-spacing:.12em}.help-call-copy h3{margin:3px 0;color:#8f1d2c;font-size:25px}.help-call-copy p{margin:0;color:#7a3440}.help-pulse{display:grid;place-items:center;width:52px;height:52px;border-radius:50%;background:#d92d42;color:#fff;font-size:30px;font-weight:900;animation:help-pulse 1.2s infinite}.help-call-actions{display:flex;align-items:center;gap:8px}.help-call-actions button{white-space:nowrap}.ack-button{background:#168653}@keyframes help-pulse{50%{box-shadow:0 0 0 12px #d92d4218}}
  .summary{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:24px 0}.summary div{display:grid;gap:5px;padding:14px;background:#fff;border:1px solid #e1e5ed;border-radius:10px}.summary span{color:#6b7280;font-size:12px}.summary b{overflow:hidden;text-overflow:ellipsis}
  .session-timer{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:14px;align-items:center;margin:0 0 16px;padding:16px 18px;border:1px solid #d8deea;border-radius:12px;background:#fff}.session-timer.running{border-color:#98d9b9;background:#f2fbf6}.session-timer>div span,.session-timer>div b,.session-timer>div small{display:block}.session-timer>div span{color:#526078;font-size:9px;font-weight:900;letter-spacing:.1em}.session-timer>div b{margin-top:4px}.session-timer>div small{margin-top:3px;color:#7a8495;font-size:10px}.session-timer>strong{font-size:30px;font-variant-numeric:tabular-nums}.session-timer label{display:grid;grid-template-columns:auto 72px;align-items:center;gap:7px;color:#667085;font-size:10px}.session-timer input{width:72px;padding:9px}.session-timer button{white-space:nowrap}.start-session{background:#168653}.finish-session{background:#bd3042}
  .serial-settings{display:grid;grid-template-columns:minmax(260px,1fr) minmax(240px,360px) auto;gap:12px;align-items:center;margin:0 0 18px;padding:16px 18px;border:1px solid #d8deea;border-radius:11px;background:#fff}.serial-settings span{color:#526078;font-size:10px;font-weight:900;letter-spacing:.1em}.serial-settings h3{margin:3px 0;font-size:17px}.serial-settings p{margin:0;color:#7a8495;font-size:11px}.serial-settings input{width:100%;padding:11px;border:1px solid #cfd6e2;border-radius:8px;background:#fff}.serial-settings label{display:grid;gap:6px}.serial-settings code{font-size:11px}.serial-settings button{background:#4058df}
  .krampus-actions{display:flex;gap:10px;margin:0 0 24px}.krampus-actions button{min-width:110px}.start{background:#168653}.danger-solid{background:#bd3042!important}
  .krampus-layout{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}.control-card{background:white;border:1px solid #e1e5ed;border-radius:11px;padding:18px}.control-card h3{margin-top:0}
  .button-grid{display:flex;flex-wrap:wrap;gap:8px}.button-grid button{background:#eef1f6;color:#273248;box-shadow:none}
  .control-section{margin-top:18px}.section-label{display:block;margin-bottom:9px;color:#6b7280;font-size:11px;font-weight:800;letter-spacing:.08em;text-transform:uppercase}.secondary-danger{background:#fff0f1!important;color:#a82030!important}
  .switch-list{display:grid;gap:2px}.switch-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 0;border-bottom:1px solid #eef0f4}.switch-row:last-child{border-bottom:0}.switch-row span,.switch-row b,.switch-row small{display:block}.switch-row small{margin-top:3px;color:#7a8495;font-size:11px}.switch{position:relative;flex:0 0 48px;width:48px;height:27px;padding:0;border-radius:20px;background:#cbd1dc;box-shadow:none}.switch i{position:absolute;left:3px;top:3px;width:21px;height:21px;border-radius:50%;background:#fff;box-shadow:0 2px 5px #10182735;transition:left .18s}.switch.on{background:#168653}.switch.on i{left:24px}.switch:hover:not(:disabled){transform:none;box-shadow:none}
  .voice-hints{margin-top:20px;padding-top:16px;border-top:1px solid #e1e5ed}.voice-hints h4{margin:0}.voice-hints>p{margin:7px 0 12px;color:#6b7280;font-size:12px}.hint-upload{display:grid;grid-template-columns:1fr auto;gap:8px;align-items:end}.hint-upload label:first-child{grid-column:1/-1}.file-picker{display:flex;align-items:center;min-height:40px;padding:9px 11px;border:1px dashed #c7ceda;border-radius:8px;color:#4c5668;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.file-picker input{display:none}.hint-list{display:grid;gap:7px;margin-top:12px}.hint-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 0;border-top:1px solid #eef0f4}.hint-row>span,.hint-row b,.hint-row small{display:block;min-width:0}.hint-row>span{overflow:hidden}.hint-row b,.hint-row small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.hint-row small{margin-top:3px;color:#7a8495;font-size:10px}.hint-row>div{display:flex;gap:5px}.hint-row button{padding:7px 9px;box-shadow:none}.hint-preview{background:#eef1f6;color:#273248}.hint-send{background:#168653}.hint-delete{background:#fff0f1;color:#a82030}.no-hints{padding:12px 0;color:#7a8495;font-size:12px}
  .sensor-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}.sensor-grid article{display:flex;justify-content:space-between;background:white;padding:12px;border:1px solid #e1e5ed;border-radius:8px}.sensor-grid b{color:#b32d3e}.sensor-grid b.active{color:#168653}.empty.compact{padding:24px;margin:0}
  .sensor-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:22px}.sensor-heading h3{margin:0}.sensor-summary{display:flex;flex-wrap:wrap;gap:10px;color:#7a8495;font-size:10px}.sensor-summary span{padding:5px 8px;border-radius:7px;background:#fff;border:1px solid #e1e5ed}.sensor-summary b{color:#273248}
  .terminal{height:280px;overflow:auto;background:#101622;color:#d8dfec;border-radius:10px;padding:14px}.terminal div{display:grid;grid-template-columns:70px 55px 1fr;gap:8px;padding:3px}.terminal time{color:#78859d}.terminal b{color:#7c8cff}.terminal code{white-space:pre-wrap;overflow-wrap:anywhere}
  .service-settings{display:grid;gap:12px;margin-top:26px;padding-top:22px;border-top:1px solid #dfe3eb}.service-settings .serial-settings{margin:0}
  .krampus-workspace{display:grid;grid-template-columns:minmax(420px,44%) minmax(0,1fr);gap:18px;align-items:start}.control-pane{min-width:0}  .communication{min-width:0;padding:16px;border:1px solid var(--border,#505050);border-radius:14px}.communication h3{margin-top:0}.communication>p{font-size:.875rem}.room-talk{touch-action:none;user-select:none}.room-talk.recording{background:#bd3042}
  .krampus-workspace .summary{grid-template-columns:repeat(2,minmax(0,1fr))}.krampus-workspace .serial-settings{grid-template-columns:1fr}.krampus-workspace .serial-settings button{width:100%}.krampus-workspace .krampus-layout{grid-template-columns:1fr}
  @media(max-width:1180px){.krampus-workspace{grid-template-columns:minmax(360px,43%) minmax(0,1fr)}}
  @media(max-width:900px){.krampus-workspace{grid-template-columns:1fr}.communication{grid-row:1}}
  @media(max-width:900px){.krampus-layout{grid-template-columns:1fr}.summary{grid-template-columns:1fr 1fr}.krampus-actions{flex-wrap:wrap}}
  @media(max-width:800px){.serial-settings{grid-template-columns:1fr}.serial-settings button{width:100%}}
  @media(max-width:700px){.help-call{grid-template-columns:1fr}.help-call-actions{align-items:stretch;flex-direction:column}}
  @media(max-width:600px){.summary{grid-template-columns:1fr}.session-timer{grid-template-columns:1fr auto}.session-timer>div{grid-column:1/-1}.session-timer label{justify-self:start}.connections{justify-content:flex-start}.krampus-actions{display:grid;grid-template-columns:1fr 1fr}.krampus-actions button{width:100%;min-width:0;min-height:48px}.button-grid{display:grid;grid-template-columns:1fr 1fr}.button-grid button{min-height:44px}.hint-upload{grid-template-columns:1fr}.hint-row{align-items:stretch;flex-direction:column}.hint-row>div{display:grid;grid-template-columns:repeat(3,1fr)}.terminal div{grid-template-columns:50px 38px minmax(0,1fr);gap:5px}.control-card{padding:15px}}
  .talk-strip{position:sticky;top:0;z-index:6;display:flex;align-items:center;gap:14px;flex-wrap:wrap;background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:10px 14px;margin-bottom:12px}.talk-strip button{min-height:44px}.talk-strip span{font-size:.875rem}.talk-strip span:empty{display:none}
  :host-context(.dark-theme) .talk-strip{background:#171717;border-color:#393939}
  @media(max-width:600px){.talk-strip{gap:4px;padding:8px 12px}.talk-strip button{width:100%}.talk-strip span{font-size:12px}}
  .manual-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:12px}.manual-head h3,.manual-panel p{margin:0}.manual-head label{display:flex;align-items:center;gap:8px}.manual-panel p{margin-top:10px;font-size:.88rem}.manual-panel .button-grid button{margin:0;min-height:44px}
  .mobile-panes{display:none}.zone{padding:16px 18px;border:1px solid var(--line);border-radius:12px;background:var(--surface);margin:0 0 12px}.zone h4{margin:0 0 8px;font-size:17px}.reading{display:flex;align-items:baseline;justify-content:space-between;gap:14px;padding:8px 0}.reading+.reading{border-top:1px solid var(--line)}.reading b{text-align:right;font-size:.88rem}.detected:before{content:"";display:inline-block;width:7px;height:7px;background:#48aa74;border-radius:100%;margin-right:6px}.zone small{display:block;margin:4px 0 10px}.control-pane>h3{margin-top:0}.zone button{margin-top:6px}.maintenance>summary{margin-bottom:8px}
  @media(max-width:900px){.mobile-panes{display:flex;gap:8px;margin:12px 0}.mobile-panes button[aria-pressed=true]{text-decoration:underline;text-underline-offset:4px}.show-team .control-pane,.krampus-workspace:not(.show-team) .communication{display:none}.switch-row{flex-wrap:wrap}}
  .maintenance,.upload-details{margin-top:16px}.maintenance summary,.upload-details summary{cursor:pointer;padding:12px 0;font-weight:650}
  .krampus-actions{flex-wrap:wrap}.krampus-actions button{min-width:0}.krampus-actions button:last-child{margin-inline-start:auto}
  @media(min-width:1050px){.session-timer{grid-template-columns:minmax(0,1fr) repeat(4,auto)}.session-timer strong{font-size:38px}}
  @media(max-width:600px){.krampus-actions button:last-child{margin:0}.session-timer button{grid-column:1/-1}}
  `]
})
export class KrampusComponent implements OnDestroy {
  private http=inject(HttpClient);
  private poll?:Subscription;
  roomId=signal(""); roomName=signal(""); status=signal<KrampusStatus|null>(null);
  sensors=signal<Record<string,unknown>>({}); logLines=signal<LogLine[]>([]);
  error=signal(""); notice=signal(""); loading=signal(true); busy=signal(false);
  agentOnline=signal(false); lastUpdated=signal<Date|null>(null);
  recording=signal(false); voiceStatus=signal("Ваш голос → колонка комнаты");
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
    {name:"Стол",actions:[["Поднять крышку","TABLE OPEN"],["Опустить крышку","TABLE CLOSE"]]},
    {name:"Ножка стола",actions:[["Отключить магнит","TABLE LEG OPEN"],["Включить магнит","TABLE LEG CLOSE"]]},
    {name:"Дверь",actions:[["Открыть дверь","DOOR OPEN"],["Закрыть дверь","DOOR CLOSE"]]},
    {name:"Медведь",actions:[["Открыть медведя","BEAR OPEN"],["Закрыть медведя","BEAR CLOSE"],["Звук медведя","BEAR SOUND"]]},
    {name:"Маска",actions:[["Воспроизвести звук маски","MASK SOUND"]]},
    {name:"Пятнашки",actions:[["Засчитать пятнашки","PUZZLE SOLVE"],["Сбросить пятнашки","PUZZLE RESET"]]},
    {name:"Свет комнаты",actions:[["Ультрафиолет","LIGHT UV"],["Белый свет","LIGHT WHITE"],["Игровой свет","LIGHT OK"],["Выключить свет","LIGHT OFF"],["Сбросить свет","LIGHT RESET"]]},
    {name:"Печка",actions:[["Включить УФ","OVEN UV ON"],["Выключить УФ","OVEN UV OFF"],["Включить движение","OVEN MOVE ON"],["Выключить движение","OVEN MOVE OFF"],["Включить свет","OVEN LIGHT ON"],["Выключить свет","OVEN LIGHT OFF"],["Включить туман","OVEN FOG ON"],["Выключить туман","OVEN FOG OFF"]]},
    {name:"Звуки комнаты",actions:[["Сигнал тревоги","alert.mp3"],["Звук вызова","calling.mp3"],["Остановить звук","stop"]]}
  ];
  manualGroup=signal(this.manualGroups[0]);
  manualCommand([label,value]:string[]){
    if(value==="stop")return this.sound("stop");
    if(value==="alert.mp3"||value==="calling.mp3")return this.sound("play",value);
    if(value.endsWith("RESET")&&!confirm(label+"?"))return;
    this.send(`/api/rooms/${this.roomId()}/krampus/command`,{command:"ADMIN "+value},"Отправлена команда «"+label+"».");
  }
  lidStatus(){
    const {tableTop:top,tableBottom:bottom}=this.sensors();
    if(!this.freshSensors() || (top!==0 && top!==1) || (bottom!==0 && bottom!==1))return "Нет свежих данных о положении крышки";
    if(top===1 && bottom===1)return "Противоречивые показания концевиков";
    if(top===1)return "Крышка в верхнем положении";
    if(bottom===1)return "Крышка в нижнем положении";
    return "Крайнее положение крышки не подтверждено";
  }
  mobilePane=signal<'team'|'game'>('team');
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
  constructor(){ this.loadRoom(); this.clockTimer=setInterval(()=>this.now.set(Date.now()),1000); }

  loadRoom(){
    this.poll?.unsubscribe(); this.loading.set(true); this.error.set("");
    this.http.get<Room[]>("/api/krampus/rooms").subscribe({
      next:rooms=>{
        const room=rooms.find(r=>/krampus/i.test(r.name));
        this.loading.set(false);
        if(!room){ this.roomId.set(""); return; }
        this.roomId.set(room.id); this.roomName.set(room.location_name?`${room.name} · ${room.location_name}`:room.name); this.loadHints(); this.loadRoomGame(); this.connectDoorbell(); this.startPolling();
      },
      error:error=>{ this.loading.set(false); this.error.set(this.message(error,"Не удалось загрузить комнаты.")); }
    });
  }
  loadRoomGame(){ this.http.get<Game[]>("/api/krampus/games").subscribe({next:games=>this.roomGameId.set(games.find(game=>game.room_id===this.roomId())?.id||null)}); }
  startSession(){
    if(this.sessionBusy()||this.activeSession()) return;
    const minutes=Math.max(5,Math.min(240,Math.round(this.sessionMinutes()||60)));
    this.sessionMinutes.set(minutes); this.sessionBusy.set(true); this.error.set("");
    this.http.post<GameSession>("/api/krampus/sessions",{roomId:this.roomId(),gameId:this.roomGameId(),status:"RUNNING",startedAt:new Date().toISOString(),endedAt:null,remainingSeconds:minutes*60}).subscribe({
      next:session=>{this.activeSession.set(session);this.sessionBusy.set(false);this.notice.set("Игровая сессия и таймер запущены на всех устройствах.");this.command("START");},
      error:({status})=>{this.sessionBusy.set(false);if(status===409){this.notice.set("Сессия уже запущена на другом устройстве.");this.refreshSession();}else this.error.set("Не удалось запустить игровую сессию.");}
    });
  }
  finishSession(){ const session=this.activeSession();if(!session||this.sessionBusy())return;this.sessionBusy.set(true);this.http.patch<GameSession>(`/api/krampus/sessions/${session.id}`,{action:"FINISH"}).subscribe({next:()=>{this.activeSession.set(null);this.sessionBusy.set(false);this.notice.set("Игровая сессия завершена.");},error:()=>{this.sessionBusy.set(false);this.error.set("Не удалось завершить игровую сессию.");}}); }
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
      if(result.sessions.ok) this.activeSession.set(result.sessions.value.find(session=>session.room_id===this.roomId()&&(session.status==="RUNNING"||session.status==="PAUSED"))||null);
      if(result.doorbell.ok){
        this.doorbellCalls.set(result.doorbell.value);
        const active=result.doorbell.value.find(call=>call.status==="RINGING");
        if(active&&active.id!==this.lastDoorbellId){ this.lastDoorbellId=active.id; this.playDoorbellAlert(); }
      }
      if(this.agentOnline()){ this.lastUpdated.set(new Date()); if(!this.busy()) this.error.set(""); }
      else this.error.set("Room-agent или локальный сервер Krampus недоступен.");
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
      this.voiceStatus.set("Подключение микрофона…");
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
    if(!this.voiceStatus().includes("недоступна")&&!this.voiceStatus().includes("разрешения")) this.voiceStatus.set("Передача завершена · колонка комнаты");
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
