import { Component, ViewEncapsulation, input } from "@angular/core";

@Component({
  selector: "app-inventory-mobile-frame",
  template: `
    <div class="mob-bg">
      <div class="mob">
        <header class="mtop">
          <div class="brand">QUEST<span>CONTROL</span></div>
          <div class="mloc"><i class="mi pin"></i>{{ locationName() }}</div>
        </header>
        <ng-content></ng-content>
      </div>
    </div>
  `,
  styleUrl: "./inventory-mobile.css",
  encapsulation: ViewEncapsulation.None,
})
export class InventoryMobileFrameComponent {
  readonly locationName = input("");
}
