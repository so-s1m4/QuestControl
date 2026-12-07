import { Component, ElementRef, afterNextRender, input, output, viewChild } from "@angular/core";

@Component({
  selector: "app-inventory-dialog",
  standalone: true,
  template: `
    <dialog #dialog aria-labelledby="inventory-dialog-title" (cancel)="cancel($event)" (click)="backdrop($event)">
      <header><h2 id="inventory-dialog-title">{{ heading() }}</h2><button type="button" aria-label="Закрыть" (click)="dismiss()" [disabled]="busy()">×</button></header>
      <ng-content />
    </dialog>
  `,
  styles: `
    dialog{box-sizing:border-box;width:min(560px,calc(100vw - 32px));margin:clamp(72px,17vh,155px) auto auto;padding:22px;border:1px solid var(--inv-line,#484846);border-radius:15px;max-height:calc(100dvh - clamp(72px,17vh,155px) - 22px);overflow:auto;background:var(--inv-panel,#1a1a1a);color:var(--inv-text,#efefeb);box-shadow:0 14px 40px #0008}
    dialog::backdrop{background:#0009}
    header{display:flex;align-items:center;justify-content:space-between;margin-bottom:17px}
    h2{margin:0;font:700 20px/1.3 Manrope,Arial,sans-serif;letter-spacing:-.65px}
    header button{border:0;background:transparent;color:inherit;padding:5px 10px;box-shadow:none;font-size:21px}
    @media(min-width:1001px){dialog{left:280px}}
    @media(min-width:761px) and (max-width:1000px){dialog{left:228px}}
  `,
})
export class InventoryDialogComponent {
  heading = input.required<string>();
  busy = input(false);
  dismissed = output<void>();
  private element = viewChild.required<ElementRef<HTMLDialogElement>>("dialog");

  constructor() {
    afterNextRender(() => this.element().nativeElement.showModal());
  }

  dismiss() { if (!this.busy()) this.dismissed.emit(); }
  cancel(event: Event) { event.preventDefault(); this.dismiss(); }
  backdrop(event: MouseEvent) {
    const dialog = this.element().nativeElement;
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) this.dismiss();
  }
}
