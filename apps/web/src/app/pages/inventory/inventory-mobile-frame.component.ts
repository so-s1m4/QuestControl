import { Component, ViewEncapsulation, input } from "@angular/core";

@Component({
  selector: "app-inventory-mobile-frame",
  template: `
    <div class="mob-bg">
      <div class="mob">
        @if (showHeader()) {<header class="mtop">
          <div class="brand">QUEST<span>CONTROL</span></div>
          <div class="mloc"><i class="mi pin"></i>{{ locationName() }}</div>
        </header>}
        <ng-content></ng-content>
      </div>
    </div>
  `,
  styleUrl: "./inventory-mobile.css",
  encapsulation: ViewEncapsulation.None,
})
export class InventoryMobileFrameComponent {
  readonly showHeader = input(true);
  readonly locationName = input("");
}
