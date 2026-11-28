import { setTimeout as delay } from "node:timers/promises";

const defaultPresetNames = ["Entrance", "Center", "Puzzle Area", "Exit", "Corner"];

function fallbackMovement(presetName) {
  const name = presetName.toLowerCase().trim();
  if (name.includes("left") || name.includes("entrance")) return ["LEFT", 700];
  if (name.includes("right") || name.includes("exit")) return ["RIGHT", 700];
  if (name.includes("puzzle") || name.includes("corner")) return ["DOWN", 400];
  return ["UP", 300];
}

export class CameraPresetController {
  constructor({ tuya, db, wait = delay }) {
    this.tuya = tuya;
    this.db = db;
    this.wait = wait;
  }

  async getPresets(cameraId) {
    const { rows } = await this.db.query(
      "SELECT id, name, ptz_preset, description FROM camera_presets WHERE camera_id = $1 ORDER BY created_at",
      [cameraId]
    );
    if (rows.length > 0) return rows;
    return defaultPresetNames.map((name) => ({
      name,
      ptz_preset: name.toLowerCase().replace(/\s+/g, "_"),
      description: `Preset ${name}`,
    }));
  }

  async move(deviceId, direction, durationMs) {
    await this.tuya.ptz(deviceId, direction);
    if (direction === "STOP") return;
    try {
      await this.wait(durationMs);
    } finally {
      await this.tuya.ptz(deviceId, "STOP");
    }
  }

  async applyPreset(deviceId, presetName, setting) {
    if (setting.startsWith("{") && setting.endsWith("}")) {
      let calibration;
      try { calibration = JSON.parse(setting); } catch {}
      if (calibration?.direction) {
        await this.move(deviceId, calibration.direction, calibration.durationMs || 600);
        return "calibrated";
      }
      if (calibration?.steps?.length && Array.isArray(calibration.steps)) {
        for (const step of calibration.steps) {
          await this.move(deviceId, step.direction, step.durationMs || 400);
          await this.wait(100);
        }
        return "calibrated_steps";
      }
    }
    if (/^[0-9A-Za-z_-]{1,10}$/.test(setting)) {
      try {
        await this.tuya.sendCommands(deviceId, [{ code: "ptz_preset", value: setting }]);
        return "device_preset";
      } catch {
        // Some Tuya cameras accept directional commands but lack native presets.
      }
    }
    await this.move(deviceId, ...fallbackMovement(presetName));
    return "fallback_direction";
  }

  async lookAtPreset(cameraId, presetName) {
    const { rows: [camera] } = await this.db.query(
      "SELECT provider, external_id FROM cameras WHERE id = $1",
      [cameraId]
    );
    if (!camera || camera.provider !== "TUYA" || !camera.external_id) {
      throw new Error("PTZ not supported on this camera");
    }
    if (!this.tuya.configured) throw new Error("Tuya integration not configured");
    const { rows: [preset] } = await this.db.query(
      "SELECT ptz_preset FROM camera_presets WHERE camera_id = $1 AND name = $2",
      [cameraId, presetName]
    );
    const mode = await this.applyPreset(camera.external_id, presetName, String(preset?.ptz_preset || "").trim());
    await this.wait(1200);
    return { preset: presetName, status: "completed", mode };
  }
}
