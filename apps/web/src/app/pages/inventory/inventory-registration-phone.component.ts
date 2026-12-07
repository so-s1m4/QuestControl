import { HttpClient, HttpErrorResponse } from "@angular/common/http";
import { Component, DestroyRef, computed, inject, signal } from "@angular/core";
import { ActivatedRoute, RouterLink } from "@angular/router";
import { firstValueFrom, timeout } from "rxjs";
import { decodeImageQr, QrScannerComponent } from "../../shared/qr-scanner.component";
import { InventoryMobileFrameComponent } from "./inventory-mobile-frame.component";
import { inventoryIdentity } from "./inventory-display";
import { normalizePhoto, toBase64 } from "./inventory-photo";
import { equipmentCode } from "./inventory-count-scanner.component";

type Asset = {
  id: string;
  item_name: string;
  expected_storage: string;
  zone_name: string | null;
  qr_code?: string;
  registration_photo_required: boolean;
  check_id: string | null;
  verdict: "ACCEPTED" | "REWORK" | "NONCOMPLIANT" | null;
  explanation: string | null;
};
type Inventory = { canManageAssets: boolean; assets: Asset[] };
type Stage = "scan" | "manual" | "choice" | "photo" | "verify" | "accepted" | "retake";
const api = "/api/inventory/electronics";

