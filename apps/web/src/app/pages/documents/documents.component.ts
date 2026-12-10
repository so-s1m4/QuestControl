import { EditorDrawerComponent } from "../../shared/editor-drawer.component";
import { LocationScopeService } from "../../core/location-scope.service";
import { Subscription } from "rxjs";
import { Component, ElementRef, ViewChild, computed, effect, inject, signal, untracked } from "@angular/core";
import { DatePipe, JsonPipe } from "@angular/common";
import { HttpClient } from "@angular/common/http";
import { FormsModule } from "@angular/forms";
import { RouterLink } from "@angular/router";

type Template={id:string;name:string;file_name:string;size_bytes:number;created_at:string;updated_at:string;created_by_name:string|null};
type Script={id:string;name:string;file_name:string;input_fields:string[];created_at:string;updated_at:string;created_by_name:string|null};
type User={id:string;display_name:string};
type Location={id:string;name:string};
type LibraryDocument={id:string;name:string;category:"REPORT"|"LICENSE"|"EMPLOYEE"|"OTHER";source:"UPLOADED"|"GENERATED";file_name:string;content_type:string;size_bytes:number;location_id:string|null;employee_id:string|null;location_name:string|null;employee_name:string|null;created_at:string;created_by_name:string|null};
type Signature={contentType:string;dataBase64:string;updatedAt:string};
type ReportSummary={source_entry_count:number;actual_hours:number;report_hours:number;excluded_hours:number;remaining_hours:number};
type InputPreview={report_summary:ReportSummary;[key:string]:unknown};
const INPUTS=[
  ["employee","Сотрудник","ID, имя и e-mail выбранного сотрудника"],
  ["period","Период","Дата начала и окончания отчёта"],
  ["max_hours","Лимит часов","Максимум часов, заданный при генерации"],
  ["work_entries","Все записи времени","Все реальные записи за период, связанные с бронями"],
  ["report_rows","Строки отчёта","Часы из учёта времени без дублей и пересечений, отобранные под лимит"],
  ["report_summary","Итоги расчёта","Фактические часы, часы документа, остаток и нехватка до лимита"],
  ["overflow_rows","За пределами лимита","Часы сотрудника, которые не вошли в документ"],
  ["locations","Локации","Локации, встречающиеся в записях"],
] as const;
const DEFAULT_SCRIPT=`from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo


def to_local(value, timezone):
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(ZoneInfo(timezone))


def time_value(minutes):
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def compact_note(value, limit=9):
    """Keep the 31-row form on a single A4 page without growing table rows."""
    value = " ".join(str(value or "").split())
    value = value if len(value) <= limit else value[:limit - 1].rstrip() + "…"
    # A non-breaking space prevents Word from making a second table line.
    return value.replace(" ", "\\u00a0")


def run(context):
    timezones = {item["id"]: item.get("timezone", "Europe/Vienna") for item in context.get("locations", [])}
    records = {day: {"d": str(day), "s": "00:00", "e": "00:00", "ps": "00:00", "pe": "00:00", "h": "00:00", "n": "", "intervals": [], "notes": []} for day in range(1, 32)}

    for entry in context["report_rows"]:
        timezone = timezones.get(entry["location_id"], "Europe/Vienna")
        start = to_local(entry["arrived_at"], timezone)
        end = to_local(entry["left_at"], timezone)
        note = compact_note(entry.get("booking_customer") or entry.get("booking_product") or "")
        while start.timestamp() < end.timestamp():
            midnight = datetime.combine(start.date() + timedelta(days=1), time(), start.tzinfo)
            part_end = midnight if midnight.timestamp() < end.timestamp() else end
            row = records[start.day]
            row["intervals"].append((start.timestamp(), part_end.timestamp(), start, part_end))
            if note and note not in row["notes"]:
                row["notes"].append(note)
            start = part_end

    result = {}
    for day, row in records.items():
        merged = []
        for start, end, local_start, local_end in sorted(row.pop("intervals"), key=lambda item: (item[0], item[1])):
            if merged and start <= merged[-1][1]:
                if end > merged[-1][1]:
                    merged[-1][1], merged[-1][3] = end, local_end
            else:
                merged.append([start, end, local_start, local_end])
        if merged:
            row["s"] = merged[0][2].strftime("%H:%M")
            end = merged[-1][3]
            row["e"] = "24:00" if end.day != day else end.strftime("%H:%M")
        if len(merged) == 2:
            row["ps"] = merged[0][3].strftime("%H:%M")
            row["pe"] = merged[1][2].strftime("%H:%M")
        row["h"] = time_value(round(sum(end - start for start, end, _, _ in merged) / 60))
        row["n"] = compact_note(", ".join(row.pop("notes")))
        result[f"r{day:02d}"] = row
    return result
`;

