import assert from "node:assert/strict";
import test from "node:test";
import { CameraPresetController } from "../src/camera-preset-controller.js";

const cameraId = "camera";
const deviceId = "tuya-device";

function presetController(savedPreset, { rejectDevicePreset = false } = {}) {
  const commands = [];
  const waits = [];
  const db = {
    async query(sql, args) {
      assert.equal(args[0], cameraId);
      if (sql.includes("FROM cameras")) return { rows: [{ provider: "TUYA", external_id: deviceId }] };
      assert.match(sql, /FROM camera_presets/);
      return { rows: savedPreset ? [savedPreset] : [] };
    },
  };
  const tuya = {
    configured: true,
    async ptz(id, direction) {
      assert.equal(id, deviceId);
      commands.push(direction);
    },
    async sendCommands(id, values) {
      assert.equal(id, deviceId);
      commands.push(...values);
      if (rejectDevicePreset) throw new Error("Native preset unavailable");
    },
  };
  const controller = new CameraPresetController({
    db,
    tuya,
    wait: async (duration) => { waits.push(duration); },
  });
  return { controller, commands, waits };
}

test("camera presets retain saved settings and issue native Tuya commands", async () => {
  const stored = { id: "preset", name: "Desk", ptz_preset: "2", description: "Overlook" };
  const { controller, commands } = presetController(stored);
  assert.deepEqual(await controller.getPresets(cameraId), [stored]);
  assert.deepEqual(await controller.lookAtPreset(cameraId, "Desk"), {
    preset: "Desk", status: "completed", mode: "device_preset",
  });
  assert.deepEqual(commands, [{ code: "ptz_preset", value: "2" }]);
});

test("camera preset calibration stops each movement before starting the next one", async () => {
  const { controller, commands, waits } = presetController({
    ptz_preset: JSON.stringify({ steps: [{ direction: "LEFT", durationMs: 200 }, { direction: "DOWN" }] }),
  });
  assert.equal((await controller.lookAtPreset(cameraId, "Entrance")).mode, "calibrated_steps");
  assert.deepEqual(commands, ["LEFT", "STOP", "DOWN", "STOP"]);
  assert.deepEqual(waits, [200, 100, 400, 100, 1200]);
});

test("camera presets retain direction fallback when a native preset is unavailable", async () => {
  const { controller, commands } = presetController({ ptz_preset: "1" }, { rejectDevicePreset: true });
  assert.equal((await controller.lookAtPreset(cameraId, "Exit")).mode, "fallback_direction");
  assert.deepEqual(commands, [{ code: "ptz_preset", value: "1" }, "RIGHT", "STOP"]);
  const { controller: defaultController } = presetController();
  assert.ok((await defaultController.getPresets(cameraId)).some(({ name }) => name === "Entrance"));
});
