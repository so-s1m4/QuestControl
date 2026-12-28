"""Private, read-only camera source adapter. No Home Assistant HTTP routes."""
import asyncio
import json
import os
from pathlib import Path

from aiohttp import web
from homeassistant.components.camera import async_get_stream_source
from homeassistant.const import EVENT_HOMEASSISTANT_STOP
from homeassistant.helpers import entity_registry as er

DOMAIN = "questcontrol_stream"


async def async_setup(hass, config):
    directory = Path(hass.config.path(DOMAIN))
    socket = directory / "bridge.sock"
    approved = json.loads(await hass.async_add_executor_job((directory / "approved.json").read_text))
    registry = er.async_get(hass)

    def cameras():
        for entity, identifier in approved.items():
            entry = registry.async_get(entity)
            if (not entry or entry.id != identifier or not entity.startswith("camera.")
                    or entry.platform != "tuya" or entry.disabled_by):
                continue
            state = hass.states.get(entity)
            available = bool(state and state.state not in ("unknown", "unavailable", "off"))
            name = state and state.attributes.get("friendly_name")
            yield {"id": entity, "name": (name or entity)[:160], "available": available}

    async def inventory(request):
        return web.json_response(list(cameras()))

    async def allocate(request):
        entity = request.match_info["entity"]
        camera = next((item for item in cameras() if item["id"] == entity), None)
        if not camera:
            raise web.HTTPNotFound()
        if not camera["available"]:
            raise web.HTTPConflict()
        try:
            async with asyncio.timeout(12):
                url = await async_get_stream_source(hass, entity)
            if url and url.startswith(("rtsp://", "rtsps://")):
                return web.json_response({"url": url}, headers={"Cache-Control": "no-store"})
        except Exception:
            # RTSP errors may contain temporary Tuya credentials.
            pass
        raise web.HTTPBadGateway()

    app = web.Application(client_max_size=1024)
    app.router.add_get("/cameras", inventory)
    app.router.add_post("/source/{entity}", allocate)
    runner = web.AppRunner(app, access_log=None, shutdown_timeout=2)
    await runner.setup()
    await web.UnixSite(runner, str(socket)).start()
    os.chown(socket, -1, 65532)
    os.chmod(socket, 0o660)

    async def shutdown(event):
        await runner.cleanup()

    hass.bus.async_listen_once(EVENT_HOMEASSISTANT_STOP, shutdown)
    return True