@Component({
  selector:"app-documents",standalone:true,imports:[FormsModule,RouterLink,DatePipe,JsonPipe,EditorDrawerComponent],
  template:`
<main><aside><h1>Q <span>QUESTCONTROL</span></h1><nav><a routerLink="/">Обзор</a><a routerLink="/bookings">Бронирования</a><a routerLink="/work-schedules">Графики работы</a><a class="active" routerLink="/documents">Документы</a><a routerLink="/locations">Локации</a><a routerLink="/rooms">Комнаты</a><a routerLink="/inventory">Инвентарь</a><a routerLink="/users">Пользователи</a></nav></aside>
<section><header><div><h2>Документы</h2><p>Шаблоны, Python-скрипты и данные для отчётов по броням</p></div></header>
@if(notice()){<p class="notice">{{notice()}}</p>}@if(error()){<p class="error">{{error()}}</p>}
<div class="tabs"><button [class.active]="tab()==='signature'" (click)="tab.set('signature')">Моя подпись</button>@if(canManage()){<button [class.active]="tab()==='library'" (click)="tab.set('library')">Библиотека</button><button [class.active]="tab()==='templates'" (click)="tab.set('templates')">Шаблоны</button><button [class.active]="tab()==='scripts'" (click)="tab.set('scripts')">Python-скрипты</button><button [class.active]="tab()==='preview'" (click)="tab.set('preview')">Данные для запуска</button>}</div>
@if(tab()==='signature'){
  <article class="panel signature"><div><h3>Подпись в документах</h3><p>Нарисуйте подпись прямо здесь или загрузите PNG/JPG. В дальнейшем шаблон сможет вставлять её в поле <code>{{'{{signature}}'}}</code>.</p></div>
  @if(signature()){<img [src]="signatureUrl()" alt="Ваша подпись"><div class="signature-actions"><small>Обновлена {{signature()!.updatedAt|date:'dd.MM.yyyy, HH:mm'}}</small><button class="secondary" (click)="removeSignature()">Удалить</button></div>}@else{<div class="signature-empty">Подпись ещё не добавлена</div>}
  <div class="signature-options"><button class="save" (click)="openSignaturePad()">Нарисовать подпись</button><label class="upload">{{signature()?'Заменить изображение':'Загрузить изображение'}}<input type="file" accept="image/png,image/jpeg" (change)="uploadSignature($event)"></label></div>
  @if(signaturePadOpen()){<div class="signature-pad"><div><b>Нарисуйте подпись</b><small>Мышью, пальцем или стилусом</small></div><canvas #signatureCanvas aria-label="Поле для рисования подписи" (pointerdown)="startDrawing($event)" (pointermove)="draw($event)" (pointerup)="stopDrawing($event)" (pointercancel)="stopDrawing($event)" (pointerleave)="stopDrawing($event)"></canvas><div class="signature-pad-actions"><button class="secondary" (click)="clearSignaturePad()">Очистить</button><button class="secondary" (click)="signaturePadOpen.set(false)">Отмена</button><button class="save" [disabled]="!hasInk()||saving()" (click)="saveDrawnSignature()">Сохранить подпись</button></div></div>}
  </article>
}
@if(canManage()&&tab()==='library'){
  <article class="panel"><div class="panel-title"><div><h3>Библиотека документов</h3><p>Лицензии, отчёты и другие файлы. Owner видит всё; администратор — только документы своих локаций.</p></div><button type="button" class="upload" aria-haspopup="dialog" (click)="openUpload('library')">Добавить документ</button></div></article>
  @for(group of documentGroups();track group.name){<article class="panel library-group"><h3>{{group.name}}</h3><div class="list">@for(item of group.items;track item.id){<article><div><b>{{item.name}}</b><small>{{categoryLabel(item.category)}} · {{item.file_name}} · {{formatSize(item.size_bytes)}}@if(item.employee_name){ · {{item.employee_name}}}</small></div><div><button class="secondary" (click)="downloadLibraryDocument(item)">Скачать</button><button class="danger" (click)="deleteLibraryDocument(item)">Удалить</button></div></article>}</div></article>}@empty{<article class="panel"><p class="empty">В библиотеке пока нет документов.</p></article>}
}
@if(canManage()&&tab()==='templates'){
  <article class="panel"><div class="panel-title"><div><h3>Шаблоны Word</h3><p>Загружайте <code>.docx</code>. Для повторяемой таблицы будет использоваться массив <code>rows</code>.</p></div><button type="button" class="upload" aria-haspopup="dialog" (click)="openUpload('template')">Загрузить шаблон</button></div>
  <div class="list">@for(item of templates();track item.id){<article><div><b>{{item.name}}</b><small>{{item.file_name}} · {{formatSize(item.size_bytes)}} · {{item.updated_at|date:'dd.MM.yyyy'}}</small></div><div><button class="secondary" (click)="downloadTemplate(item)">Скачать</button><button class="danger" (click)="deleteTemplate(item)">Удалить</button></div></article>}@empty{<p class="empty">Шаблонов пока нет.</p>}</div></article>
}
@if(canManage()&&tab()==='scripts'){
  <button type="button" class="save" aria-haspopup="dialog" (click)="newScript(); scriptEditorOpen.set(true)">Новый скрипт</button>
  <app-editor-drawer [opened]="scriptEditorOpen()" [heading]="editingId() ? 'Изменить Python-скрипт' : 'Новый Python-скрипт'"
    [busy]="saving()" [error]="error()" (dismissed)="scriptEditorOpen.set(false)">
    <div class="script-editor drawer-form">
      <p class="hint">Файл должен содержать функцию <code>run(context)</code>, возвращающую JSON с <code>rows</code> и дополнительными полями.</p>
  <div class="form-grid"><label>Название<input [(ngModel)]="draft.name" placeholder="Отчёт по проведённым броням"></label><label>Имя файла<input [(ngModel)]="draft.fileName" placeholder="monthly_report.py"></label><label class="file-upload">Загрузить .py<input type="file" accept=".py,text/x-python" (change)="loadPythonFile($event)"></label><label class="code-label">Код<textarea [(ngModel)]="draft.sourceCode" spellcheck="false" placeholder="def run(context):&#10;    return {&#10;        'rows': context['report_rows']&#10;    }"></textarea></label></div>
  <fieldset><legend>Контракт входных данных</legend><p>Выберите, какие ключи сервер передаст в <code>context</code>.</p><div class="contract">@for(input of inputs;track input[0]){<label><input type="checkbox" [checked]="draft.inputFields.includes(input[0])" (change)="toggleInput(input[0])"><span><b>{{input[1]}}</b><small><code>{{input[0]}}</code> · {{input[2]}}</small></span></label>}</div></fieldset>
    </div>
    <button drawerActions drawerPrimary type="button" [disabled]="saving()" (click)="saveScript()">
      {{saving()?'Сохраняем…':'Сохранить скрипт'}}
    </button>
  </app-editor-drawer>
  <article class="panel"><h3>Сохранённые скрипты</h3><div class="list">@for(item of scripts();track item.id){<article><div><b>{{item.name}}</b><small>{{item.file_name}} · получает: {{item.input_fields.join(', ')}}</small></div><div><button class="secondary" (click)="editScript(item)">Изменить</button><button class="danger" (click)="deleteScript(item)">Удалить</button></div></article>}@empty{<p class="empty">Скриптов пока нет.</p>}</div></article>
}
@if(canManage()&&tab()==='preview'){
  <article class="panel generator" (change)="inputPreview.set(null)">
    <header class="generator-heading"><div><span class="eyebrow">ГЕНЕРАТОР ОТЧЁТОВ</span><h3>Новый документ</h3><p>Источник — «Учёт рабочего времени». Пересекающиеся часы считаются один раз. Записи подбираются целиком по датам; итог может быть меньше лимита.</p></div><div class="generator-format"><span>Формат файла</span><b>{{preview.outputFormat==='pdf'?'PDF':'Word DOCX'}}</b></div></header>
    <div class="generator-grid"><div class="generator-main"><p class="form-kicker">Источник</p><div class="form-grid preview-form"><label>Шаблон<select [(ngModel)]="preview.templateId"><option value="">Выберите шаблон</option>@for(item of templates();track item.id){<option [value]="item.id">{{item.name}}</option>}</select></label><label>Python-скрипт<select [(ngModel)]="preview.scriptId"><option value="">Выберите скрипт</option>@for(item of scripts();track item.id){<option [value]="item.id">{{item.name}}</option>}</select></label><label>Сотрудник<select [(ngModel)]="preview.userId"><option value="">Выберите сотрудника</option>@for(item of users();track item.id){<option [value]="item.id">{{item.display_name}}</option>}</select></label></div><p class="form-kicker">Период и лимит</p><div class="form-grid report-period"><label>С<input type="date" [(ngModel)]="preview.from"></label><label>По<input type="date" [(ngModel)]="preview.to"></label><label>Максимум часов<input type="number" min="0.25" step="0.25" [(ngModel)]="preview.maxHours"></label></div></div><aside class="generator-side"><p class="form-kicker">Результат</p><label>Скачать как<select [(ngModel)]="preview.outputFormat"><option value="docx">Word DOCX</option><option value="pdf">PDF</option></select></label><div class="generator-note"><b>Автозаполнение</b><span>Имя и фамилия, текущая дата, подпись и строки отчёта подставятся автоматически.</span></div></aside></div>
    <label class="save-library"><input type="checkbox" [(ngModel)]="preview.saveToLibrary"><span><b>Сохранить копию в библиотеку</b><small>Документ останется доступен для вашей локации.</small></span></label>@if(preview.saveToLibrary){<div class="form-grid library-save"><label>Название в библиотеке<input [(ngModel)]="preview.libraryName" placeholder="Ежемесячный отчёт"></label><label>Категория<select [(ngModel)]="preview.libraryCategory"><option value="REPORT">Отчёт</option><option value="LICENSE">Лицензия</option><option value="EMPLOYEE">Документ сотрудника</option><option value="OTHER">Другое</option></select></label><label>Локация<select [(ngModel)]="preview.libraryLocationId"><option value="">Выберите локацию</option>@for(item of locations();track item.id){<option [value]="item.id">{{item.name}}</option>}</select></label></div>}<footer class="preview-actions"><button class="secondary" [disabled]="!preview.scriptId||!preview.userId||saving()" (click)="loadPreview()">Посмотреть данные</button><button class="save" [disabled]="!preview.templateId||!preview.scriptId||!preview.userId||saving()" (click)="generateDocument()">Скачать {{preview.outputFormat==='pdf'?'PDF':'DOCX'}} <span>→</span></button></footer>@if(inputPreview();as data){<div class="report-summary"><p><b>Источник: Учёт рабочего времени</b> · {{data.report_summary.source_entry_count}} записей</p><div><span>Фактически: <b>{{formatHours(data.report_summary.actual_hours)}}</b></span><span>В документе: <b>{{formatHours(data.report_summary.report_hours)}}</b></span><span>Не вошло: <b>{{formatHours(data.report_summary.excluded_hours)}}</b></span><span>До лимита: <b>{{formatHours(data.report_summary.remaining_hours)}}</b></span></div><p>Часы, не вошедшие в документ, остаются за сотрудником в учёте времени.</p></div><details class="report-details"><summary>Данные для скрипта</summary><pre>{{data|json}}</pre></details>}</article>
}
</section></main>
<app-editor-drawer [opened]="!!uploadKind()" [heading]="uploadKind()==='template' ? 'Загрузить шаблон Word' : 'Добавить документ'"
  [busy]="uploading()" [error]="uploadError()" (dismissed)="uploadKind.set(null)">
  @if (uploadKind(); as kind) {
    <form id="document-upload-form" class="drawer-form" (ngSubmit)="saveUpload()">
      @if (kind === 'template') {
        <label>Название шаблона<input name="templateName" [(ngModel)]="templateName" required></label>
        <label>Файл DOCX<input type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" (change)="chooseUploadFile($event)" required></label>
      } @else {
        <div class="drawer-form">
          <label>Название<input name="name" [(ngModel)]="libraryDraft.name" placeholder="Лицензия на ПО"></label><label>Категория<select name="category" [(ngModel)]="libraryDraft.category"><option value="LICENSE">Лицензия</option><option value="REPORT">Отчёт</option><option value="EMPLOYEE">Документ сотрудника</option><option value="OTHER">Другое</option></select></label><label>Локация<select name="locationId" [(ngModel)]="libraryDraft.locationId"><option value="">Выберите локацию</option>@for(item of locations();track item.id){<option [value]="item.id">{{item.name}}</option>}</select></label><label>Сотрудник <small>необязательно</small><select name="employeeId" [(ngModel)]="libraryDraft.employeeId"><option value="">Не привязывать</option>@for(item of users();track item.id){<option [value]="item.id">{{item.display_name}}</option>}</select></label>
          <label>Файл<input type="file" (change)="chooseUploadFile($event)" required></label>
        </div>
      }
    </form>
  }
  <button drawerActions drawerPrimary type="submit" form="document-upload-form" [disabled]="uploading() || !uploadFile">
    {{ uploading() ? "Загружаем…" : "Загрузить" }}
  </button>
</app-editor-drawer>
`,
  styles:[`.panel{margin-top:20px;padding:24px;border:1px solid #e1e5ed;border-radius:16px;background:#fff;box-shadow:0 8px 28px #25335008}.panel h3{margin:0;color:#182235;font-size:20px;letter-spacing:-.4px}.panel p{margin:7px 0 0;color:#667085;line-height:1.5}.tabs{display:flex;gap:8px;flex-wrap:wrap}.tabs button{padding:10px 14px;border:1px solid #d8dde7;background:#fff;color:#475467;box-shadow:none}.tabs button.active{border-color:#7d89f4;background:#f0f2ff;color:#3e4db8}.panel-title{display:flex;justify-content:space-between;gap:16px;align-items:flex-start}.upload{display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:0 14px;border-radius:9px;background:#4d5ccf;color:#fff;font-weight:700;cursor:pointer}.upload input,.file-upload input{display:none}.signature{display:grid;grid-template-columns:1fr 220px;gap:16px;align-items:center}.signature img{max-width:220px;max-height:100px;justify-self:end;object-fit:contain;border-bottom:1px solid #cbd2dd}.signature-empty{grid-column:1/-1;padding:20px;border:1px dashed #cfd5df;border-radius:10px;color:#667085}.signature-actions{display:flex;align-items:center;gap:10px;justify-self:end}.signature-actions small,.list small{display:block;margin-top:5px;color:#7a8495}.signature-options{grid-column:1/-1;display:flex;gap:10px;align-items:center}.signature-pad{grid-column:1/-1;display:grid;gap:10px;padding:15px;border:1px solid #cdd4e1;border-radius:12px;background:#f8f9fc}.signature-pad>div:first-child{display:flex;justify-content:space-between;gap:12px}.signature-pad small{color:#667085}.signature-pad canvas{display:block;width:100%;height:180px;border:1px dashed #adb8cd;border-radius:8px;background:#fff;cursor:crosshair;touch-action:none}.signature-pad-actions{display:flex;justify-content:flex-end;gap:8px}.list{display:grid;gap:8px;margin-top:18px}.list article{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:13px 14px;border:1px solid #e3e7ee;border-radius:10px}.list article>div:last-child{display:flex;gap:8px;align-items:center}.secondary,.danger{padding:8px 10px;box-shadow:none}.secondary{background:#eef1f6;color:#344054}.danger{background:#fff1f2;color:#b42318}.empty{padding:16px;text-align:center}.form-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-top:18px}.form-grid label,.generator-side>label{display:grid;gap:7px;color:#344054;font-size:12px;font-weight:800}.form-grid input,.form-grid select,.form-grid textarea,.generator-side select{width:100%;box-sizing:border-box}.file-upload{align-content:center;border:1px dashed #aeb8cc;border-radius:9px;padding:8px 12px;color:#4152c2;cursor:pointer}.code-label{grid-column:1/-1}.code-label textarea{min-height:240px;padding:12px;background:#101828;color:#e5ebf4;font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}fieldset{margin:20px 0 0;border:1px solid #dfe4ec;border-radius:10px}fieldset legend{padding:0 7px;font-weight:800}fieldset p{font-size:13px}.contract{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:14px}.contract label{display:flex;gap:9px;padding:10px;border-radius:8px;background:#f7f8fb;cursor:pointer}.contract input{width:auto;margin-top:3px}.contract small{display:block;margin-top:3px;color:#667085;font-weight:400;line-height:1.35}footer,.preview-actions{display:flex;justify-content:flex-end;gap:9px;margin-top:16px}.save{background:#4d5ccf;color:#fff}.preview-form{grid-template-columns:repeat(3,minmax(0,1fr))}.report-summary{margin:0 28px 20px;padding:16px;border:1px solid #dfe4ec;border-radius:10px;background:#f8f9fc}.report-summary>div{display:flex;flex-wrap:wrap;gap:12px 24px;margin-top:12px}.report-summary span{color:#475467;font-size:13px}.report-details{margin:0 28px 20px}.report-details summary{cursor:pointer;color:#475467;font-size:13px}pre{max-height:480px;overflow:auto;margin-top:18px;padding:16px;border-radius:10px;background:#101828;color:#dce5f5;font-size:12px}.generator{padding:0;overflow:hidden}.generator-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:28px;padding:26px 28px 22px;background:linear-gradient(112deg,#f7f8ff,#fff)}.eyebrow,.form-kicker{display:block;margin:0 0 7px;color:#6674d8;font-size:10px;font-weight:800;letter-spacing:.12em;text-transform:uppercase}.generator-heading h3{font-size:24px}.generator-heading p{max-width:650px}.generator-format{display:grid;flex:0 0 auto;gap:4px;padding:10px 14px;border:1px solid #dce1ff;border-radius:10px;background:#fff;color:#697386;font-size:10px;font-weight:800;letter-spacing:.06em;text-transform:uppercase}.generator-format b{color:#4654bd;font-size:13px;letter-spacing:0;text-transform:none}.generator-grid{display:grid;grid-template-columns:minmax(0,1fr) 245px;border-top:1px solid #e7eaf1}.generator-main{padding:22px 28px 28px}.generator-main .form-grid{margin-top:0}.form-kicker{color:#7b879a}.report-period{grid-template-columns:1fr 1fr .9fr;margin-top:0}.generator-main .form-kicker:not(:first-child){margin-top:24px}.generator-side{display:grid;align-content:start;gap:14px;padding:22px;border-left:1px solid #e7eaf1;background:#fbfcfe}.generator-side .form-kicker{margin-bottom:0}.generator-note{display:grid;gap:5px;margin-top:8px;padding-top:15px;border-top:1px solid #e4e8ef;color:#7a8495;font-size:11px;line-height:1.45}.generator-note b{color:#344054;font-size:12px}.save-library{display:flex;align-items:flex-start;gap:10px;margin:0 28px;padding:16px 0;border-top:1px solid #e7eaf1;color:#344054;cursor:pointer}.save-library input{width:auto;margin-top:3px}.save-library b,.save-library small{display:block}.save-library small{margin-top:3px;color:#7a8495;font-size:11px;font-weight:500}.library-save{margin:0 28px 6px;padding:14px 0;border-top:1px solid #eef0f4}.preview-actions{margin:0;padding:18px 28px 22px;border-top:1px solid #e7eaf1}.preview-actions .save span{margin-left:7px;font-size:17px;line-height:0}@media(max-width:760px){.panel{padding:18px}.signature{grid-template-columns:1fr}.signature img,.signature-actions{justify-self:start}.signature-options,.signature-pad-actions{align-items:stretch;flex-direction:column}.signature-options button,.signature-options .upload,.signature-pad-actions button{width:100%}.panel-title,.list article,.generator-heading{align-items:flex-start;flex-direction:column}.form-grid,.contract,.preview-form,.report-period,.generator-grid{grid-template-columns:1fr}.list article>div:last-child{width:100%;flex-wrap:wrap}.generator{padding:0}.generator-heading,.generator-main{padding:20px}.generator-side{border-top:1px solid #e7eaf1;border-left:0;padding:20px}.generator-format{width:100%}.save-library,.library-save{margin-inline:20px}.preview-actions{padding:16px 20px;align-items:stretch;flex-direction:column}.preview-actions button{width:100%}}`]
})
export class DocumentsComponent {
  private readonly scope=inject(LocationScopeService);
  private libraryRequest?:Subscription;

