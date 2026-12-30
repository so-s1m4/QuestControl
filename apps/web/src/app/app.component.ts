import { ActiveSessionsComponent } from "./active-sessions.component";
import { Component, ElementRef, HostListener, computed, inject, signal, viewChild } from "@angular/core";
import { NgTemplateOutlet } from "@angular/common";
import { HttpClient } from "@angular/common/http";
import { FormsModule } from "@angular/forms";
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from "@angular/router";
import { filter } from "rxjs";
import { LocationScopeService } from "./core/location-scope.service";

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

@Component({
  selector: "app-root",
  standalone: true,
  imports: [ActiveSessionsComponent, RouterOutlet, RouterLink, RouterLinkActive, FormsModule, NgTemplateOutlet],
  host: { "[class.standalone-app]": "isStandalone()" },
  templateUrl: "./app.component.html",
  styleUrl: "./app-navigation.css",
})
export class AppComponent {
  private router = inject(Router);
  private http = inject(HttpClient);
  readonly locationScope = inject(LocationScopeService);
  showLogout = signal(this.managementRoute(window.location.pathname));
  private moreDialog = viewChild<ElementRef<HTMLDialogElement>>("moreDialog");
  private sheetPointerStart: number | null = null;
  private sheetPointerTravel = 0;
  readonly currentUrl = signal(this.router.url);
  readonly moreOpen = signal(false);
  readonly mobileProfileOpen = signal(false);
  readonly darkMode = signal(localStorage.getItem("questcontrol.theme") === "dark");
  readonly isOwner = signal(false);
  readonly isAdmin = signal(false);
  readonly canUseWorkTime = signal(false);
  readonly canUseInventory = signal(false);
  readonly isCameraViewer = signal(false);
  readonly exactRoute = { paths: "exact", queryParams: "ignored", matrixParams: "ignored", fragment: "ignored" } as const;

