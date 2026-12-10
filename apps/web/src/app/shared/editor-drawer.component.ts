import { Component, ElementRef, ViewEncapsulation, effect, input, output, viewChild } from "@angular/core";

@Component({
  selector: "app-editor-drawer",
  standalone: true,
  encapsulation: ViewEncapsulation.None,
  styleUrl: "./editor-drawer.component.css",
  template: `
    <dialog #panel class="editor-drawer" [attr.aria-label]="heading()"
      (cancel)="cancel($event)" (click)="dismissOnBackdrop($event)">
      <div class="editor-drawer-layout" [attr.aria-busy]="busy()">
        <header class="editor-drawer-header">
          <h2 tabindex="-1" autofocus>{{ heading() }}</h2>
          <button type="button" class="editor-drawer-close" aria-label="Закрыть" [disabled]="busy()" (click)="dismiss()">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </header>
        <div class="editor-drawer-fields">
          <ng-content />
        </div>
        <footer class="editor-drawer-footer">
          @if (error()) { <p class="error" role="alert">{{ error() }}</p> }
          <div class="editor-drawer-actions">
            <button type="button" class="editor-drawer-cancel" [disabled]="busy()" (click)="dismiss()">{{ cancelLabel() }}</button>
            <ng-content select="[drawerActions]" />
          </div>
        </footer>
      </div>
    </dialog>
  `,
})
export class EditorDrawerComponent {
  readonly heading = input.required<string>();
  readonly opened = input.required<boolean>();
  readonly busy = input(false);
  readonly error = input("");
  readonly cancelLabel = input("Отмена");
  readonly dismissed = output<void>();
  private readonly panel = viewChild<ElementRef<HTMLDialogElement>>("panel");

  constructor() {
    effect(() => {
      const dialog = this.panel()?.nativeElement;
      const opened = this.opened();
      if (!dialog || dialog.open === opened) return;
      if (opened) dialog.showModal();
      else dialog.close();
    });
  }

  dismiss() {
    if (!this.busy()) this.dismissed.emit();
  }

  cancel(event: Event) {
    event.preventDefault();
    this.dismiss();
  }

  dismissOnBackdrop(event: MouseEvent) {
    const dialog = this.panel()?.nativeElement;
    if (!dialog || event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) this.dismiss();
  }
}