@Component({
  selector: "app-inventory-registration-phone",
  imports: [QrScannerComponent, InventoryMobileFrameComponent, RouterLink],
  templateUrl: "./inventory-registration-phone.component.html",
})
export class InventoryRegistrationPhoneComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly http = inject(HttpClient);
  private readonly destroy = inject(DestroyRef);
  readonly locationId = this.route.snapshot.queryParamMap.get("locationId") || "";
  readonly locationName = signal("");
  readonly assets = signal<Asset[]>([]);
  readonly asset = signal<Asset | null>(null);
  readonly stage = signal<Stage>("scan");
  readonly busy = signal(false);
  readonly ready = signal(false);
  readonly error = signal("");
  readonly success = signal("");
  readonly filter = signal("");
  readonly matches = computed(() => {
    const term = this.filter().trim().toLowerCase();
    return term
      ? this.assets().filter((a) => a.id.toLowerCase() === term || this.identity(a).code.toLowerCase() === term)
      : [];
  });
  readonly preview = signal("");
  readonly identity = (a: Asset) => inventoryIdentity(a.id, a.item_name);
  private requiredId = this.route.snapshot.queryParamMap.get("assetId") || "";
  private checkId = "";
  private polling = false;
  readonly ignoredCode = signal("");

  constructor() {
    void this.load();
    const timer = setInterval(() => {
      if (!document.hidden && this.stage() === "verify") void this.poll();
    }, 2300);
    this.destroy.onDestroy(() => {
      clearInterval(timer);
      this.clearPreview();
    });
  }

  private readInventory() {
    return firstValueFrom(
      this.http.get<Inventory>(api, { params: { locationId: this.locationId } }).pipe(timeout(15000)),
    );
  }

  async load() {
    if (!this.locationId) {
      this.error.set("Для регистрации выберите локацию в реестре.");
      return;
    }
    this.error.set("");
    try {
      const [data, locations] = await Promise.all([
        this.readInventory(),
        firstValueFrom(this.http.get<{ id: string; name: string }[]>("/api/locations")),
      ]);
      if (this.destroy.destroyed) return;
      if (!data.canManageAssets) {
        this.error.set("Для постановки на учёт нужны права техника или администратора.");
        return;
      }
      this.assets.set(data.assets);
      this.locationName.set(locations.find((l) => l.id === this.locationId)?.name || "");
      this.ready.set(true);
    } catch {
      this.error.set("Не удалось загрузить технику локации.");
    }
  }

  expect(asset: Asset) {
    this.requiredId = asset.id;
    this.success.set("Отсканируйте наклейку предмета " + this.identity(asset).code + ".");
    this.stage.set("scan");
    this.error.set("");
  }

  async scan(raw: string) {
    if (!this.ready() || this.busy() || this.stage() !== "scan") return;
    this.error.set("");
    const code = raw.trim().toLowerCase();
    if (!equipmentCode.test(code)) {
      this.error.set("Это не QR оборудования QuestControl.");
      return;
    }
    this.busy.set(true);
    try {
      const data = await this.readInventory();
      if (this.destroy.destroyed) return;
      this.assets.set(data.assets);
      const asset = data.assets.find((a) => a.qr_code === code);
      if (!asset || (this.requiredId && this.requiredId !== asset.id)) {
        this.error.set(asset ? "Это наклейка другого предмета." : "Наклейка не найдена в этой локации.");
        return;
      }
      const result = await firstValueFrom(
        this.http
          .post<{ registration_photo_required: boolean }>(api + "/assets/" + asset.id + "/scan", { code })
          .pipe(timeout(15000)),
      );
      if (this.destroy.destroyed) return;
      this.asset.set({
        ...asset,
        registration_photo_required: result.registration_photo_required ?? asset.registration_photo_required,
      });
      this.checkId = asset.check_id || "";
      this.success.set("");
      this.ignoredCode.set(code);
      if (asset.check_id && !asset.verdict) this.stage.set("verify");
      else if (asset.verdict === "ACCEPTED") this.stage.set("accepted");
      else if (!this.asset()?.registration_photo_required) this.stage.set("choice");
      else this.stage.set(asset.verdict ? "retake" : "photo");
      if (asset.check_id && ["accepted", "verify", "retake"].includes(this.stage()))
        void this.readPreview(asset.id, asset.check_id);
    } catch {
      this.error.set("Не удалось подтвердить наклейку. Попробуйте ещё раз.");
    } finally {
      this.busy.set(false);
    }
  }

  next() {
    const a = this.asset();
    this.success.set(
      a
        ? this.identity(a).code +
            " · " +
            this.identity(a).name +
            (a.registration_photo_required && !a.verdict ? " · Фото на проверке" : " · На учёте")
        : "",
    );
    this.asset.set(null);
    this.requiredId = "";
    this.checkId = "";
    this.error.set("");
    this.clearPreview();
    this.filter.set("");
    this.stage.set("scan");
  }

  private clearPreview() {
    if (this.preview()) URL.revokeObjectURL(this.preview());
    this.preview.set("");
  }
  private async readPreview(assetId: string, checkId: string) {
    try {
      const photo = await firstValueFrom(
        this.http.get(api + "/assets/" + assetId + "/checks/" + checkId + "/photo", { responseType: "blob" }),
      );
      if (this.destroy.destroyed || this.asset()?.id !== assetId || this.checkId !== checkId) return;
      this.clearPreview();
      this.preview.set(URL.createObjectURL(photo));
    } catch {
      /* The verdict remains available while the preview is offline. */
    }
  }

  async upload(file: Blob) {
    const a = this.asset();
    if (!a || this.busy()) return;
    this.busy.set(true);
    this.error.set("");
    try {
      const photo = await normalizePhoto(file);
      const photoCode = await decodeImageQr(photo).catch(() => null);
      const result = await firstValueFrom(
        this.http
          .post<{ id: string }>(api + "/assets/" + a.id + "/photo", {
            mimeType: photo.type,
            base64: await toBase64(photo),
            ...(photoCode ? { photoCode } : {}),
          })
          .pipe(timeout(45000)),
      );
      if (this.destroy.destroyed) return;
      this.clearPreview();
      this.preview.set(URL.createObjectURL(photo));
      this.checkId = result.id;
      this.asset.set({ ...a, verdict: null, check_id: result.id });
      this.stage.set("verify");
      void this.poll();
    } catch (e) {
      const reason = e instanceof HttpErrorResponse ? e.error?.error : "";
      this.error.set(
        reason === "PHOTO_LABEL_MISMATCH"
          ? "На снимке наклейка другого предмета."
          : "Не удалось сохранить снимок. Попробуйте ещё раз.",
      );
    } finally {
      this.busy.set(false);
    }
  }

  private async poll() {
    const a = this.asset(),
      id = this.checkId;
    if (!a || !id || this.polling) return;
    this.polling = true;
    try {
      const checks = await firstValueFrom(
        this.http
          .get<
            { id: string; verdict: Asset["verdict"]; explanation: string | null }[]
          >(api + "/assets/" + a.id + "/checks")
          .pipe(timeout(10000)),
      );
      if (this.destroy.destroyed || this.asset()?.id !== a.id || this.checkId !== id || this.stage() !== "verify")
        return;
      const result = checks.find((c) => c.id === id);
      if (result?.verdict) {
        this.asset.set({ ...a, verdict: result.verdict, explanation: result.explanation });
        this.stage.set(result.verdict === "ACCEPTED" ? "accepted" : "retake");
      }
    } catch {
      /* Poll again when connectivity returns. */
    } finally {
      this.polling = false;
    }
  }
}