  http=inject(HttpClient); tab=signal<"signature"|"library"|"templates"|"scripts"|"preview">("signature");
  @ViewChild("signatureCanvas") signatureCanvas?:ElementRef<HTMLCanvasElement>;
  signature=signal<Signature|null>(null);templates=signal<Template[]>([]);scripts=signal<Script[]>([]);users=signal<User[]>([]);locations=signal<Location[]>([]);libraryDocuments=signal<LibraryDocument[]>([]);error=signal("");notice=signal("");saving=signal(false);inputPreview=signal<InputPreview|null>(null);editingId=signal<string|null>(null);
  signaturePadOpen=signal(false);hasInk=signal(false);private isDrawing=false;
  inputs=INPUTS; canManage=computed(()=>{try{const token=sessionStorage.getItem("access_token");const role=token&&JSON.parse(atob(token.split(".")[1])).role;return role==="OWNER"||role==="ADMIN"}catch{return false}});
  draft={name:"",fileName:"monthly_report.py",sourceCode:DEFAULT_SCRIPT,inputFields:["employee","period","max_hours","report_rows","locations"]};
  preview={templateId:"",scriptId:"",userId:"",from:new Date().toISOString().slice(0,7)+"-01",to:new Date().toISOString().slice(0,10),maxHours:20,outputFormat:"docx",saveToLibrary:false,libraryName:"",libraryCategory:"REPORT",libraryLocationId:""};
  libraryDraft={name:"",category:"LICENSE",locationId:"",employeeId:""};
  documentGroups=computed(()=>{const groups=new Map<string,LibraryDocument[]>();for(const item of this.libraryDocuments()){const name=item.location_name||"Без привязки к локации";groups.set(name,[...(groups.get(name)||[]),item])}return [...groups].map(([name,items])=>({name,items}))});
  constructor(){
    this.loadSignature();
    if(!this.canManage())return;
    this.loadManagerData();
    effect(onCleanup=>{
      if(!this.scope.ready())return;
      const locationId=this.scope.locationId();
      untracked(()=>{
        this.libraryDocuments.set([]);
        this.libraryDraft.locationId=locationId;
        this.preview.libraryLocationId=locationId;
        this.loadLibrary(locationId);
      });
      onCleanup(()=>this.libraryRequest?.unsubscribe());
    });
  }
  private requestError(message:string){this.error.set(message);this.saving.set(false)}
  loadSignature(){this.http.get<{signature:Signature|null}>("/api/documents/my-signature").subscribe({next:r=>this.signature.set(r.signature),error:()=>this.requestError("Не удалось загрузить подпись.")})}
  signatureUrl(){const item=this.signature();return item?`data:${item.contentType};base64,${item.dataBase64}`:""}
  uploadSignature(event:Event){const file=(event.target as HTMLInputElement).files?.[0];if(!file)return;if(!["image/png","image/jpeg"].includes(file.type)||file.size>3_000_000){this.error.set("Подойдёт PNG или JPG размером до 3 МБ.");return}this.readBase64(file,data=>this.saveSignature(file.type,data))}
  openSignaturePad(){this.error.set("");this.signaturePadOpen.set(true);this.hasInk.set(false);setTimeout(()=>this.prepareSignaturePad())}
  private prepareSignaturePad(){const canvas=this.signatureCanvas?.nativeElement;if(!canvas)return;const ratio=window.devicePixelRatio||1;const bounds=canvas.getBoundingClientRect();canvas.width=Math.round(bounds.width*ratio);canvas.height=Math.round(bounds.height*ratio);const context=canvas.getContext("2d");if(!context)return;context.scale(ratio,ratio);context.lineCap="round";context.lineJoin="round";context.lineWidth=3;context.strokeStyle="#172033";context.clearRect(0,0,bounds.width,bounds.height)}
  startDrawing(event:PointerEvent){const canvas=this.signatureCanvas?.nativeElement;if(!canvas)return;event.preventDefault();canvas.setPointerCapture(event.pointerId);const context=canvas.getContext("2d");if(!context)return;const point=this.canvasPoint(event);context.beginPath();context.moveTo(point.x,point.y);context.lineTo(point.x,point.y);context.stroke();this.isDrawing=true;this.hasInk.set(true)}
  draw(event:PointerEvent){if(!this.isDrawing)return;const context=this.signatureCanvas?.nativeElement.getContext("2d");if(!context)return;const point=this.canvasPoint(event);context.lineTo(point.x,point.y);context.stroke()}
  stopDrawing(event:PointerEvent){if(!this.isDrawing)return;this.isDrawing=false;const canvas=this.signatureCanvas?.nativeElement;if(canvas?.hasPointerCapture(event.pointerId))canvas.releasePointerCapture(event.pointerId)}
  clearSignaturePad(){this.hasInk.set(false);this.prepareSignaturePad()}
  saveDrawnSignature(){const canvas=this.signatureCanvas?.nativeElement;if(!canvas||!this.hasInk())return;this.saveSignature("image/png",canvas.toDataURL("image/png").split(",",2)[1]||"")}
  private canvasPoint(event:PointerEvent){const rect=this.signatureCanvas!.nativeElement.getBoundingClientRect();return{x:event.clientX-rect.left,y:event.clientY-rect.top}}
  private saveSignature(contentType:string,dataBase64:string){this.saving.set(true);this.http.put("/api/documents/my-signature",{contentType,dataBase64}).subscribe({next:()=>{this.notice.set("Подпись сохранена.");this.saving.set(false);this.signaturePadOpen.set(false);this.loadSignature()},error:()=>this.requestError("Не удалось сохранить подпись.")})}
  removeSignature(){this.http.delete("/api/documents/my-signature").subscribe({next:()=>{this.signature.set(null);this.notice.set("Подпись удалена.")},error:()=>this.requestError("Не удалось удалить подпись.")})}
  loadManagerData(){this.http.get<Template[]>("/api/documents/templates").subscribe({next:v=>{this.templates.set(v);if(!this.preview.templateId&&v[0])this.preview.templateId=v[0].id}});this.http.get<Script[]>("/api/documents/scripts").subscribe({next:v=>{this.scripts.set(v);if(!this.preview.scriptId&&v[0])this.preview.scriptId=v[0].id}});this.http.get<{users:User[];locations:Location[]}>("/api/work-time-options").subscribe({next:v=>{this.users.set(v.users);this.locations.set(v.locations);if(!this.preview.userId&&v.users[0])this.preview.userId=v.users[0].id}})}
  loadLibrary(locationId=this.scope.locationId()){
    this.libraryRequest?.unsubscribe();
    this.libraryRequest=this.http.get<LibraryDocument[]>("/api/documents/library",{params:locationId?{locationId}:{}})
      .subscribe({next:v=>this.libraryDocuments.set(v),error:()=>this.requestError("Не удалось загрузить библиотеку документов.")});
  }
  readonly uploadKind = signal<"library" | "template" | null>(null);
  readonly uploading = signal(false);
  readonly uploadError = signal("");
  uploadFile: File | null = null;
  templateName = "";