  readonly workLinks = computed(() => [
    { path: "/bookings", label: "Брони", icon: "calendar" },
    ...(this.canUseWorkTime() ? [{ path: "/work-schedules", label: "График", icon: "clock" }] : []),
  ]);
  readonly teamLinks = [{ path: "/users", label: "Пользователи", icon: "team" }];
  readonly locationsLink = { path: "/locations", label: "Локации", icon: "pin" };
  readonly integrationsLink = { path: "/integrations", label: "Интеграции", icon: "link" };
  readonly backupLink = { path: "/backups", label: "Резервные копии", icon: "backup" };
  readonly siteLinks = computed(() => [
    this.locationsLink,
    ...(this.isAdmin() ? [this.integrationsLink] : []),
    ...(this.isOwner() ? [this.backupLink] : []),
  ]);
  readonly mobileSiteLinks = computed(() => [
    this.locationsLink,
    ...(this.isAdmin() ? [...this.teamLinks, this.integrationsLink] : []),
    ...(this.isOwner() ? [this.backupLink] : []),
  ]);
  readonly recordsLinks = computed(() => [
    { path: "/documents", label: "Документы", icon: "file" },
    { path: "/compliance", label: "Аудиты", icon: "check" },
    ...(this.canUseInventory() ? [{ path: "/inventory", label: "Инвентарь", icon: "box" }] : []),
  ]);
  readonly roomsActive = computed(() => /^\/(rooms|krampus|vr-sankt-poelten)([/?#]|$)/.test(this.currentUrl()));
  readonly adminActive = computed(() =>
    [...this.teamLinks, ...this.siteLinks(), ...this.recordsLinks()].some(link => this.currentPath() === link.path)
    || this.currentPath() === "/telegram",
  );
  readonly moreActive = computed(() => !["/", ...this.workLinks().map(link => link.path)].includes(this.currentPath()));
  private readonly currentPath = computed(() => this.currentUrl().split(/[?#]/, 1)[0]);

  isStandalone = signal(window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);
  installPrompt = signal<InstallPromptEvent | null>(null);

  constructor() {
    this.applyTheme();
    this.updateManagementClass();
    this.router.events.pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd)).subscribe((event) => {
      this.showLogout.set(this.managementRoute(event.urlAfterRedirects));
      this.currentUrl.set(event.urlAfterRedirects);
      this.closeNavigation();
      this.updateManagementClass();
    });
  }

  openMore() {
    this.mobileProfileOpen.set(false);
    this.moreDialog()?.nativeElement.showModal();
    this.moreOpen.set(true);
  }

  closeMore() {
    this.resetSheetDrag();
    this.moreDialog()?.nativeElement.close();
    this.moreOpen.set(false);
  }

  @HostListener("window:resize")
  closeOffscreenNavigation() {
    if (window.matchMedia("(min-width: 761px)").matches) {
      this.closeMore();
    } else {
      this.closeDesktopMenu();
    }
  }

  closeDesktopMenu() {
    this.desktopMenu?.hidePopover();
    this.desktopMenu = null;
  }

  private desktopMenu: HTMLElement | null = null;

  trackDesktopMenu(event: Event) {
    const menu = event.currentTarget as HTMLElement;
    if (menu.matches(":popover-open")) this.desktopMenu = menu;
    else if (this.desktopMenu === menu) this.desktopMenu = null;
  }

  private closeNavigation() {
    this.closeDesktopMenu();
    this.closeMore();
  }

  startSheetDrag(event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0) return;
    this.sheetPointerStart = event.clientY;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  moveSheetDrag(event: PointerEvent) {
    if (this.sheetPointerStart === null) return;
    this.sheetPointerTravel = Math.max(0, event.clientY - this.sheetPointerStart);
    this.moreDialog()?.nativeElement.style.setProperty("--sheet-drag", `${this.sheetPointerTravel}px`);
  }

  finishSheetDrag() {
    if (this.sheetPointerTravel > 75) this.closeMore();
    else this.resetSheetDrag();
  }

  resetSheetDrag() {
    this.sheetPointerStart = null;
    this.sheetPointerTravel = 0;
    this.moreDialog()?.nativeElement.style.removeProperty("--sheet-drag");
  }

  @HostListener("window:beforeinstallprompt", ["$event"])
  captureInstallPrompt(event: Event) {
    event.preventDefault();
    this.installPrompt.set(event as InstallPromptEvent);
  }

  @HostListener("window:appinstalled")
  installed() {
    this.installPrompt.set(null);
    this.isStandalone.set(true);
  }

  toggleTheme() {
    this.darkMode.update(value=>!value);
    localStorage.setItem("questcontrol.theme",this.darkMode()?"dark":"light");
    this.applyTheme();
  }

  private applyTheme() {
    document.documentElement.classList.toggle("dark-theme",this.darkMode());
  }

  logout() {
    this.closeNavigation();
    document.body.classList.remove("management-user");
    document.body.classList.remove("management-shell");
    this.locationScope.clear();
    sessionStorage.removeItem("access_token");
    localStorage.removeItem("refresh_token");
    localStorage.removeItem("questcontrol.selectedCameras");
    void this.router.navigateByUrl("/login");
  }

  private updateManagementClass() {
    document.body.classList.toggle("management-shell", this.showLogout());
    try {
      const token = sessionStorage.getItem("access_token");
      const claims = token ? JSON.parse(atob(token.split(".")[1].replace(/-/g,"+").replace(/_/g,"/"))) : {};
      const role = claims.role ?? null;
      const admin = role === "OWNER" || role === "ADMIN";
      this.isOwner.set(role === "OWNER");
      this.isAdmin.set(admin);
      this.canUseWorkTime.set(admin || role === "OPERATOR");
      this.canUseInventory.set(admin || role === "TECHNICIAN" || role === "OPERATOR");
      this.isCameraViewer.set(role === "CAMERA_VIEWER");
      const useScope = this.showLogout() && !this.isCameraViewer() && Boolean(token);
      this.locationScope.sync(useScope ? String(claims.sub || role || "session") : "", this.currentUrl());
      document.body.classList.toggle("management-user", admin);
    } catch {
      this.isOwner.set(false);
      this.isAdmin.set(false);
      this.canUseWorkTime.set(false);
      this.canUseInventory.set(false);
      this.isCameraViewer.set(false);
      this.locationScope.clear();
      document.body.classList.remove("management-user");
    }
  }

  private managementRoute(url: string) {
    const path = url.split(/[?#]/, 1)[0];
    return path !== "/camera-access" && path !== "/krampus-team" && path !== "/krampus-radio" && path !== "/login" && path !== "/compliance/capture" && path !== "/inventory/phone" && path !== "/inventory/register"
      && !path.startsWith("/reception/checkin");
  }

  async installApp() {
    const installPrompt = this.installPrompt();
    if (installPrompt) {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      if (choice.outcome === "accepted") this.installPrompt.set(null);
      return;
    }
    const appleDevice = /iphone|ipad|ipod/i.test(navigator.userAgent);
    alert(appleDevice
      ? "В Safari нажмите «Поделиться», затем «На экран Домой». QuestControl будет открываться как приложение."
      : "Откройте меню браузера и выберите «Установить приложение» или «Добавить на главный экран».");
  }

  changePassword() {
    this.closeNavigation();
    const currentPassword = prompt("Введите текущий пароль:");
    if (currentPassword === null) return;
    const newPassword = prompt("Введите новый пароль (минимум 12 символов):");
    if (newPassword === null) return;
    if (newPassword.length < 12) {
      alert("Новый пароль должен содержать минимум 12 символов.");
      return;
    }
    const confirmation = prompt("Повторите новый пароль:");
    if (confirmation !== newPassword) {
      alert("Пароли не совпадают.");
      return;
    }
    this.http.patch("/api/auth/password", { currentPassword, newPassword }).subscribe({
      next: () => { alert("Пароль изменён. Войдите заново."); this.logout(); },
      error: ({ error }) => alert(error?.error === "CURRENT_PASSWORD_INVALID" ? "Текущий пароль указан неверно." : "Не удалось изменить пароль."),
    });
  }
}
