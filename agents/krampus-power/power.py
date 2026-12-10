"""Krampus power helper. Called by the room agent, or interactively with login."""
import fcntl
import json
import os
import subprocess
import sys
import time
from getpass import getpass
from pathlib import Path
from urllib.request import Request, urlopen

from lumisync.accounts.tuya_mobile import TuyaMobileClient, _json_value, _schema_functions
from lumisync.accounts.errors import AccountError
from lumisync.accounts.mobile_app_profiles import builtin_profile

DEVICE = "bf892fbe6d97c1cd43wnu0"
STATE = Path("/var/lib/quest-control-agent/krampus-power")
SESSION = STATE / "session.json"
USB_PORTS = [*Path("/sys/bus/usb/devices/1-1:1.0").glob("*-port*/disable"),
             *Path("/sys/bus/usb/devices/2-0:1.0").glob("*-port*/disable")]


def records(value):
    value = _json_value(value)
    if isinstance(value, dict):
        if any(k in value for k in ("devId", "productId", "id")):
            yield value
        else:
            for child in value.values():
                yield from records(child) if isinstance(child, (dict, list)) else ()
    elif isinstance(value, list):
        yield from (row for row in value if isinstance(row, dict))


def usb_state():
    bits = {p.read_text().strip() for p in USB_PORTS}
    if len(USB_PORTS) == 8 and len(bits) == 1:
        return {"0": True, "1": False}.get(bits.pop())
    return None


def idle():
    with urlopen("http://127.0.0.1:8001/api/sensors", timeout=3) as response:
        s = json.load(response)
    return s.get("stale") is False and s.get("values", {}).get("game") == 0


def reconnect_arduino():
    serial = Path("/dev/serial/by-id/usb-Arduino__www.arduino.cc__0042_1453130333435161F092-if00")
    for _ in range(12):
        if serial.exists():
            break
        time.sleep(0.5)
    if not serial.exists():
        raise ValueError("Arduino не появилась после включения USB")
    def fresh():
        with urlopen("http://127.0.0.1:8001/api/sensors", timeout=3) as response:
            return json.load(response).get("stale") is False
    if fresh():
        return
    request = Request("http://127.0.0.1:8001/api/serial/config",
                      data=json.dumps({"path":str(serial)}).encode(),
                      headers={"Content-Type":"application/json"})
    with urlopen(request, timeout=3) as response:
        if not json.load(response).get("ok"):
            raise ValueError("Локальная панель не открыла порт Arduino")
    for _ in range(12):
        time.sleep(0.5)
        if fresh():
            return
    raise ValueError("USB включён, Arduino пока не передаёт свежих данных")


def login():
    client = TuyaMobileClient("lsc", profile=builtin_profile("lsc"))
    country = input("Код страны регистрации [43]: ").strip() or "43"
    email = input("Email LSC: ").strip()
    password = getpass("Пароль LSC: ")
    try:
        try:
            client.login(email, password, country)
        except AccountError as e:
            if e.code != "verification_required":
                raise
            client.login(email, password, country, mfa_code=getpass("Код из письма: "))
        state, _, _ = relay(client)
        tmp = STATE / "session.new"
        tmp.write_text(json.dumps({k: client.credentials[k] for k in ("sid", "endpoint", "device_id")}))
        tmp.replace(SESSION)
        print("Сессия на Pi сохранена. Розетка", "включена." if state else "выключена.")
    finally:
        client.close()


def relay(client):
    for home in records(client._request("m.life.home.space.list")):
        gid = next((home[k] for k in ("gid", "homeId", "groupId", "id") if k in home), None)
        if gid is None:
            continue
        roster = client._request("m.life.my.group.device.list", "2.2", {"gid":gid}, gid=gid)
        plug = next((r for r in records(roster) if r.get("devId", r.get("id")) == DEVICE), None)
        if plug is None:
            continue
        detail = client._request("thing.m.device.get", body={"devId":DEVICE}, gid=gid)
        if detail.get("isOnline", detail.get("online")) is False:
            raise ValueError("Розетка вне сети")
        dps = _json_value(detail.get("dps", (detail.get("dataPointInfo") or {}).get("dps", {})))
        def match(row):
            funcs, codes = _schema_functions(row.get("schema") or row.get("schemaInfo"))
            for dp, code in codes.items():
                if code in ("switch", "switch_1") and type(dps.get(dp)) is bool:
                    client.bind_device({"device_id":DEVICE, "tuya_home_id":gid, "tuya_functions":funcs})
                    return dps[dp], code, gid
        result = match(detail) or match(plug)
        if result:
            return result
        products = client._request("m.life.device.ref.info.my.list","7.2",{"gid":gid,"zigbeeGroup":True},gid=gid)
        pid = plug.get("productId") or detail.get("productId")
        for product in records(products):
            if pid and product.get("productId",product.get("id")) == pid:
                result = match(product)
                if result:
                    return result
    raise ValueError("Не найден канал реле Krampus House")


def run(action):
    usb = usb_state()
    if not SESSION.exists():
        return {"usb":usb,"plug":None,"error":"Требуется вход в LSC на Raspberry Pi"}
    client = TuyaMobileClient("lsc", json.loads(SESSION.read_text()), profile=builtin_profile("lsc"))
    try:
        power, code, _ = relay(client)
        if action == "status":
            return {"usb":usb,"plug":power}
        target = action == "wake"
        if usb is None:
            raise ValueError("Неизвестно состояние USB")
        if not target and usb and not idle():
            raise ValueError("Arduino не подтверждает простой")
        if power != target:
            client.send_commands(DEVICE,[{"code":code,"value":target}])
            for _ in range(6):
                time.sleep(1)
                power, _, _ = relay(client)
                if power == target:
                    break
            if power != target:
                raise ValueError("LSC не подтвердила состояние реле")
        if usb != target:
            subprocess.run(["systemctl","start","krampus-usb@" + ("on" if target else "off") + ".service"],check=True,timeout=12)
        usb = usb_state()
        if usb != target:
            raise ValueError("USB не подтвердил переключение")
        if target:
            reconnect_arduino()
        return {"usb":usb,"plug":power}
    finally:
        client.close()


if __name__ == "__main__":
    os.umask(0o077)
    STATE.mkdir(mode=0o700,exist_ok=True)
    action, = sys.argv[1:]
    if action not in ("status","wake","sleep","login"):
        sys.exit(2)
    try:
        with (STATE/"lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if action == "login":
                login()
            else:
                print(json.dumps(run(action)))
    except BlockingIOError:
        print(json.dumps({"error":"Операция уже выполняется"}))
    except (OSError,ValueError,AccountError,subprocess.SubprocessError) as error:
        print(json.dumps({"error":str(error),"usb":usb_state(),"plug":None},ensure_ascii=False))