  openUpload(kind: "library" | "template") {
    this.uploadFile = null;
    this.uploadError.set("");
    this.templateName = "";
    this.uploadKind.set(kind);
  }

  chooseUploadFile(event: Event) {
    const file = (event.target as HTMLInputElement).files?.[0] ?? null;
    this.uploadFile = null;
    this.uploadError.set("");
    if (!file) return;
    if (this.uploadKind() === "template") {
      if (!/\.docx$/i.test(file.name) || file.size > 8_000_000) {
        this.uploadError.set("Загрузите DOCX размером до 8 МБ.");
        return;
      }
      if (!this.templateName.trim()) this.templateName = file.name.replace(/\.docx$/i, "");
    } else if (file.size > 12_000_000) {
      this.uploadError.set("Файл должен быть не больше 12 МБ.");
      return;
    }
    this.uploadFile = file;
  }

  saveUpload() {
    const file = this.uploadFile;
    const kind = this.uploadKind();
    if (!file || !kind || this.uploading()) return;
    const name = (kind === "template" ? this.templateName : this.libraryDraft.name).trim();
    if (!name || (kind === "library" && !this.libraryDraft.locationId)) {
      this.uploadError.set(kind === "template" ? "Укажите название шаблона." : "Укажите название и локацию документа.");
      return;
    }
    const libraryFields = {
      category: this.libraryDraft.category, locationId: this.libraryDraft.locationId,
      employeeId: this.libraryDraft.employeeId || null, contentType: file.type || "application/octet-stream",
    };
    this.uploadError.set("");
    this.uploading.set(true);
    const failed = () => {
      this.uploading.set(false);
      this.uploadError.set(kind === "template" ? "Не удалось сохранить шаблон." : "Не удалось сохранить документ.");
    };
    this.readBase64(file, dataBase64 => {
      const fields = {name,fileName:file.name,dataBase64};
      const request = kind === "template"
        ? this.http.post("/api/documents/templates", fields)
        : this.http.post("/api/documents/library", { ...fields, ...libraryFields });
      request.subscribe({
        next: () => {
          this.uploading.set(false);
          this.uploadKind.set(null);
          this.uploadFile = null;
          if (kind === "template") {
            this.notice.set("Шаблон сохранён.");
            this.loadManagerData();
          } else {
            this.notice.set("Документ добавлен в библиотеку.");
            this.libraryDraft = {name:"",category:"LICENSE",locationId:this.scope.locationId(),employeeId:""};
            this.loadLibrary();
          }
        },
        error: failed,
      });
    }, failed);
  }

