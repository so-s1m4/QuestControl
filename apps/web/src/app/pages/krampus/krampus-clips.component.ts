import { Component, ElementRef, Input, OnChanges, OnDestroy, SimpleChanges, ViewChild, inject, signal } from "@angular/core";
import { HttpClient, HttpErrorResponse } from "@angular/common/http";
import { Subscription } from "rxjs";

type Clip = { id:string; name:string; detail:string; seconds:number; group:"start"|"time"|"end" };

@Component({
  selector: "app-krampus-clips",
  standalone: true,
  templateUrl: "./krampus-clips.component.html",
  styleUrl: "./krampus-clips.component.css"
})
export class KrampusClipsComponent implements OnChanges, OnDestroy {
  @Input({required:true}) room = "";
  @Input() session = "";
  @Input() active = false;
  @Input() online = false;
  @Input() blocked = false;
  @ViewChild("player") private player?: ElementRef<HTMLAudioElement>;

  private http = inject(HttpClient);
  private catalogRequest?: Subscription;
  private previewRequest?: Subscription;
  private sendRequest?: Subscription;
  private get base() { return `/api/rooms/${this.room}/voice-hints`; }

  readonly groups = { start:"Перед игрой", time:"Осталось", end:"Финал" };
  clips = signal<Clip[]>([]);
  loading = signal(false);
  previewId = signal("");
  previewUrl = signal("");
  confirmId = signal("");
  sending = signal("");
  sent = signal("");
  error = signal("");
  errorId = signal("");

  ngOnChanges(changes:SimpleChanges) {
    if (changes["session"] || changes["room"]) {
      this.sent.set("");
      this.error.set("");
      this.confirmId.set("");
      this.stopPreview();
    }
    if (!this.active || this.blocked) this.stopPreview();
    if (!this.active || this.blocked || !this.online) this.confirmId.set("");
    if (this.active && this.room && !this.clips().length && !this.loading() && !this.error()) this.load();
  }

  load() {
    this.error.set("");
    this.loading.set(true);
    this.catalogRequest = this.http.get<Clip[]>(this.base + "/krampus").subscribe({
      next:clips => {
        this.clips.set(clips);
        this.loading.set(false);
        if (!clips.length) this.error.set("Записи пока недоступны.");
      },
      error:() => {
        this.loading.set(false);
        this.error.set("Не удалось загрузить список записей.");
      }
    });
  }

  duration(seconds:number) {
    return Math.floor(seconds/60) + ":" + String(seconds%60).padStart(2,"0");
  }

  stopPreview() {
    this.player?.nativeElement.pause();
    this.previewRequest?.unsubscribe();
    if (this.previewUrl()) URL.revokeObjectURL(this.previewUrl());
    this.previewUrl.set("");
    this.previewId.set("");
  }

  preview(clip:Clip) {
    const closing = this.previewId() === clip.id;
    this.stopPreview();
    this.confirmId.set("");
    this.error.set("");
    if (closing) return;
    this.previewId.set(clip.id);
    this.previewRequest = this.http.get(this.base + "/" + clip.id + "/audio", {responseType:"blob"}).subscribe({
      next:blob => this.previewUrl.set(URL.createObjectURL(blob)),
      error:() => this.previewFailed()
    });
  }

  previewFailed() {
    this.errorId.set(this.previewId());
    this.stopPreview();
    this.error.set("Не удалось прослушать запись.");
  }

  confirm(clip:Clip) {
    this.stopPreview();
    this.error.set("");
    this.confirmId.set(clip.id);
  }

  send(clip:Clip) {
    if (this.sending() || this.confirmId() !== clip.id || !this.active || !this.online || this.blocked) return;
    const session = this.session;
    this.confirmId.set("");
    this.sent.set("");
    this.sending.set(clip.id);
    this.errorId.set(clip.id);
    this.sendRequest = this.http.post<{success:boolean}>(this.base + "/" + clip.id + "/play", {}).subscribe({
      next:result => {
        this.sending.set("");
        if (session !== this.session) return;
        if (result.success) this.sent.set(clip.id);
        else this.error.set("Нет подтверждения от комнаты.");
      },
      error:(err:HttpErrorResponse) => {
        this.sending.set("");
        if (session !== this.session) return;
        this.error.set(err.status === 403 ? "Нет прав на управление комнатой."
          : err.error?.error === "VOICE_BUSY" ? "Звук занят. Дождитесь конца передачи."
          : "Комната не подтвердила получение записи «" + clip.name + "». Проверьте связь.");
      }
    });
  }

  ngOnDestroy() {
    this.stopPreview();
    this.catalogRequest?.unsubscribe();
    this.sendRequest?.unsubscribe();
  }
}