  downloadLibraryDocument(item:LibraryDocument){this.http.get(`/api/documents/library/${item.id}/download`,{responseType:"blob"}).subscribe({next:blob=>{const url=URL.createObjectURL(blob);const link=document.createElement("a");link.href=url;link.download=item.file_name;link.click();URL.revokeObjectURL(url)},error:()=>this.requestError("Не удалось скачать документ.")})}
  deleteLibraryDocument(item:LibraryDocument){if(!confirm(`Удалить документ «${item.name}»?`))return;this.http.delete(`/api/documents/library/${item.id}`).subscribe({next:()=>this.loadLibrary(),error:()=>this.requestError("Не удалось удалить документ.")})}
  categoryLabel(category:LibraryDocument["category"]){return({REPORT:"Отчёт",LICENSE:"Лицензия",EMPLOYEE:"Документ сотрудника",OTHER:"Другое"} as const)[category]}
  deleteTemplate(item:Template){if(!confirm(`Удалить шаблон «${item.name}»?`))return;this.http.delete(`/api/documents/templates/${item.id}`).subscribe({next:()=>this.loadManagerData(),error:()=>this.requestError("Не удалось удалить шаблон.")})}
  downloadTemplate(item:Template){this.http.get(`/api/documents/templates/${item.id}/download`,{responseType:"blob"}).subscribe({next:blob=>{const url=URL.createObjectURL(blob);const link=document.createElement("a");link.href=url;link.download=item.file_name;link.click();URL.revokeObjectURL(url)},error:()=>this.requestError("Не удалось скачать шаблон.")})}
  loadPythonFile(event:Event){const file=(event.target as HTMLInputElement).files?.[0];if(!file)return;if(!file.name.endsWith(".py")||file.size>300_000){this.error.set("Загрузите Python-файл .py размером до 300 КБ.");return}file.text().then(text=>{this.draft.fileName=file.name;this.draft.sourceCode=text;if(!this.draft.name)this.draft.name=file.name.replace(/\.py$/i,"")})}
  toggleInput(key:string){this.draft.inputFields=this.draft.inputFields.includes(key)?this.draft.inputFields.filter(v=>v!==key):[...this.draft.inputFields,key]}
  readonly scriptEditorOpen = signal(false);
  newScript(){this.error.set("");this.editingId.set(null);this.draft={name:"",fileName:"monthly_report.py",sourceCode:DEFAULT_SCRIPT,inputFields:["employee","period","max_hours","report_rows","locations"]}}
  saveScript(){if(!this.draft.name||!this.draft.fileName||!this.draft.sourceCode||!this.draft.inputFields.length){this.error.set("Заполните название, файл, код и хотя бы одно поле контракта.");return}this.saving.set(true);const id=this.editingId();const request=id?this.http.put(`/api/documents/scripts/${id}`,this.draft):this.http.post("/api/documents/scripts",this.draft);request.subscribe({next:()=>{this.notice.set("Скрипт сохранён.");this.saving.set(false);this.scriptEditorOpen.set(false);this.newScript();this.loadManagerData()},error:()=>this.requestError("Не удалось сохранить скрипт.")})}
  editScript(item:Script){this.http.get<any>(`/api/documents/scripts/${item.id}`).subscribe({next:data=>{this.editingId.set(data.id);this.draft={name:data.name,fileName:data.file_name,sourceCode:data.source_code,inputFields:data.input_fields};this.error.set("");this.scriptEditorOpen.set(true)},error:()=>this.requestError("Не удалось открыть скрипт.")})}
  deleteScript(item:Script){if(!confirm(`Удалить скрипт «${item.name}»?`))return;this.http.delete(`/api/documents/scripts/${item.id}`).subscribe({next:()=>{if(this.editingId()===item.id)this.newScript();this.loadManagerData()},error:()=>this.requestError("Не удалось удалить скрипт.")})}
  loadPreview(){if(!this.validReportRange())return;this.saving.set(true);this.inputPreview.set(null);this.http.post<InputPreview>(`/api/documents/scripts/${this.preview.scriptId}/input-preview`,this.reportPayload()).subscribe({next:data=>{this.inputPreview.set(data);this.saving.set(false)},error:()=>this.requestError("Не удалось подготовить данные для скрипта.")})}
  generateDocument(){if(!this.validReportRange())return;if(this.preview.saveToLibrary&&!this.preview.libraryLocationId){this.error.set("Для сохранения в библиотеку выберите локацию.");return}this.saving.set(true);this.http.post("/api/documents/generate",this.reportPayload(),{responseType:"blob"}).subscribe({next:blob=>{const url=URL.createObjectURL(blob);const link=document.createElement("a");link.href=url;link.download=`Arbeitszeitaufzeichnung-${this.preview.from}.${this.preview.outputFormat}`;link.click();URL.revokeObjectURL(url);this.notice.set(this.preview.saveToLibrary?"Документ сформирован и добавлен в библиотеку.":"Документ сформирован.");this.saving.set(false);if(this.preview.saveToLibrary)this.loadLibrary()},error:async response=>{const message=response.error instanceof Blob?await response.error.text():"";this.requestError(message?`Не удалось сформировать документ: ${message}`:"Не удалось сформировать документ.")}})}
  private reportPayload(){return{templateId:this.preview.templateId,scriptId:this.preview.scriptId,userId:this.preview.userId,from:this.preview.from,to:this.preview.to,maxHours:Number(this.preview.maxHours),outputFormat:this.preview.outputFormat,saveToLibrary:this.preview.saveToLibrary,libraryName:this.preview.saveToLibrary&&this.preview.libraryName.trim()?this.preview.libraryName.trim():undefined,libraryCategory:this.preview.libraryCategory,libraryLocationId:this.preview.saveToLibrary&&this.preview.libraryLocationId?this.preview.libraryLocationId:null}}
  private validReportRange(){const date=/^\d{4}-\d{2}-\d{2}$/;if(!date.test(this.preview.from)||!date.test(this.preview.to)){this.error.set("Укажите даты в полях «С» и «По».");return false}if(this.preview.from>this.preview.to){this.error.set("Дата «С» не может быть позже даты «По».");return false}if(!Number.isFinite(Number(this.preview.maxHours))||Number(this.preview.maxHours)<.25){this.error.set("Укажите лимит часов не меньше 0,25.");return false}this.error.set("");return true}
  formatHours(hours:number){const minutes=Math.round(hours*60);return `${Math.floor(minutes/60)} ч ${minutes%60} мин`}
  formatSize(bytes:number){return bytes<1024*1024?`${Math.round(bytes/1024)} КБ`:`${(bytes/1024/1024).toFixed(1)} МБ`}
  private readBase64(file:File,done:(value:string)=>void,failed?:()=>void){const reader=new FileReader();reader.onload=()=>done(String(reader.result).split(",",2)[1]||"");if(failed)reader.onerror=failed;reader.readAsDataURL(file)}
}
